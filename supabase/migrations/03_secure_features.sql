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
  IF v_actor IS NULL OR p_actor_id IS DISTINCT FROM v_actor OR v_role IS NULL OR v_role = 'parent' THEN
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
  IF v_actor IS NULL OR p_actor_id IS DISTINCT FROM v_actor OR v_role IS NULL OR v_role = 'parent' THEN
    RETURN jsonb_build_object('success', false, 'message', 'ليست لديك صلاحية.');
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
    WITH kids AS (
      SELECT ps.student_id FROM public.app_parent_students ps WHERE ps.parent_user_id = v_user
    ),
    kid_classes AS (
      SELECT DISTINCT s.class_id FROM public.students s
      WHERE s.id IN (SELECT student_id FROM kids) AND s.class_id IS NOT NULL
    )
    SELECT jsonb_agg(
      CASE WHEN s.id IN (SELECT student_id FROM kids)
        THEN to_jsonb(s)
        ELSE jsonb_build_object(
          'id', s.id,
          'name', 'طالب',
          'class_id', s.class_id,
          'status', s.status,
          'juz_memorized', s.juz_memorized,
          'guardian_phone', NULL,
          'tuition_paid', false,
          'tuition_amount', 0,
          'attendance_records', s.attendance_records,
          'passport_data', s.passport_data,
          'is_deleted', false
        )
      END
      ORDER BY s.name
    )
    FROM public.students s
    WHERE COALESCE(s.is_deleted, false) = false
      AND (
        s.id IN (SELECT student_id FROM kids)
        OR (s.status = 'approved' AND s.class_id IN (SELECT class_id FROM kid_classes))
      )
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