-- =============================================================================
-- 03_secure_features.sql
-- المرحلة 3 من 4 — سجل العمليات، تغيير كلمة المرور، إشعارات وتعاميم أولياء الأمور،
-- وقراءة بيانات ولي الأمر، كلها بالتحقق من الجلسة.
-- (بديل features_and_audit_migration.sql — لا تشغّل ذلك الملف أبداً)
--
-- يشترط تشغيل 01_session_foundation.sql و 02_secure_admin_functions.sql قبله.
--
-- ما يفعله:
--   0. يضيف كل الأعمدة التي يستخدمها التطبيق ولم تكن موجودة (ADD COLUMN IF NOT EXISTS)
--      ويضمن فهرساً فريداً على prayer_times.prayer_date (يحتاجه upsert).
--   1. audit_logs + log_audit() + list_audit_logs()
--   2. change_own_password() (وتنهي الجلسات الأخرى للمستخدم بعد التغيير)
--   3. parent_notifications + notify_student_parents / retract_student_notification /
--      list_parent_notifications / mark_parent_notifications_read
--   4. list_parent_announcements() + list_parent_class_students() (جديدة: بيانات ولي الأمر
--      بدل قراءة جدول الطلاب كاملاً)
--   5. نشر جداول Realtime (إن وُجد النشر)
--   6. تحويل مفاتيح الحضور القديمة (أسماء الأيام) إلى تواريخ، مرة واحدة وبأمان
--
-- في كل دالة: هوية المستدعي من رمز الجلسة، والمعامل p_actor_id / p_user_id يجب أن يطابقها
-- (يبقى في التوقيع حتى لا يتغير التطبيق).
-- يمكن إعادة التشغيل بأمان.
-- =============================================================================

BEGIN;

SET LOCAL search_path = public, extensions;

-- -----------------------------------------------------------------------------
-- 0. أعمدة يستخدمها التطبيق (لا تغيّر شيئاً إن كانت موجودة)
-- -----------------------------------------------------------------------------
ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS status             TEXT        NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS juz_memorized      INT         NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS guardian_phone     TEXT,
  ADD COLUMN IF NOT EXISTS tuition_paid       BOOLEAN     NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS tuition_amount     NUMERIC     NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS attendance_records JSONB       NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS passport_data      JSONB,
  ADD COLUMN IF NOT EXISTS is_deleted         BOOLEAN     NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS deleted_at         TIMESTAMPTZ;

ALTER TABLE public.classes
  ADD COLUMN IF NOT EXISTS curriculum_juz TEXT,
  ADD COLUMN IF NOT EXISTS sections_count INT         NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS is_deleted     BOOLEAN     NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS deleted_at     TIMESTAMPTZ;

ALTER TABLE public.supervisors
  ADD COLUMN IF NOT EXISTS phone         TEXT,
  ADD COLUMN IF NOT EXISTS national_id   TEXT,
  ADD COLUMN IF NOT EXISTS qualification TEXT,
  ADD COLUMN IF NOT EXISTS specialty     TEXT,
  ADD COLUMN IF NOT EXISTS is_deleted    BOOLEAN     NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS deleted_at    TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_at    TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE public.supervisor_shifts
  ADD COLUMN IF NOT EXISTS duration_minutes INT,
  ADD COLUMN IF NOT EXISTS approved         BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.class_schedules
  ADD COLUMN IF NOT EXISTS tasks JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.prayer_times
  ADD COLUMN IF NOT EXISTS fajr    TEXT,
  ADD COLUMN IF NOT EXISTS sunrise TEXT,
  ADD COLUMN IF NOT EXISTS dhuhr   TEXT,
  ADD COLUMN IF NOT EXISTS asr     TEXT,
  ADD COLUMN IF NOT EXISTS maghrib TEXT,
  ADD COLUMN IF NOT EXISTS isha    TEXT;

