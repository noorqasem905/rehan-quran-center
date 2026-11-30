-- =============================================================================
-- 04_lockdown_rls.sql
-- المرحلة 4 — قفل الجداول: RLS بسياسات حسب الدور + سحب الصلاحيات المفتوحة عن anon
--
-- ⚠️ شغّله بعد:
--     01, 02, 03  (SQL)  +  نشر ملفات التطبيق 2..5 و 8، واجتياز اختبار الدخول والمشرفين وولي الأمر.
--   لأن التطبيق بعده لا يقرأ ولا يكتب إلا ما تسمح به السياسات حسب دور صاحب الجلسة.
--   ثم شغّل 05_revoke_internal_functions.sql و 06_security_hardening.sql بالترتيب.
--
-- ماذا يفعل:
--   1. دوال مساعدة تقرأ دور وشعبة ومشرف صاحب الجلسة (من ترويسة x-rehan-session).
--   2. يحذف كل سياسات RLS القديمة في مخطط public ويبني سياسات جديدة.
--   3. يسحب كل الصلاحيات من anon/authenticated (ومنها TRUNCATE) ثم يمنح فقط ما يحتاجه التطبيق.
--   4. مشغّلات تحمي الأعمدة الحساسة:
--        students    : ولي الأمر يغيّر passport_data فقط؛ المشرف العادي لا يغيّر الشعبة/الحالة/الرسوم؛
--                      الرسوم لمدير النظام ومسؤول المركز فقط.
--        supervisors : من التطبيق لا يتغير إلا is_deleted/deleted_at (الدور والبيانات عبر الدوال فقط)،
--                      ولا يُحذف منطقياً حساب إداري ولا حسابك.
--   5. جداول app_users, app_parent_students, parent_student, prayers_tracking, app_sessions ...:
--      لا وصول مباشر (RLS بلا سياسات + بلا صلاحيات). الدوال SECURITY DEFINER وحدها تصل إليها.
--   6. يحذف get_class_average() المعطلة.
--
-- يمكن إعادة التشغيل بأمان.
--
-- للرجوع عند طارئ (يعيد الوضع القديم المفتوح — لا تفعله إلا للضرورة):
--   GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated;
--   ALTER TABLE public.students DISABLE ROW LEVEL SECURITY;   -- وهكذا لكل جدول
-- =============================================================================

BEGIN;

SET LOCAL search_path = public, extensions;

-- -----------------------------------------------------------------------------
-- 1. دوال مساعدة (تُستدعى من السياسات)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_is_management()
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions
AS $$ SELECT COALESCE(public.app_session_role() IN ('system_admin', 'center_manager', 'general_supervisor'), false); $$;

CREATE OR REPLACE FUNCTION public.app_is_finance()
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions
AS $$ SELECT COALESCE(public.app_session_role() IN ('system_admin', 'center_manager'), false); $$;

CREATE OR REPLACE FUNCTION public.app_is_class_supervisor()
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions
AS $$ SELECT COALESCE(public.app_session_role() = 'class_supervisor', false); $$;

CREATE OR REPLACE FUNCTION public.app_is_parent()
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions
AS $$ SELECT COALESCE(public.app_session_role() = 'parent', false); $$;

-- سجل مشرف صاحب الجلسة: بالربط user_id أولاً، ثم (للحسابات القديمة غير المربوطة) بالاسم
CREATE OR REPLACE FUNCTION public.app_session_supervisor_id()
RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions
AS $$
  SELECT COALESCE(
    (SELECT s.id FROM public.supervisors s
      WHERE s.user_id = public.app_session_user() AND COALESCE(s.is_deleted, false) = false LIMIT 1),
    (SELECT s.id FROM public.supervisors s
      JOIN public.app_users a ON a.id = public.app_session_user()
      WHERE s.user_id IS NULL AND COALESCE(s.is_deleted, false) = false
        AND lower(trim(s.name)) = lower(trim(a.full_name)) LIMIT 1)
  );
$$;

