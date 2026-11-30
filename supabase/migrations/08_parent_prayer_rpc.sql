DO $$
DECLARE
  v_student RECORD;
  v_sections JSONB;
  v_section JSONB;
  v_pages JSONB;
  v_page JSONB;
  v_template JSONB;
  v_prayer_templates JSONB[] := ARRAY[NULL::JSONB, NULL::JSONB, NULL::JSONB];
  v_rubric_template JSONB;
  v_template_index INT;
  v_section_index INT;
  v_is_untouched_template BOOLEAN;
BEGIN
  FOR v_template_index IN 1..3
  LOOP
    SELECT jsonb_agg(
      jsonb_build_object(
        'day', day_name,
        'fajr', CASE WHEN v_template_index = 3 THEN 2 ELSE 1 END,
        'dhuhr', CASE WHEN v_template_index > 1 THEN 2 ELSE 1 END,
        'asr', CASE WHEN v_template_index = 2 THEN 1 ELSE 2 END,
        'maghrib', 1,
        'isha', CASE WHEN v_template_index = 2 THEN 2 ELSE 1 END,
        'sunnah', v_template_index < 3,
        'adhkar', v_template_index <> 2,
        'salawat', v_template_index = 1 AND day_name IN ('الأربعاء', 'الجمعة'),
        'guardianSignature', v_template_index < 3
      )
      ORDER BY day_index
    )
    INTO v_template
    FROM (VALUES
      (1, 'السبت'), (2, 'الأحد'), (3, 'الاثنين'), (4, 'الثلاثاء'),
      (5, 'الأربعاء'), (6, 'الخميس'), (7, 'الجمعة')
    ) AS days(day_index, day_name);
    v_prayer_templates[v_template_index] := v_template;
  END LOOP;

  SELECT jsonb_agg(
    jsonb_build_object(
      'day', day_name,
      'attendance', 0,
      'recitation', 0,
      'prayerFollowup', 0,
      'lesson', 0,
      'excellence', 0,
      'notes', ''
    )
    ORDER BY day_index
  )
  INTO v_rubric_template
  FROM (VALUES
    (1, 'السبت'), (2, 'الأحد'), (3, 'الاثنين'), (4, 'الثلاثاء'),
    (5, 'الأربعاء'), (6, 'الخميس'), (7, 'الجمعة')
  ) AS days(day_index, day_name);

  FOR v_student IN
    SELECT s.id, s.passport_data
    FROM public.students s
    WHERE jsonb_typeof(s.passport_data -> 'sections') = 'array'
  LOOP
    v_sections := v_student.passport_data -> 'sections';
    v_is_untouched_template := jsonb_array_length(v_sections) >= 3;

    IF v_is_untouched_template THEN
      FOR v_section, v_section_index IN
        SELECT section_value, section_ordinal::INT
        FROM jsonb_array_elements(v_sections) WITH ORDINALITY AS section_rows(section_value, section_ordinal)
      LOOP
        v_pages := v_section -> 'pages';

        IF jsonb_typeof(v_pages) IS DISTINCT FROM 'array' THEN
          v_is_untouched_template := false;
          EXIT;
        ELSIF jsonb_array_length(v_pages) <> 3
          OR (v_pages -> 0) ->> 'type' IS DISTINCT FROM 'prayer_tracking'
          OR (v_pages -> 0) -> 'prayerData' IS DISTINCT FROM v_prayer_templates[LEAST(v_section_index, 3)]
          OR (v_pages -> 1) ->> 'type' IS DISTINCT FROM 'supervisor_rubric'
          OR (v_pages -> 1) -> 'records' IS DISTINCT FROM v_rubric_template
          OR (v_pages -> 2) ->> 'type' IS DISTINCT FROM 'supervisor_rubric'
          OR (v_pages -> 2) -> 'records' IS DISTINCT FROM v_rubric_template THEN
          v_is_untouched_template := false;
          EXIT;
        END IF;
      END LOOP;
    END IF;

    IF v_is_untouched_template THEN
      FOR v_section, v_section_index IN
        SELECT section_value, section_ordinal::INT
        FROM jsonb_array_elements(v_sections) WITH ORDINALITY AS section_rows(section_value, section_ordinal)
      LOOP
        v_pages := v_section -> 'pages';
        v_page := jsonb_set(v_pages -> 0, '{prayerData}', '[]'::JSONB, false);
        v_pages := jsonb_set(v_pages, '{0}', v_page, false);
        v_section := jsonb_set(v_section, '{pages}', v_pages, false);
        v_sections := jsonb_set(v_sections, ARRAY[(v_section_index - 1)::TEXT], v_section, false);
      END LOOP;

      UPDATE public.students
      SET passport_data = jsonb_set(passport_data, '{sections}', v_sections, false)
      WHERE id = v_student.id;
    END IF;
  END LOOP;
