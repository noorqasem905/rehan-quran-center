-- Apply after 04_lockdown_rls.sql and 05_revoke_internal_functions.sql.
-- Replaces the parent-class data and notification RPCs with least-privilege versions.
BEGIN;

CREATE OR REPLACE FUNCTION public.notify_student_parents(
  p_actor_id UUID,
  p_student_id UUID,
  p_kind TEXT,
  p_notif_date DATE,
  p_title TEXT,
  p_body TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_actor   UUID := public.app_session_user();
  v_role    TEXT := public.app_session_role();
  v_created INT;
BEGIN
  IF v_actor IS NULL OR p_actor_id IS DISTINCT FROM v_actor
     OR v_role IS NULL
     OR v_role NOT IN ('system_admin', 'center_manager', 'general_supervisor', 'class_supervisor') THEN
    RETURN jsonb_build_object('success', false, 'message', 'ليست لديك صلاحية إرسال إشعارات.');
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('absent', 'negligent', 'info') THEN
    RETURN jsonb_build_object('success', false, 'message', 'نوع الإشعار غير صالح.');
  END IF;
  IF COALESCE(trim(p_title), '') = '' OR COALESCE(trim(p_body), '') = '' THEN
    RETURN jsonb_build_object('success', false, 'message', 'نص الإشعار مطلوب.');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.students s WHERE s.id = p_student_id AND COALESCE(s.is_deleted, false) = false) THEN
    RETURN jsonb_build_object('success', false, 'message', 'الطالب غير موجود.');
  END IF;
  IF v_role = 'class_supervisor' AND (
       public.app_session_class_id() IS NULL
       OR NOT EXISTS (
         SELECT 1 FROM public.students s
         WHERE s.id = p_student_id
           AND s.class_id = public.app_session_class_id()
           AND COALESCE(s.is_deleted, false) = false
       )
     ) THEN
    RETURN jsonb_build_object('success', false, 'message', 'لا يمكنك إرسال إشعار لطالب خارج شعبتك.');
  END IF;

  INSERT INTO public.parent_notifications (parent_user_id, student_id, kind, title, body, notif_date, created_by)
  SELECT ps.parent_user_id, p_student_id, p_kind, left(p_title, 200), left(p_body, 1000), COALESCE(p_notif_date, current_date), v_actor
  FROM public.app_parent_students ps
  JOIN public.app_users u ON u.id = ps.parent_user_id AND u.is_active = true
  WHERE ps.student_id = p_student_id
  ON CONFLICT ON CONSTRAINT parent_notifications_unique_event DO NOTHING;
  GET DIAGNOSTICS v_created = ROW_COUNT;

  RETURN jsonb_build_object('success', true, 'created', v_created);
END;
$$;

CREATE OR REPLACE FUNCTION public.retract_student_notification(
  p_actor_id UUID,
  p_student_id UUID,
  p_kind TEXT,
  p_notif_date DATE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_actor   UUID := public.app_session_user();
  v_role    TEXT := public.app_session_role();
  v_removed INT;
BEGIN
  IF v_actor IS NULL OR p_actor_id IS DISTINCT FROM v_actor
     OR v_role IS NULL
     OR v_role NOT IN ('system_admin', 'center_manager', 'general_supervisor', 'class_supervisor') THEN
    RETURN jsonb_build_object('success', false, 'message', 'ليست لديك صلاحية.');
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('absent', 'negligent', 'info') THEN
    RETURN jsonb_build_object('success', false, 'message', 'نوع الإشعار غير صالح.');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.students s WHERE s.id = p_student_id AND COALESCE(s.is_deleted, false) = false) THEN
    RETURN jsonb_build_object('success', false, 'message', 'الطالب غير موجود.');
  END IF;
  IF v_role = 'class_supervisor' AND (
       public.app_session_class_id() IS NULL
       OR NOT EXISTS (
         SELECT 1 FROM public.students s
         WHERE s.id = p_student_id
           AND s.class_id = public.app_session_class_id()
           AND COALESCE(s.is_deleted, false) = false
       )
     ) THEN
    RETURN jsonb_build_object('success', false, 'message', 'لا يمكنك سحب إشعار لطالب خارج شعبتك.');
  END IF;

  DELETE FROM public.parent_notifications
  WHERE student_id = p_student_id AND kind = p_kind
    AND notif_date = COALESCE(p_notif_date, current_date) AND is_read = false;
  GET DIAGNOSTICS v_removed = ROW_COUNT;
  RETURN jsonb_build_object('success', true, 'removed', v_removed);
END;
$$;