CREATE OR REPLACE FUNCTION public.app_session_class_id()
RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions
AS $$
  SELECT COALESCE(
    (SELECT s.assigned_class_id FROM public.supervisors s WHERE s.id = public.app_session_supervisor_id()),
    (SELECT a.assigned_class_id FROM public.app_users a WHERE a.id = public.app_session_user())
  );
$$;

CREATE OR REPLACE FUNCTION public.app_is_parent_of_student(p_student_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions
AS $$
  SELECT public.app_is_parent() AND EXISTS (
    SELECT 1 FROM public.app_parent_students ps
    WHERE ps.parent_user_id = public.app_session_user() AND ps.student_id = p_student_id
  );
$$;

CREATE OR REPLACE FUNCTION public.app_parent_has_class(p_class_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, extensions
AS $$
  SELECT public.app_is_parent() AND p_class_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.app_parent_students ps
    JOIN public.students s ON s.id = ps.student_id
    WHERE ps.parent_user_id = public.app_session_user() AND s.class_id = p_class_id
  );
$$;

REVOKE ALL ON FUNCTION public.app_is_management(), public.app_is_finance(), public.app_is_class_supervisor(),
  public.app_is_parent(), public.app_session_supervisor_id(), public.app_session_class_id(),
  public.app_is_parent_of_student(UUID), public.app_parent_has_class(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_is_management(), public.app_is_finance(), public.app_is_class_supervisor(),
  public.app_is_parent(), public.app_session_supervisor_id(), public.app_session_class_id(),
  public.app_is_parent_of_student(UUID), public.app_parent_has_class(UUID) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. حذف كل السياسات القديمة في public
-- -----------------------------------------------------------------------------
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT schemaname, tablename, policyname FROM pg_policies WHERE schemaname = 'public' LOOP
    EXECUTE format('DROP POLICY %I ON %I.%I', r.policyname, r.schemaname, r.tablename);
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 3. تفعيل RLS وسحب الصلاحيات المفتوحة
-- -----------------------------------------------------------------------------
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'students', 'classes', 'supervisors', 'supervisor_shifts', 'announcements', 'class_schedules',
    'prayer_times', 'center_settings', 'app_users', 'app_parent_students', 'parent_student',
    'prayers_tracking', 'app_sessions', 'app_login_attempts', 'audit_logs', 'parent_notifications'
  ] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    END IF;
  END LOOP;
END $$;

-- ما يحتاجه التطبيق فقط (كل شيء آخر يمر عبر الدوال)
GRANT SELECT, INSERT, UPDATE, DELETE ON public.students          TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.classes           TO anon, authenticated;
GRANT SELECT, UPDATE                 ON public.supervisors       TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE         ON public.supervisor_shifts TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE         ON public.announcements     TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE         ON public.class_schedules   TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE         ON public.prayer_times      TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE         ON public.center_settings   TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4. السياسات
--    (SELECT f()) تُحسب مرة واحدة للاستعلام بدل كل صف.
-- -----------------------------------------------------------------------------

-- ---- students ----
CREATE POLICY students_select ON public.students FOR SELECT TO anon, authenticated USING (
  (SELECT public.app_is_management())
  OR (
    COALESCE(is_deleted, false) = false AND (
      ((SELECT public.app_is_class_supervisor())
         AND class_id IS NOT DISTINCT FROM (SELECT public.app_session_class_id())
         AND status IN ('approved', 'pending_approval'))
      OR public.app_is_parent_of_student(id)
    )
  )
);
CREATE POLICY students_insert ON public.students FOR INSERT TO anon, authenticated WITH CHECK (
  (SELECT public.app_is_management())
  OR (
    (SELECT public.app_is_class_supervisor())
    AND class_id IS NOT DISTINCT FROM (SELECT public.app_session_class_id())
    AND status = 'pending_approval'
    AND COALESCE(is_deleted, false) = false
  )
);
CREATE POLICY students_update ON public.students FOR UPDATE TO anon, authenticated
USING (
  (SELECT public.app_is_management())
  OR (
    COALESCE(is_deleted, false) = false AND (
      ((SELECT public.app_is_class_supervisor())
         AND class_id IS NOT DISTINCT FROM (SELECT public.app_session_class_id()))
      OR public.app_is_parent_of_student(id)
    )
  )
)
WITH CHECK (
  (SELECT public.app_is_management())
  OR (
    COALESCE(is_deleted, false) = false AND (
      ((SELECT public.app_is_class_supervisor())
         AND class_id IS NOT DISTINCT FROM (SELECT public.app_session_class_id()))
      OR public.app_is_parent_of_student(id)
    )
  )
);
CREATE POLICY students_delete ON public.students FOR DELETE TO anon, authenticated USING (
  (SELECT public.app_is_management())
);

-- ---- classes ----
CREATE POLICY classes_select ON public.classes FOR SELECT TO anon, authenticated USING (
  (SELECT public.app_is_management())
  OR (
    COALESCE(is_deleted, false) = false
    AND ((SELECT public.app_is_class_supervisor()) OR public.app_parent_has_class(id))
  )
);
CREATE POLICY classes_insert ON public.classes FOR INSERT TO anon, authenticated WITH CHECK ((SELECT public.app_is_management()));
CREATE POLICY classes_update ON public.classes FOR UPDATE TO anon, authenticated
  USING ((SELECT public.app_is_management())) WITH CHECK ((SELECT public.app_is_management()));
CREATE POLICY classes_delete ON public.classes FOR DELETE TO anon, authenticated USING ((SELECT public.app_is_management()));

-- ---- supervisors (الموظف العادي يرى سجله فقط؛ التعديل عبر الدوال، والتطبيق يحدّث الحذف المنطقي فقط) ----
CREATE POLICY supervisors_select ON public.supervisors FOR SELECT TO anon, authenticated USING (
  (SELECT public.app_is_management())
  OR (
    (SELECT public.app_is_class_supervisor())
    AND id IS NOT DISTINCT FROM (SELECT public.app_session_supervisor_id())
  )
);
CREATE POLICY supervisors_update ON public.supervisors FOR UPDATE TO anon, authenticated
  USING ((SELECT public.app_is_management())) WITH CHECK ((SELECT public.app_is_management()));

-- ---- supervisor_shifts ----
CREATE POLICY shifts_select ON public.supervisor_shifts FOR SELECT TO anon, authenticated USING (
  (SELECT public.app_is_management())
  OR (
    (SELECT public.app_is_class_supervisor())
    AND supervisor_id IS NOT DISTINCT FROM (SELECT public.app_session_supervisor_id())
  )
);
CREATE POLICY shifts_insert ON public.supervisor_shifts FOR INSERT TO anon, authenticated WITH CHECK (
  (SELECT public.app_is_management())
  OR (
    (SELECT public.app_is_class_supervisor())
    AND supervisor_id IS NOT DISTINCT FROM (SELECT public.app_session_supervisor_id())
    AND COALESCE(approved, false) = false
  )
);
CREATE POLICY shifts_update ON public.supervisor_shifts FOR UPDATE TO anon, authenticated
USING (
  (SELECT public.app_is_management())
  OR (
    (SELECT public.app_is_class_supervisor())
    AND supervisor_id IS NOT DISTINCT FROM (SELECT public.app_session_supervisor_id())
    AND COALESCE(approved, false) = false
  )
)
WITH CHECK (
  (SELECT public.app_is_management())
  OR (
    (SELECT public.app_is_class_supervisor())
    AND supervisor_id IS NOT DISTINCT FROM (SELECT public.app_session_supervisor_id())
    AND COALESCE(approved, false) = false
  )
);

-- ---- announcements (ولي الأمر يقرأها عبر list_parent_announcements فقط) ----
CREATE POLICY announcements_select ON public.announcements FOR SELECT TO anon, authenticated USING (
  (SELECT public.app_is_management())
  OR (
    (SELECT public.app_is_class_supervisor())
    AND COALESCE(is_deleted, false) = false
    AND audience <> 'parents'
    AND (target_type = 'all' OR target_supervisor_id IS NOT DISTINCT FROM (SELECT public.app_session_supervisor_id()))
  )
);
CREATE POLICY announcements_insert ON public.announcements FOR INSERT TO anon, authenticated WITH CHECK ((SELECT public.app_is_management()));
CREATE POLICY announcements_update ON public.announcements FOR UPDATE TO anon, authenticated
  USING ((SELECT public.app_is_management())) WITH CHECK ((SELECT public.app_is_management()));

-- ---- class_schedules ----
CREATE POLICY schedules_select ON public.class_schedules FOR SELECT TO anon, authenticated USING (
  (SELECT public.app_is_management())
  OR ((SELECT public.app_is_class_supervisor()) AND class_id IS NOT DISTINCT FROM (SELECT public.app_session_class_id()))
  OR public.app_parent_has_class(class_id)
);
CREATE POLICY schedules_insert ON public.class_schedules FOR INSERT TO anon, authenticated WITH CHECK ((SELECT public.app_is_management()));
CREATE POLICY schedules_update ON public.class_schedules FOR UPDATE TO anon, authenticated
  USING ((SELECT public.app_is_management())) WITH CHECK ((SELECT public.app_is_management()));

-- ---- prayer_times / center_settings: قراءة لأي جلسة صالحة، كتابة للإدارة ----
CREATE POLICY prayer_times_select ON public.prayer_times FOR SELECT TO anon, authenticated USING ((SELECT public.app_session_user()) IS NOT NULL);
CREATE POLICY prayer_times_insert ON public.prayer_times FOR INSERT TO anon, authenticated WITH CHECK ((SELECT public.app_is_management()));
CREATE POLICY prayer_times_update ON public.prayer_times FOR UPDATE TO anon, authenticated
  USING ((SELECT public.app_is_management())) WITH CHECK ((SELECT public.app_is_management()));

CREATE POLICY center_settings_select ON public.center_settings FOR SELECT TO anon, authenticated USING ((SELECT public.app_session_user()) IS NOT NULL);
CREATE POLICY center_settings_insert ON public.center_settings FOR INSERT TO anon, authenticated WITH CHECK ((SELECT public.app_is_management()));
CREATE POLICY center_settings_update ON public.center_settings FOR UPDATE TO anon, authenticated
  USING ((SELECT public.app_is_management())) WITH CHECK ((SELECT public.app_is_management()));

-- -----------------------------------------------------------------------------
-- 5. مشغّلات حماية الأعمدة (تعمل على طلبات anon/authenticated فقط؛ دوال SECURITY DEFINER
--    وSQL Editor تعمل بصلاحية المالك فلا تتأثر)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.students_guard_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
DECLARE
  v_role TEXT;
  v_allowed TEXT[];
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;
  v_role := public.app_session_role();

  IF (NEW.tuition_paid IS DISTINCT FROM OLD.tuition_paid OR NEW.tuition_amount IS DISTINCT FROM OLD.tuition_amount)
     AND NOT public.app_is_finance() THEN
    RAISE EXCEPTION 'لا تملك صلاحية تعديل الرسوم.' USING ERRCODE = '42501';
  END IF;

  IF v_role IN ('system_admin', 'center_manager', 'general_supervisor') THEN
    RETURN NEW;
  ELSIF v_role = 'class_supervisor' THEN
    v_allowed := ARRAY['name', 'juz_memorized', 'guardian_phone', 'attendance_records', 'passport_data'];
  ELSIF v_role = 'parent' THEN
    v_allowed := ARRAY['passport_data'];
  ELSE
    RAISE EXCEPTION 'غير مصرح.' USING ERRCODE = '42501';
  END IF;

  IF (to_jsonb(NEW) - v_allowed) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed) THEN
    RAISE EXCEPTION 'لا تملك صلاحية تعديل هذه البيانات.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS students_guard_columns_trg ON public.students;