END;
$$;

DROP POLICY IF EXISTS students_update ON public.students;
CREATE POLICY students_update ON public.students FOR UPDATE TO anon, authenticated
USING (
  (SELECT public.app_is_management())
  OR (
    COALESCE(is_deleted, false) = false
    AND (SELECT public.app_is_class_supervisor())
    AND class_id IS NOT DISTINCT FROM (SELECT public.app_session_class_id())
  )
)
WITH CHECK (
  (SELECT public.app_is_management())
  OR (
    COALESCE(is_deleted, false) = false
    AND (SELECT public.app_is_class_supervisor())
    AND class_id IS NOT DISTINCT FROM (SELECT public.app_session_class_id())
  )
);

CREATE OR REPLACE FUNCTION public.save_parent_student_prayers(
  p_student_id UUID,
  p_prayers JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_passport JSONB;
  v_sections JSONB;
  v_section JSONB;
  v_pages JSONB;
  v_page JSONB;
  v_entry JSONB;
  v_section_index INT;
  v_page_index INT;
BEGIN
  IF NOT COALESCE(public.app_is_parent_of_student(p_student_id), false) THEN
    RAISE EXCEPTION 'Parent is not linked to this student.'
      USING ERRCODE = '42501';
  END IF;

  IF jsonb_typeof(p_prayers) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Prayer updates must be a JSON array.'
      USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(s.passport_data, '{}'::JSONB)
  INTO v_passport
  FROM public.students s
  WHERE s.id = p_student_id
    AND COALESCE(s.is_deleted, false) = false
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student not found.'
      USING ERRCODE = 'P0002';
  END IF;

  v_sections := CASE
    WHEN jsonb_typeof(v_passport -> 'sections') = 'array' THEN v_passport -> 'sections'
    ELSE '[]'::JSONB
  END;

  FOR v_entry IN SELECT value FROM jsonb_array_elements(p_prayers)
  LOOP
    IF jsonb_typeof(v_entry) IS DISTINCT FROM 'object'
      OR COALESCE(v_entry ->> 'sectionIndex', '') !~ '^[0-9]+$'
      OR COALESCE(v_entry ->> 'pageIndex', '') !~ '^[0-9]+$'
      OR jsonb_typeof(v_entry -> 'prayerData') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'Invalid prayer update.'
        USING ERRCODE = '22023';
    END IF;

    v_section_index := (v_entry ->> 'sectionIndex')::INT;
    v_page_index := (v_entry ->> 'pageIndex')::INT;
    v_section := v_sections -> v_section_index;

    IF jsonb_typeof(v_section) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Invalid passport section index.'
        USING ERRCODE = '22023';
    END IF;

    v_pages := v_section -> 'pages';
    v_page := v_pages -> v_page_index;

    IF jsonb_typeof(v_page) IS DISTINCT FROM 'object'
      OR v_page ->> 'type' IS DISTINCT FROM 'prayer_tracking' THEN
      RAISE EXCEPTION 'Updates are allowed only for prayer tracking pages.'
        USING ERRCODE = '22023';
    END IF;

    v_page := jsonb_set(v_page, '{prayerData}', v_entry -> 'prayerData', true);
    v_pages := jsonb_set(v_pages, ARRAY[v_page_index::TEXT], v_page, false);
    v_section := jsonb_set(v_section, '{pages}', v_pages, false);
    v_sections := jsonb_set(v_sections, ARRAY[v_section_index::TEXT], v_section, false);
  END LOOP;

  IF jsonb_array_length(p_prayers) > 0 THEN
    v_passport := jsonb_set(v_passport, '{sections}', v_sections, true);

    UPDATE public.students
    SET passport_data = v_passport
    WHERE id = p_student_id;
  END IF;

  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.save_parent_student_prayers(UUID, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_parent_student_prayers(UUID, JSONB) TO anon, authenticated;