ALTER TABLE public.announcements
  ADD COLUMN IF NOT EXISTS priority             TEXT        NOT NULL DEFAULT 'normal',
  ADD COLUMN IF NOT EXISTS target_type          TEXT        NOT NULL DEFAULT 'all',
  ADD COLUMN IF NOT EXISTS target_supervisor_id UUID,
  ADD COLUMN IF NOT EXISTS is_deleted           BOOLEAN     NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS created_by           TEXT,
  ADD COLUMN IF NOT EXISTS created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS audience             TEXT        NOT NULL DEFAULT 'staff';
ALTER TABLE public.announcements DROP CONSTRAINT IF EXISTS announcements_audience_check;
ALTER TABLE public.announcements
  ADD CONSTRAINT announcements_audience_check CHECK (audience IN ('all', 'staff', 'parents'));

ALTER TABLE public.center_settings
  ADD COLUMN IF NOT EXISTS welcome_dua     TEXT,
  ADD COLUMN IF NOT EXISTS active_days     JSONB,
  ADD COLUMN IF NOT EXISTS term_start_date DATE;

-- upsert(..., { onConflict: 'prayer_date' }) يحتاج قيداً فريداً على هذا العمود
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
    WHERE i.indrelid = 'public.prayer_times'::regclass
      AND i.indisunique AND i.indpred IS NULL AND i.indnatts = 1
      AND (SELECT a.attname FROM pg_attribute a WHERE a.attrelid = i.indrelid AND a.attnum = i.indkey[0]) = 'prayer_date'
  ) THEN
    IF EXISTS (SELECT 1 FROM public.prayer_times GROUP BY prayer_date HAVING count(*) > 1) THEN
      RAISE NOTICE 'prayer_times فيه تواريخ مكررة: احذف المكرر ثم أعد تشغيل الملف لإنشاء الفهرس الفريد.';
    ELSE
      CREATE UNIQUE INDEX prayer_times_prayer_date_key ON public.prayer_times (prayer_date);
    END IF;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 1. اسم العرض للمستخدم (داخلي)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_display_name(p_user_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT COALESCE(
    (SELECT s.name FROM public.supervisors s WHERE s.user_id = p_user_id AND COALESCE(s.is_deleted, false) = false LIMIT 1),
    (SELECT u.full_name FROM public.app_users u WHERE u.id = p_user_id),
    'غير معروف'
  );
$$;
REVOKE ALL ON FUNCTION public.app_display_name(UUID) FROM PUBLIC;

-- -----------------------------------------------------------------------------
-- 2. سجل العمليات
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id    UUID,                       -- بلا مفتاح أجنبي عمداً: السجل يبقى بعد حذف الحساب
  actor_name  TEXT NOT NULL,
  actor_role  TEXT,
  action_type TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id   TEXT,
  summary_ar  TEXT NOT NULL,
  old_data    JSONB,
  new_data    JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.audit_logs DROP CONSTRAINT IF EXISTS audit_logs_action_type_check;
ALTER TABLE public.audit_logs
  ADD CONSTRAINT audit_logs_action_type_check
  CHECK (action_type IN ('CREATE', 'UPDATE', 'DELETE', 'ROLE_CHANGE', 'PASSWORD_CHANGE', 'PASSWORD_CHANGE_FAILED'));

CREATE INDEX IF NOT EXISTS audit_logs_created_at_idx ON public.audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_action_idx     ON public.audit_logs (action_type, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_actor_idx      ON public.audit_logs (actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_entity_idx     ON public.audit_logs (entity_type, entity_id);

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.audit_logs FROM PUBLIC, anon, authenticated;   -- لا أحد يقرأ أو يكتب مباشرة

CREATE OR REPLACE FUNCTION public.log_audit(
  p_actor_id UUID,
  p_action_type TEXT,
  p_entity_type TEXT,
  p_entity_id TEXT,
  p_summary_ar TEXT,
  p_old_data JSONB DEFAULT NULL,
  p_new_data JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_actor UUID := public.app_session_user();
  v_role  TEXT := public.app_session_role();
BEGIN
  IF v_actor IS NULL OR v_role IS NULL OR p_actor_id IS DISTINCT FROM v_actor THEN
    RETURN jsonb_build_object('success', false, 'message', 'الجلسة غير صالحة.');
  END IF;
  IF p_action_type IS NULL OR p_action_type NOT IN ('CREATE', 'UPDATE', 'DELETE', 'ROLE_CHANGE', 'PASSWORD_CHANGE') THEN
    RETURN jsonb_build_object('success', false, 'message', 'نوع العملية غير صالح.');
  END IF;
  IF COALESCE(trim(p_entity_type), '') = '' OR COALESCE(trim(p_summary_ar), '') = '' THEN
    RETURN jsonb_build_object('success', false, 'message', 'بيانات السجل ناقصة.');
  END IF;

  INSERT INTO public.audit_logs (actor_id, actor_name, actor_role, action_type, entity_type, entity_id, summary_ar, old_data, new_data)
  VALUES (
    v_actor,
    public.app_display_name(v_actor),
    v_role,
    p_action_type,
    left(trim(p_entity_type), 40),
    left(p_entity_id, 80),
    left(trim(p_summary_ar), 600),
    CASE WHEN p_old_data IS NOT NULL AND octet_length(p_old_data::text) > 32768 THEN jsonb_build_object('truncated', true) ELSE p_old_data END,
    CASE WHEN p_new_data IS NOT NULL AND octet_length(p_new_data::text) > 32768 THEN jsonb_build_object('truncated', true) ELSE p_new_data END
  );
  RETURN jsonb_build_object('success', true);
END;
$$;

-- قراءة السجل: مدير النظام ومسؤول المركز فقط
CREATE OR REPLACE FUNCTION public.list_audit_logs(
  p_actor_id UUID,
  p_action_type TEXT DEFAULT NULL,
  p_filter_actor_id UUID DEFAULT NULL,
  p_from TIMESTAMPTZ DEFAULT NULL,
  p_to TIMESTAMPTZ DEFAULT NULL,
  p_limit INT DEFAULT 100,
  p_offset INT DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_actor  UUID := public.app_session_user();
  v_role   TEXT := public.app_session_role();
  v_limit  INT  := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);
  v_total  BIGINT;
  v_rows   JSONB;
  v_actors JSONB;
BEGIN
  IF v_actor IS NULL OR p_actor_id IS DISTINCT FROM v_actor
     OR v_role IS NULL OR v_role NOT IN ('system_admin', 'center_manager') THEN
    RETURN jsonb_build_object('success', false, 'message', 'ليست لديك صلاحية عرض سجل العمليات.');
  END IF;

  SELECT count(*) INTO v_total FROM public.audit_logs a
  WHERE (p_action_type IS NULL OR p_action_type = '' OR a.action_type = p_action_type)
    AND (p_filter_actor_id IS NULL OR a.actor_id = p_filter_actor_id)
    AND (p_from IS NULL OR a.created_at >= p_from)
    AND (p_to IS NULL OR a.created_at < p_to);

  SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC), '[]'::jsonb) INTO v_rows FROM (
    SELECT a.id, a.actor_id, a.actor_name, a.actor_role, a.action_type, a.entity_type, a.entity_id,
           a.summary_ar, a.old_data, a.new_data, a.created_at
    FROM public.audit_logs a
    WHERE (p_action_type IS NULL OR p_action_type = '' OR a.action_type = p_action_type)
      AND (p_filter_actor_id IS NULL OR a.actor_id = p_filter_actor_id)
      AND (p_from IS NULL OR a.created_at >= p_from)
      AND (p_to IS NULL OR a.created_at < p_to)
    ORDER BY a.created_at DESC
    LIMIT v_limit OFFSET GREATEST(COALESCE(p_offset, 0), 0)
  ) r;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.actor_id, 'name', x.actor_name) ORDER BY x.actor_name), '[]'::jsonb) INTO v_actors FROM (
    SELECT DISTINCT ON (actor_id) actor_id, actor_name FROM public.audit_logs
    WHERE actor_id IS NOT NULL ORDER BY actor_id, created_at DESC
  ) x;

  RETURN jsonb_build_object('success', true, 'total', v_total, 'rows', v_rows, 'actors', v_actors);