CREATE OR REPLACE FUNCTION public.list_parent_class_students()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user UUID := public.app_session_user();
BEGIN
  IF v_user IS NULL OR public.app_session_role() IS DISTINCT FROM 'parent' THEN
    RETURN '[]'::jsonb;
  END IF;

  RETURN COALESCE((
    WITH day_names AS (
      SELECT ARRAY['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة']::TEXT[] AS days
    ),
    raw_settings AS (
      SELECT
        (SELECT cs.term_start_date FROM public.center_settings cs WHERE cs.id = 'default' LIMIT 1) AS term_start_date,
        (SELECT cs.active_days FROM public.center_settings cs WHERE cs.id = 'default' LIMIT 1) AS active_days
    ),
    settings AS (
      SELECT
        COALESCE(
          ARRAY(
            SELECT d
            FROM jsonb_array_elements_text(
              CASE WHEN jsonb_typeof(rs.active_days) = 'array' THEN rs.active_days ELSE '[]'::jsonb END
            ) AS saved(d)
            CROSS JOIN day_names
            WHERE d = ANY(day_names.days)
          ),
          ARRAY[]::TEXT[]
        ) AS configured_days,
        rs.term_start_date
      FROM raw_settings rs
    ),
    context AS (
      SELECT
        CURRENT_DATE AS today,
        dn.days AS day_names,
        CASE WHEN cardinality(st.configured_days) > 0
          THEN st.configured_days
          ELSE ARRAY['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء']::TEXT[]
        END AS active_days,
        COALESCE(st.term_start_date, CURRENT_DATE)
          - ((EXTRACT(ISODOW FROM COALESCE(st.term_start_date, CURRENT_DATE))::INT + 1) % 7) AS term_anchor,
        CURRENT_DATE - ((EXTRACT(ISODOW FROM CURRENT_DATE)::INT + 1) % 7) AS this_week_anchor
      FROM settings st
      CROSS JOIN day_names dn
    ),
    date_context AS (
      SELECT
        c.*,
        ((c.this_week_anchor - c.term_anchor) / 7)::INT AS today_week,
        dn.days[(((EXTRACT(DOW FROM c.today)::INT + 1) % 7) + 1)] AS today_name
      FROM context c
      CROSS JOIN day_names dn
    ),
    kids AS (
      SELECT ps.student_id FROM public.app_parent_students ps WHERE ps.parent_user_id = v_user
    ),
    kid_classes AS (
      SELECT DISTINCT s.class_id FROM public.students s
      WHERE s.id IN (SELECT student_id FROM kids)
        AND COALESCE(s.is_deleted, false) = false
        AND s.class_id IS NOT NULL
    ),
    eligible_students AS (
      SELECT s.*, (k.student_id IS NOT NULL) AS is_child
      FROM public.students s
      LEFT JOIN kids k ON k.student_id = s.id
      WHERE COALESCE(s.is_deleted, false) = false
        AND (
          k.student_id IS NOT NULL
          OR (s.status = 'approved' AND s.class_id IN (SELECT class_id FROM kid_classes))
        )
    ),
    prayer_day_rows AS (
      SELECT s.id AS student_id, day_row.day_value
      FROM eligible_students s
      CROSS JOIN date_context c
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(s.passport_data -> 'sections') = 'array'
          THEN s.passport_data -> 'sections' ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS section_row(section_value, section_ordinal)
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(section_row.section_value -> 'pages') = 'array'
          THEN section_row.section_value -> 'pages' ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS page_row(page_value, page_ordinal)
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(page_row.page_value -> 'prayerData') = 'array'
          THEN page_row.page_value -> 'prayerData' ELSE '[]'::jsonb END
      ) AS day_row(day_value)
      WHERE page_row.page_value ->> 'type' = 'prayer_tracking'
        AND day_row.day_value ->> 'day' = ANY(c.active_days)
        AND c.term_anchor
          + (
              LEAST(
                ((section_row.section_ordinal - 1) * 2 + 1)::INT,
                GREATEST(((section_row.section_ordinal - 1) * 2)::INT, c.today_week)
              ) * 7
            )
          + (array_position(c.day_names, day_row.day_value ->> 'day') - 1)
          <= c.today
    ),
    prayer_totals AS (
      SELECT
        p.student_id,
        SUM(
          (CASE WHEN p.day_value -> 'fajr' = '1'::jsonb THEN 1 ELSE 0 END)
          + (CASE WHEN p.day_value -> 'dhuhr' = '1'::jsonb THEN 1 ELSE 0 END)
          + (CASE WHEN p.day_value -> 'asr' = '1'::jsonb THEN 1 ELSE 0 END)
          + (CASE WHEN p.day_value -> 'maghrib' = '1'::jsonb THEN 1 ELSE 0 END)
          + (CASE WHEN p.day_value -> 'isha' = '1'::jsonb THEN 1 ELSE 0 END)
        )::INT AS mosque_count,
        SUM(
          (CASE WHEN p.day_value -> 'fajr' = '2'::jsonb THEN 1 ELSE 0 END)
          + (CASE WHEN p.day_value -> 'dhuhr' = '2'::jsonb THEN 1 ELSE 0 END)
          + (CASE WHEN p.day_value -> 'asr' = '2'::jsonb THEN 1 ELSE 0 END)
          + (CASE WHEN p.day_value -> 'maghrib' = '2'::jsonb THEN 1 ELSE 0 END)
          + (CASE WHEN p.day_value -> 'isha' = '2'::jsonb THEN 1 ELSE 0 END)
        )::INT AS on_time_count,
        SUM(
          (CASE WHEN p.day_value -> 'fajr' = '3'::jsonb THEN 1 ELSE 0 END)
          + (CASE WHEN p.day_value -> 'dhuhr' = '3'::jsonb THEN 1 ELSE 0 END)
          + (CASE WHEN p.day_value -> 'asr' = '3'::jsonb THEN 1 ELSE 0 END)
          + (CASE WHEN p.day_value -> 'maghrib' = '3'::jsonb THEN 1 ELSE 0 END)
          + (CASE WHEN p.day_value -> 'isha' = '3'::jsonb THEN 1 ELSE 0 END)
        )::INT AS missed_count,
        SUM(
          (CASE WHEN p.day_value -> 'fajr' = '1'::jsonb THEN 2 WHEN p.day_value -> 'fajr' = '2'::jsonb THEN 1 ELSE 0 END)
          + (CASE WHEN p.day_value -> 'dhuhr' = '1'::jsonb THEN 2 WHEN p.day_value -> 'dhuhr' = '2'::jsonb THEN 1 ELSE 0 END)
          + (CASE WHEN p.day_value -> 'asr' = '1'::jsonb THEN 2 WHEN p.day_value -> 'asr' = '2'::jsonb THEN 1 ELSE 0 END)
          + (CASE WHEN p.day_value -> 'maghrib' = '1'::jsonb THEN 2 WHEN p.day_value -> 'maghrib' = '2'::jsonb THEN 1 ELSE 0 END)
          + (CASE WHEN p.day_value -> 'isha' = '1'::jsonb THEN 2 WHEN p.day_value -> 'isha' = '2'::jsonb THEN 1 ELSE 0 END)
          + (CASE WHEN COALESCE(p.day_value -> 'sunnah', 'null'::jsonb) NOT IN ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb) THEN 1 ELSE 0 END)
          + (CASE WHEN COALESCE(p.day_value -> 'adhkar', 'null'::jsonb) NOT IN ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb) THEN 1 ELSE 0 END)
          + (CASE WHEN COALESCE(p.day_value -> 'salawat', 'null'::jsonb) NOT IN ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb) THEN 1 ELSE 0 END)
        )::INT AS prayer_points
      FROM prayer_day_rows p
      GROUP BY p.student_id
    ),
    rubric_record_rows AS (
      SELECT s.id AS student_id, record_row.record_value
      FROM eligible_students s
      CROSS JOIN date_context c
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(s.passport_data -> 'sections') = 'array'
          THEN s.passport_data -> 'sections' ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS section_row(section_value, section_ordinal)
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(section_row.section_value -> 'pages') = 'array'
          THEN section_row.section_value -> 'pages' ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS page_row(page_value, page_ordinal)
      CROSS JOIN LATERAL (
        SELECT COUNT(*)::INT AS rubric_ordinal
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(section_row.section_value -> 'pages') = 'array'
            THEN section_row.section_value -> 'pages' ELSE '[]'::jsonb END
        ) WITH ORDINALITY AS prior_page(value, ordinal)
        WHERE prior_page.ordinal < page_row.page_ordinal
          AND prior_page.value ->> 'type' = 'supervisor_rubric'
      ) AS rubric_order
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(page_row.page_value -> 'records') = 'array'
          THEN page_row.page_value -> 'records' ELSE '[]'::jsonb END
      ) AS record_row(record_value)
      WHERE page_row.page_value ->> 'type' = 'supervisor_rubric'
        AND record_row.record_value ->> 'day' = ANY(c.active_days)
        AND c.term_anchor
          + ((((section_row.section_ordinal - 1) * 2)::INT + rubric_order.rubric_ordinal) * 7)
          + (array_position(c.day_names, record_row.record_value ->> 'day') - 1)
          <= c.today
    ),
    rubric_totals AS (
      SELECT r.student_id, SUM(score.points)::INT AS rubric_points
      FROM rubric_record_rows r
      CROSS JOIN LATERAL (
        SELECT COALESCE(SUM(
          LEAST(
            limits.max_value,
            GREATEST(0, TRUNC(
              CASE
                WHEN (r.record_value ->> limits.field_name) ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$'
                  THEN (r.record_value ->> limits.field_name)::NUMERIC
                ELSE 0
              END
            ))
          )
        ), 0) AS points
        FROM (VALUES
          ('attendance', 10),
          ('recitation', 20),
          ('prayerFollowup', 10),
          ('lesson', 10),
          ('excellence', 10)
        ) AS limits(field_name, max_value)
      ) AS score
      GROUP BY r.student_id
    ),
    student_metrics AS (
      SELECT
        s.id,
        s.class_id,
        s.is_child,
        s.status,
        COALESCE(p.prayer_points, 0) + COALESCE(r.rubric_points, 0) AS total_points,
        CASE
          WHEN COALESCE(p.mosque_count, 0) + COALESCE(p.on_time_count, 0) + COALESCE(p.missed_count, 0) > 0
            THEN ROUND(
              COALESCE(p.mosque_count, 0) * 100.0
              / (COALESCE(p.mosque_count, 0) + COALESCE(p.on_time_count, 0) + COALESCE(p.missed_count, 0))
            )::INT
          ELSE 0
        END AS mosque_rate
      FROM eligible_students s
      LEFT JOIN prayer_totals p ON p.student_id = s.id
      LEFT JOIN rubric_totals r ON r.student_id = s.id
    ),
    attendance_totals AS (
      SELECT
        s.class_id,
        COUNT(*) FILTER (WHERE attendance.status = 'present')::INT AS present,
        COUNT(*) FILTER (WHERE attendance.status = 'late')::INT AS late,
        COUNT(*) FILTER (WHERE attendance.status = 'excused')::INT AS excused,
        COUNT(*) FILTER (WHERE attendance.status = 'absent')::INT AS absent
      FROM eligible_students s
      CROSS JOIN date_context c
      CROSS JOIN LATERAL (
        SELECT COALESCE(s.attendance_records ->> c.today::TEXT, s.attendance_records ->> c.today_name) AS status
      ) AS attendance
      WHERE s.class_id IS NOT NULL AND s.status = 'approved'
      GROUP BY s.class_id
    ),
    output_rows AS (
      SELECT
        to_jsonb(s) || jsonb_build_object(
          'passport_data', COALESCE(s.passport_data, '{}'::JSONB),
          'parent_row_type', 'child',
          'parent_total_points', m.total_points,
          'parent_mosque_rate', m.mosque_rate
        ) AS payload,
        0 AS row_order,
        COALESCE(s.class_id::TEXT, '') AS class_order,
        s.id::TEXT AS item_order
      FROM public.students s
      JOIN kids k ON k.student_id = s.id
      JOIN student_metrics m ON m.id = s.id
      WHERE COALESCE(s.is_deleted, false) = false

      UNION ALL

      SELECT
        jsonb_build_object(
          'parent_row_type', 'classmate_metric',
          'class_id', m.class_id,
          'total_points', m.total_points,
          'mosque_rate', m.mosque_rate,
          'juz_memorized', s.juz_memorized
        ) AS payload,
        1 AS row_order,
        m.class_id::TEXT AS class_order,
        m.total_points::TEXT || ':' || m.mosque_rate::TEXT AS item_order
      FROM student_metrics m
      JOIN eligible_students s ON s.id = m.id
      WHERE NOT m.is_child AND m.status = 'approved' AND m.class_id IS NOT NULL

      UNION ALL

      SELECT
        jsonb_build_object(
          'parent_row_type', 'class_summary',
          'class_id', kc.class_id,
          'attendance', jsonb_build_object(
            'present', COALESCE(a.present, 0),
            'late', COALESCE(a.late, 0),
            'excused', COALESCE(a.excused, 0),
            'absent', COALESCE(a.absent, 0)
          )
        ) AS payload,
        2 AS row_order,
        kc.class_id::TEXT AS class_order,
        ''::TEXT AS item_order
      FROM kid_classes kc
      LEFT JOIN attendance_totals a ON a.class_id = kc.class_id
    )
    SELECT jsonb_agg(payload ORDER BY row_order, class_order, item_order)
    FROM output_rows
  ), '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.notify_student_parents(UUID, UUID, TEXT, DATE, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.retract_student_notification(UUID, UUID, TEXT, DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_parent_class_students() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.notify_student_parents(UUID, UUID, TEXT, DATE, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retract_student_notification(UUID, UUID, TEXT, DATE) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_parent_class_students() TO anon, authenticated;

COMMIT;