CREATE TRIGGER students_guard_columns_trg
  BEFORE UPDATE ON public.students
  FOR EACH ROW EXECUTE FUNCTION public.students_guard_columns();

CREATE OR REPLACE FUNCTION public.supervisors_guard_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions
AS $$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;

  IF (to_jsonb(NEW) - ARRAY['is_deleted', 'deleted_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['is_deleted', 'deleted_at']) THEN
    RAISE EXCEPTION 'بيانات المشرف والدور تُعدَّل عبر دوال الإدارة فقط.' USING ERRCODE = '42501';
  END IF;

  IF COALESCE(NEW.is_deleted, false) = true AND COALESCE(OLD.is_deleted, false) = false THEN
    IF OLD.role IN ('general_supervisor', 'system_admin', 'center_manager', 'it_admin') OR OLD.role_title = 'المشرف العام' THEN
      RAISE EXCEPTION 'محظور: هذا حساب إداري محمي. غيّر دوره أولاً ثم احذفه.' USING ERRCODE = '42501';
    END IF;
    IF OLD.user_id IS NOT NULL AND OLD.user_id = public.app_session_user() THEN
      RAISE EXCEPTION 'لا يمكنك حذف حسابك أنت.' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS supervisors_guard_columns_trg ON public.supervisors;
CREATE TRIGGER supervisors_guard_columns_trg
  BEFORE UPDATE ON public.supervisors
  FOR EACH ROW EXECUTE FUNCTION public.supervisors_guard_columns();

CREATE OR REPLACE FUNCTION public.set_supervisor_archived(p_supervisor_id UUID, p_is_deleted BOOLEAN)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_actor UUID := public.app_session_user();
  v_target RECORD;
BEGIN
  IF v_actor IS NULL OR NOT public.app_is_management() THEN
    RAISE EXCEPTION 'غير مصرح.' USING ERRCODE = '42501';
  END IF;
  IF p_is_deleted IS NULL THEN
    RAISE EXCEPTION 'حالة الأرشفة غير صالحة.' USING ERRCODE = '22023';
  END IF;

  SELECT role, role_title, user_id
    INTO v_target
    FROM public.supervisors
    WHERE id = p_supervisor_id
    FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'لم يتم العثور على المشرف.' USING ERRCODE = 'P0002';
  END IF;
  IF v_target.role IN ('general_supervisor', 'system_admin', 'center_manager', 'it_admin')
     OR v_target.role_title = 'المشرف العام' THEN
    RAISE EXCEPTION 'محظور: هذا حساب إداري محمي.' USING ERRCODE = '42501';
  END IF;
  IF p_is_deleted AND v_target.user_id = v_actor THEN
    RAISE EXCEPTION 'لا يمكنك حذف حسابك أنت.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.supervisors
    SET is_deleted = p_is_deleted,
        deleted_at = CASE WHEN p_is_deleted THEN now() ELSE NULL END
    WHERE id = p_supervisor_id;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.set_supervisor_archived(UUID, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_supervisor_archived(UUID, BOOLEAN) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 6. تنظيف
-- -----------------------------------------------------------------------------
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT p.oid::regprocedure AS sig FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'get_class_average' LOOP
    EXECUTE 'DROP FUNCTION ' || r.sig;
  END LOOP;
END $$;

COMMIT;

-- =============================================================================
-- فحوصات بعد التشغيل (للقراءة فقط — شغّلها يدوياً وأرسل لي النتيجة إن ظهر شيء غريب)
-- =============================================================================
-- 1) صلاحيات anon على الجداول (المتوقع فقط: students/classes SELECT,INSERT,UPDATE,DELETE؛
--    supervisors SELECT,UPDATE؛ الباقي SELECT,INSERT,UPDATE؛ ولا شيء على app_users وغيرها):
--   SELECT table_name, string_agg(privilege_type, ',' ORDER BY privilege_type) AS privs
--   FROM information_schema.role_table_grants
--   WHERE table_schema = 'public' AND grantee = 'anon' GROUP BY table_name ORDER BY 1;
--
-- 2) دوال public يستطيع anon تنفيذها (يجب أن تكون فقط دوال التطبيق المعروفة):
--   SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
--   FROM pg_proc p
--   WHERE p.pronamespace = 'public'::regnamespace
--     AND has_function_privilege('anon', p.oid, 'EXECUTE')
--   ORDER BY 1;
--
-- 3) جداول بلا RLS (يجب ألا يظهر شيء):
--   SELECT relname FROM pg_class
--   WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND NOT relrowsecurity;