END;
$$;

REVOKE ALL ON FUNCTION public.log_audit(UUID, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_audit_logs(UUID, TEXT, UUID, TIMESTAMPTZ, TIMESTAMPTZ, INT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.log_audit(UUID, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_audit_logs(UUID, TEXT, UUID, TIMESTAMPTZ, TIMESTAMPTZ, INT, INT) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. تغيير كلمة مرور المستخدم لنفسه
--    - يتحقق من كلمة المرور الحالية، والجديدة 8..72 بايت وتختلف عن الحالية
--    - بعد 5 محاولات خاطئة خلال 15 دقيقة يُمنع مؤقتاً
--    - كل محاولة تُسجَّل في سجل العمليات
--    - عند النجاح تُنهى كل جلسات المستخدم الأخرى (تبقى الجلسة الحالية)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.change_own_password(
  p_user_id UUID,
  p_old_password TEXT,
  p_new_password TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_actor    UUID := public.app_session_user();
  v_user     RECORD;
  v_since    TIMESTAMPTZ;
  v_failures INT;
BEGIN
  IF v_actor IS NULL OR p_user_id IS DISTINCT FROM v_actor THEN
    RETURN jsonb_build_object('success', false, 'message', 'انتهت الجلسة. يرجى تسجيل الدخول من جديد.');
  END IF;

  SELECT id, password_hash INTO v_user FROM public.app_users WHERE id = v_actor AND is_active = true;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'message', 'الحساب غير موجود.');
  END IF;

  SELECT COALESCE(max(created_at), '-infinity'::timestamptz) INTO v_since
  FROM public.audit_logs WHERE actor_id = v_actor AND action_type = 'PASSWORD_CHANGE';
  SELECT count(*) INTO v_failures FROM public.audit_logs
  WHERE actor_id = v_actor AND action_type = 'PASSWORD_CHANGE_FAILED'
    AND created_at > GREATEST(v_since, now() - interval '15 minutes');
  IF v_failures >= 5 THEN
    RETURN jsonb_build_object('success', false, 'message', 'تم تجاوز عدد المحاولات المسموح. حاول مرة أخرى بعد 15 دقيقة.');
  END IF;

  IF NOT public.app_password_matches(v_user.password_hash, COALESCE(p_old_password, '')) THEN
    INSERT INTO public.audit_logs (actor_id, actor_name, actor_role, action_type, entity_type, entity_id, summary_ar)
    VALUES (v_actor, public.app_display_name(v_actor), public.app_effective_role(v_actor), 'PASSWORD_CHANGE_FAILED',
            'password', v_actor::text, 'محاولة فاشلة لتغيير كلمة المرور (كلمة المرور الحالية غير صحيحة).');
    RETURN jsonb_build_object('success', false, 'message', 'كلمة المرور الحالية غير صحيحة.');
  END IF;

  IF p_new_password IS NULL OR length(p_new_password) < 8 THEN
    RETURN jsonb_build_object('success', false, 'message', 'كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل.');
  END IF;
  IF octet_length(p_new_password) > 72 THEN
    RETURN jsonb_build_object('success', false, 'message', 'كلمة المرور طويلة جداً (الحد الأقصى 72 بايت).');
  END IF;
  IF p_new_password = p_old_password THEN
    RETURN jsonb_build_object('success', false, 'message', 'كلمة المرور الجديدة يجب أن تختلف عن الحالية.');
  END IF;

  UPDATE public.app_users SET password_hash = crypt(p_new_password, gen_salt('bf')) WHERE id = v_actor;

  DELETE FROM public.app_sessions
  WHERE user_id = v_actor
    AND token_hash <> encode(digest(COALESCE(public.app_request_token(), ''), 'sha256'), 'hex');

  INSERT INTO public.audit_logs (actor_id, actor_name, actor_role, action_type, entity_type, entity_id, summary_ar)
  VALUES (v_actor, public.app_display_name(v_actor), public.app_effective_role(v_actor), 'PASSWORD_CHANGE',
          'password', v_actor::text, 'قام ' || public.app_display_name(v_actor) || ' بتغيير كلمة المرور الخاصة بحسابه.');

  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.change_own_password(UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.change_own_password(UUID, TEXT, TEXT) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4. إشعارات أولياء الأمور
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.parent_notifications (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_user_id UUID NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  student_id     UUID REFERENCES public.students(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL,
  title          TEXT NOT NULL,
  body           TEXT NOT NULL,
  notif_date     DATE NOT NULL DEFAULT current_date,
  is_read        BOOLEAN NOT NULL DEFAULT false,
  read_at        TIMESTAMPTZ,
  created_by     UUID,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT parent_notifications_unique_event UNIQUE (parent_user_id, student_id, kind, notif_date)
);

ALTER TABLE public.parent_notifications DROP CONSTRAINT IF EXISTS parent_notifications_kind_check;
ALTER TABLE public.parent_notifications
  ADD CONSTRAINT parent_notifications_kind_check CHECK (kind IN ('absent', 'negligent', 'info'));

CREATE INDEX IF NOT EXISTS parent_notifications_parent_idx
  ON public.parent_notifications (parent_user_id, is_read, created_at DESC);

ALTER TABLE public.parent_notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.parent_notifications FROM PUBLIC, anon, authenticated;

-- إشعار واحد لكل ولي أمر وطالب ونوع ويوم (تكرار التسجيل لا يزعج ولي الأمر)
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

-- عند تصحيح التسجيل (غائب -> حاضر) يُسحب الإشعار غير المقروء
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

CREATE OR REPLACE FUNCTION public.list_parent_notifications(p_user_id UUID, p_limit INT DEFAULT 50)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_actor  UUID := public.app_session_user();
  v_rows   JSONB;
  v_unread INT;
BEGIN
  IF v_actor IS NULL OR p_user_id IS DISTINCT FROM v_actor OR public.app_session_role() IS DISTINCT FROM 'parent' THEN
    RETURN jsonb_build_object('success', true, 'unread', 0, 'rows', '[]'::jsonb);
  END IF;

  SELECT count(*) INTO v_unread FROM public.parent_notifications WHERE parent_user_id = v_actor AND is_read = false;

  SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC), '[]'::jsonb) INTO v_rows FROM (
    SELECT n.id, n.student_id, s.name AS student_name, n.kind, n.title, n.body, n.notif_date, n.is_read, n.created_at
    FROM public.parent_notifications n
    LEFT JOIN public.students s ON s.id = n.student_id
    WHERE n.parent_user_id = v_actor
    ORDER BY n.created_at DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200)
  ) r;

  RETURN jsonb_build_object('success', true, 'unread', v_unread, 'rows', v_rows);
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_parent_notifications_read(p_user_id UUID, p_ids UUID[] DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_actor   UUID := public.app_session_user();
  v_updated INT;
BEGIN
  IF v_actor IS NULL OR p_user_id IS DISTINCT FROM v_actor OR public.app_session_role() IS DISTINCT FROM 'parent' THEN
    RETURN jsonb_build_object('success', false, 'message', 'الحساب غير صالح.');
  END IF;
  UPDATE public.parent_notifications
  SET is_read = true, read_at = now()
  WHERE parent_user_id = v_actor AND is_read = false AND (p_ids IS NULL OR id = ANY (p_ids));
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN jsonb_build_object('success', true, 'updated', v_updated);
END;
$$;

REVOKE ALL ON FUNCTION public.notify_student_parents(UUID, UUID, TEXT, DATE, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.retract_student_notification(UUID, UUID, TEXT, DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_parent_notifications(UUID, INT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.mark_parent_notifications_read(UUID, UUID[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.notify_student_parents(UUID, UUID, TEXT, DATE, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retract_student_notification(UUID, UUID, TEXT, DATE) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_parent_notifications(UUID, INT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_parent_notifications_read(UUID, UUID[]) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 5. ما يقرؤه ولي الأمر
--    list_parent_announcements: تعاميم (الجميع / أولياء الأمور) فقط
--    list_parent_class_students (جديدة): أبناؤه كاملة، وزملاء شُعبهم بحقول الإحصاء فقط
--       (الاسم يُستبدل بـ «طالب»، بلا هاتف ولا رسوم) — بدل تحميل جدول الطلاب كله.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_parent_announcements(p_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF public.app_session_user() IS NULL OR p_user_id IS DISTINCT FROM public.app_session_user()
     OR public.app_session_role() IS DISTINCT FROM 'parent' THEN
    RETURN '[]'::jsonb;
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(to_jsonb(a) ORDER BY a.created_at DESC) FROM (
      SELECT id, title, content, priority, created_by, created_at, audience, target_type
      FROM public.announcements
      WHERE COALESCE(is_deleted, false) = false
        AND audience IN ('all', 'parents')
        AND COALESCE(target_type, 'all') = 'all'
      ORDER BY created_at DESC LIMIT 50
    ) a
  ), '[]'::jsonb);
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

REVOKE ALL ON FUNCTION public.list_parent_announcements(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_parent_class_students() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_parent_announcements(UUID) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_parent_class_students() TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 6. Realtime: نشر الجداول التشغيلية (يُتجاوز إن لم يوجد النشر أو كان ينشر كل الجداول)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  t TEXT;
  v_all BOOLEAN;
BEGIN
  SELECT puballtables INTO v_all FROM pg_publication WHERE pubname = 'supabase_realtime';
  IF NOT FOUND OR v_all THEN
    RETURN;
  END IF;
  FOREACH t IN ARRAY ARRAY['students', 'classes', 'supervisors', 'supervisor_shifts', 'announcements',
                           'class_schedules', 'prayer_times', 'center_settings']
  LOOP
    IF to_regclass('public.' || t) IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM pg_publication_tables
                       WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    END IF;
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 7. مرة واحدة: مفاتيح الحضور القديمة (أسماء الأيام) -> تواريخ هذا الأسبوع.
--    - لا يلمس إلا الصفوف التي فيها مفاتيح قديمة
--    - مفاتيح التواريخ الموجودة لها الأولوية عند التعارض
--    - الأيام المستقبلية القديمة تُحذف
-- -----------------------------------------------------------------------------
WITH wk AS (
  SELECT (current_date - ((extract(dow FROM current_date)::int + 1) % 7)) AS sat
),
days AS (
  SELECT * FROM (VALUES ('السبت', 0), ('الأحد', 1), ('الاثنين', 2), ('الثلاثاء', 3),
                        ('الأربعاء', 4), ('الخميس', 5), ('الجمعة', 6)) v(name, off)
)
UPDATE public.students s
SET attendance_records = (
  SELECT COALESCE(jsonb_object_agg((wk.sat + d.off)::text, e.value), '{}'::jsonb)
  FROM jsonb_each(s.attendance_records) e
  JOIN days d ON d.name = e.key
  CROSS JOIN wk
  WHERE (wk.sat + d.off) <= current_date
) || (
  SELECT COALESCE(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
  FROM jsonb_each(s.attendance_records) e
  WHERE e.key ~ '^\d{4}-\d{2}-\d{2}$'
)
WHERE jsonb_typeof(s.attendance_records) = 'object'
  AND EXISTS (
    SELECT 1 FROM jsonb_object_keys(s.attendance_records) k WHERE k !~ '^\d{4}-\d{2}-\d{2}$'
  );

COMMIT;