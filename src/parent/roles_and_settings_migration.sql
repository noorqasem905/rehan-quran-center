-- =============================================================================
-- roles_and_settings_migration.sql   (written against the LIVE database schema)
--
-- One file. It REPLACES the earlier parent_migration.sql and the earlier version of this
-- file, which were written against schema.sql and do not match your live tables.
-- Do NOT run those. Run this one, once, in the Supabase SQL Editor. It is safe to re-run.
--
--   1. Five roles: system_admin, center_manager, general_supervisor,
--                  class_supervisor (= "مشرف عادي"), parent
--   2. Parent accounts (a parent logs in through app_users, like staff)
--   3. Per-user settings (app_users.settings)
--   4. Login keeps working for existing plaintext passwords and upgrades each one to a
--      bcrypt hash the first time that user signs in
--   5. A system_admin account if none exists
--
-- Your live structure that this relies on:
--   app_users(id, username, password_hash, full_name, role, assigned_class_id, created_at, role_title)
--   supervisors(id, user_id -> app_users.id, name, role, role_title, ..., is_deleted)
--   The existing table parent_student (auth.users based) is left untouched.
-- =============================================================================

BEGIN;

SET LOCAL search_path = public, extensions;

-- -----------------------------------------------------------------------------
-- 1. Columns
-- -----------------------------------------------------------------------------
ALTER TABLE public.app_users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.app_users ADD COLUMN IF NOT EXISTS settings  JSONB   NOT NULL DEFAULT '{}'::jsonb;

-- -----------------------------------------------------------------------------
-- 2. Role constraints
-- -----------------------------------------------------------------------------
ALTER TABLE public.app_users   DROP CONSTRAINT IF EXISTS app_users_role_check;
ALTER TABLE public.supervisors DROP CONSTRAINT IF EXISTS supervisors_role_check;

-- "it_admin" is the old name of system_admin (it only ever existed in supervisors)
UPDATE public.supervisors
SET role = 'system_admin',
    role_title = CASE WHEN role_title IN ('المشرف العام', 'IT', 'فني') THEN 'مدير النظام' ELSE role_title END
WHERE role = 'it_admin';

-- Keep app_users.role equal to the linked supervisor's role (login prefers the supervisor's).
UPDATE public.app_users u
SET role = s.role
FROM public.supervisors s
WHERE s.user_id = u.id
  AND s.role IN ('system_admin', 'center_manager', 'general_supervisor', 'class_supervisor')
  AND u.role IS DISTINCT FROM s.role;

ALTER TABLE public.app_users
  ADD CONSTRAINT app_users_role_check
  CHECK (role IN ('system_admin', 'center_manager', 'general_supervisor', 'class_supervisor', 'parent'));

ALTER TABLE public.supervisors
  ADD CONSTRAINT supervisors_role_check
  CHECK (role IN ('system_admin', 'center_manager', 'general_supervisor', 'class_supervisor'));

-- -----------------------------------------------------------------------------
-- 3. Parent <-> student links (new table; yours "parent_student" is not touched)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.app_parent_students (
  parent_user_id UUID NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  student_id     UUID NOT NULL REFERENCES public.students(id)  ON DELETE CASCADE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  PRIMARY KEY (parent_user_id, student_id)
);
ALTER TABLE public.app_parent_students ENABLE ROW LEVEL SECURITY;
-- no policies on purpose: reachable only through the functions below

-- -----------------------------------------------------------------------------
-- 4. Passwords: accept legacy plaintext AND bcrypt
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_password_matches(p_stored TEXT, p_plain TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = public, extensions
AS $$
  SELECT CASE
    WHEN p_stored ~ '^\$2[abxy]\$[0-9]{2}\$.{53}$' THEN crypt(p_plain, p_stored) = p_stored
    ELSE p_stored = p_plain               -- legacy plaintext, upgraded on next successful login
  END;
$$;
REVOKE ALL ON FUNCTION public.app_password_matches(TEXT, TEXT) FROM PUBLIC;

-- -----------------------------------------------------------------------------
-- 5. Login
--    - same result keys as before, plus student_ids (parents) and settings
--    - a supervisor who was moved to the trash (supervisors.is_deleted) can no longer sign in
--    - a parent never inherits a supervisor's role, even if the names are identical
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.verify_app_user(p_username TEXT, p_password TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user         RECORD;
  v_sup_id       UUID;
  v_sup_name     TEXT;
  v_sup_role     TEXT;
  v_sup_title    TEXT;
  v_sup_class    UUID;
  v_sup_deleted  BOOLEAN := false;
  v_found_sup    BOOLEAN := false;
  v_role         TEXT;
  v_students     JSONB := '[]'::jsonb;
BEGIN
  SELECT * INTO v_user
  FROM public.app_users
  WHERE lower(username) = lower(trim(p_username)) AND is_active = true
  LIMIT 1;

  IF NOT FOUND OR NOT public.app_password_matches(v_user.password_hash, p_password) THEN
    RETURN jsonb_build_object('success', false, 'message', 'اسم المستخدم أو كلمة المرور غير صحيحة');
  END IF;

  IF v_user.role <> 'parent' THEN
    -- linked supervisor record: by user_id first, then (legacy accounts) by exact name
    SELECT s.id, s.name, s.role, s.role_title, s.assigned_class_id, COALESCE(s.is_deleted, false)
      INTO v_sup_id, v_sup_name, v_sup_role, v_sup_title, v_sup_class, v_sup_deleted
    FROM public.supervisors s
    WHERE s.user_id = v_user.id
    ORDER BY COALESCE(s.is_deleted, false)
    LIMIT 1;
    v_found_sup := FOUND;

    IF NOT v_found_sup THEN
      SELECT s.id, s.name, s.role, s.role_title, s.assigned_class_id, COALESCE(s.is_deleted, false)
        INTO v_sup_id, v_sup_name, v_sup_role, v_sup_title, v_sup_class, v_sup_deleted
      FROM public.supervisors s
      WHERE lower(trim(s.name)) = lower(trim(v_user.full_name)) AND COALESCE(s.is_deleted, false) = false
      LIMIT 1;
      v_found_sup := FOUND;
    END IF;

    IF v_found_sup AND v_sup_deleted THEN
      RETURN jsonb_build_object('success', false, 'message', 'تم إيقاف هذا الحساب. يرجى مراجعة الإدارة.');
    END IF;
  ELSE
    SELECT COALESCE(jsonb_agg(ps.student_id), '[]'::jsonb) INTO v_students
    FROM public.app_parent_students ps WHERE ps.parent_user_id = v_user.id;
  END IF;

  v_role := CASE WHEN v_user.role = 'parent' THEN 'parent' ELSE COALESCE(v_sup_role, v_user.role) END;
  IF v_role = 'it_admin' THEN v_role := 'system_admin'; END IF;

  -- first successful login after the upgrade: replace a plaintext password with a bcrypt hash
  IF v_user.password_hash !~ '^\$2[abxy]\$[0-9]{2}\$.{53}$' THEN
    UPDATE public.app_users SET password_hash = crypt(p_password, gen_salt('bf')) WHERE id = v_user.id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'id', v_user.id,
    'supervisor_id', v_sup_id,
    'username', v_user.username,
    'name', COALESCE(v_sup_name, v_user.full_name),
    'role', v_role,
    'role_title', COALESCE(v_sup_title, v_user.role_title, 'مشرف عادي'),
    'assigned_class_id', COALESCE(v_sup_class, v_user.assigned_class_id),
    'student_ids', v_students,
    'settings', COALESCE(v_user.settings, '{}'::jsonb)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_app_user(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_app_user(TEXT, TEXT) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 6. Creating staff accounts (same signature and result keys as your live function, plus
--    "id" and "supervisor", which the app needs to show the new row without a reload)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_new_supervisor(
  p_name TEXT, p_username TEXT, p_password TEXT, p_role TEXT, p_role_title TEXT, p_class_id UUID,
  p_phone TEXT, p_national_id TEXT, p_qualification TEXT, p_specialty TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_clean_username TEXT;
  v_user_id        UUID;
  v_supervisor     public.supervisors;
BEGIN
  IF p_role IS NULL OR p_role NOT IN ('system_admin', 'center_manager', 'general_supervisor', 'class_supervisor') THEN
    RETURN jsonb_build_object('success', false, 'message', 'دور الحساب غير صالح.');
  END IF;
  IF COALESCE(trim(p_name), '') = '' THEN
    RETURN jsonb_build_object('success', false, 'message', 'الاسم مطلوب.');
  END IF;
  IF length(COALESCE(p_password, '')) < 8 THEN
    RETURN jsonb_build_object('success', false, 'message', 'كلمة المرور يجب أن تكون 8 أحرف على الأقل.');
  END IF;

  v_clean_username := lower(trim(p_username));
  IF COALESCE(v_clean_username, '') = '' THEN        -- same leniency as the live function
    RETURN jsonb_build_object('success', false, 'message', 'اسم المستخدم مطلوب.');
  END IF;
  IF EXISTS (SELECT 1 FROM public.app_users WHERE lower(username) = v_clean_username) THEN
    RETURN jsonb_build_object('success', false, 'message', 'اسم المستخدم هذا محجوز مسبقاً، يرجى اختيار اسم مستخدم آخر.');
  END IF;

  INSERT INTO public.app_users (username, password_hash, full_name, role, role_title, assigned_class_id)
  VALUES (v_clean_username, crypt(p_password, gen_salt('bf')), p_name, p_role, p_role_title, p_class_id)
  RETURNING id INTO v_user_id;

  INSERT INTO public.supervisors (user_id, name, role, role_title, assigned_class_id, phone, national_id, qualification, specialty)
  VALUES (v_user_id, p_name, p_role, p_role_title, p_class_id, p_phone, p_national_id, p_qualification, p_specialty)
  RETURNING * INTO v_supervisor;

  RETURN jsonb_build_object(
    'success', true,
    'id', v_supervisor.id,
    'supervisor_id', v_supervisor.id,
    'user_id', v_user_id,
    'username', v_clean_username,
    'name', p_name,
    'role', p_role,
    'role_title', p_role_title,
    'assigned_class_id', p_class_id,
    'phone', p_phone,
    'national_id', p_national_id,
    'qualification', p_qualification,
    'specialty', p_specialty,
    'supervisor', to_jsonb(v_supervisor)
  );
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('success', false, 'message', 'حدث خطأ أثناء حفظ المشرف: ' || SQLERRM);
END;
$$;

REVOKE ALL ON FUNCTION public.register_new_supervisor(TEXT, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_new_supervisor(TEXT, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 7. Changing a role updates BOTH tables (supervisors.role is what login reads first)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_supervisor_role(
  p_supervisor_id UUID, p_role TEXT, p_role_title TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_old_role TEXT;
  v_user_id  UUID;
BEGIN
  IF p_role IS NULL OR p_role NOT IN ('system_admin', 'center_manager', 'general_supervisor', 'class_supervisor') THEN
    RETURN jsonb_build_object('success', false, 'message', 'دور الحساب غير صالح.');
  END IF;

  SELECT role, user_id INTO v_old_role, v_user_id FROM public.supervisors WHERE id = p_supervisor_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'message', 'المشرف غير موجود.');
  END IF;

  -- never leave the system without an active system admin
  IF v_old_role IN ('system_admin', 'it_admin') AND p_role <> 'system_admin' AND NOT EXISTS (
    SELECT 1 FROM public.supervisors s
    JOIN public.app_users u ON u.id = s.user_id AND u.is_active = true
    WHERE s.role = 'system_admin' AND COALESCE(s.is_deleted, false) = false AND s.id <> p_supervisor_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'message', 'لا يمكن إزالة آخر مدير نظام.');
  END IF;

  UPDATE public.supervisors
  SET role = p_role, role_title = COALESCE(NULLIF(p_role_title, ''), role_title)
  WHERE id = p_supervisor_id;

  IF v_user_id IS NOT NULL THEN
    UPDATE public.app_users
    SET role = p_role, role_title = COALESCE(NULLIF(p_role_title, ''), role_title)
    WHERE id = v_user_id;
  END IF;

  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.set_supervisor_role(UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_supervisor_role(UUID, TEXT, TEXT) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 8. Administrative accounts cannot be deleted directly (demote first with set_supervisor_role)
--    Your existing function only protected general_supervisor.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_general_supervisor_deletion()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.role IN ('general_supervisor', 'system_admin', 'center_manager', 'it_admin') THEN
    RAISE EXCEPTION 'خطأ أمني: محظور حذف حساب إداري مباشرة. غيّر دوره أولاً.';
  END IF;
  RETURN OLD;
END;
$$;

CREATE OR REPLACE FUNCTION public.permanently_delete_supervisor(p_supervisor_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user_id  UUID;
  v_sup_role TEXT;
BEGIN
  SELECT user_id, role INTO v_user_id, v_sup_role FROM public.supervisors WHERE id = p_supervisor_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'message', 'المشرف غير موجود.');
  END IF;

  IF v_sup_role IN ('general_supervisor', 'system_admin', 'center_manager', 'it_admin') THEN
    RETURN jsonb_build_object('success', false, 'message', 'محظور أمنياً: لا يمكن حذف حساب إداري مباشرة. غيّر دوره أولاً.');
  END IF;

  DELETE FROM public.supervisor_shifts WHERE supervisor_id = p_supervisor_id;
  DELETE FROM public.supervisors WHERE id = p_supervisor_id;
  IF v_user_id IS NOT NULL THEN
    DELETE FROM public.app_users WHERE id = v_user_id;
  END IF;

  RETURN jsonb_build_object('success', true, 'message', 'تم حذف المشرف وسجلاته وحسابه نهائياً بنجاح.');
EXCEPTION WHEN OTHERS THEN
  RETURN jsonb_build_object('success', false, 'message', 'خطأ أثناء الحذف: ' || SQLERRM);
END;
$$;

REVOKE ALL ON FUNCTION public.permanently_delete_supervisor(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.permanently_delete_supervisor(UUID) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 9. Parent accounts
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_parent_account(
  p_name TEXT, p_username TEXT, p_password TEXT, p_student_ids UUID[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_clean_username TEXT := lower(trim(p_username));
  v_user           public.app_users;
BEGIN
  IF COALESCE(trim(p_name), '') = '' THEN
    RETURN jsonb_build_object('success', false, 'message', 'اسم ولي الأمر مطلوب.');
  END IF;
  IF v_clean_username IS NULL OR v_clean_username !~ '^[a-z0-9._-]+$' THEN
    RETURN jsonb_build_object('success', false, 'message', 'اسم المستخدم غير صالح.');
  END IF;
  IF length(COALESCE(p_password, '')) < 8 THEN
    RETURN jsonb_build_object('success', false, 'message', 'كلمة المرور يجب أن تكون 8 أحرف على الأقل.');
  END IF;
  IF p_student_ids IS NULL OR array_length(p_student_ids, 1) IS NULL THEN
    RETURN jsonb_build_object('success', false, 'message', 'اختر ابناً واحداً على الأقل.');
  END IF;
  IF EXISTS (SELECT 1 FROM public.app_users WHERE lower(username) = v_clean_username) THEN
    RETURN jsonb_build_object('success', false, 'message', 'اسم المستخدم محجوز.');
  END IF;

  INSERT INTO public.app_users (username, password_hash, full_name, role, role_title)
  VALUES (v_clean_username, crypt(p_password, gen_salt('bf')), trim(p_name), 'parent', 'ولي أمر')
  RETURNING * INTO v_user;

  INSERT INTO public.app_parent_students (parent_user_id, student_id)
  SELECT v_user.id, s.id FROM public.students s
  WHERE s.id = ANY(p_student_ids) AND COALESCE(s.is_deleted, false) = false;

  RETURN jsonb_build_object(
    'success', true,
    'parent', jsonb_build_object(
      'id', v_user.id, 'username', v_user.username, 'name', v_user.full_name, 'is_active', v_user.is_active,
      'student_ids', COALESCE((SELECT jsonb_agg(ps.student_id) FROM public.app_parent_students ps WHERE ps.parent_user_id = v_user.id), '[]'::jsonb)
    )
  );
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'message', 'اسم المستخدم محجوز.');
END;
$$;

CREATE OR REPLACE FUNCTION public.list_parents()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', u.id, 'username', u.username, 'name', u.full_name, 'is_active', u.is_active,
      'student_ids', COALESCE((SELECT jsonb_agg(ps.student_id) FROM public.app_parent_students ps WHERE ps.parent_user_id = u.id), '[]'::jsonb)
    ) ORDER BY u.created_at
  ), '[]'::jsonb)
  FROM public.app_users u
  WHERE u.role = 'parent';
$$;

CREATE OR REPLACE FUNCTION public.set_parent_active(p_user_id UUID, p_is_active BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  UPDATE public.app_users SET is_active = p_is_active WHERE id = p_user_id AND role = 'parent';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'message', 'الحساب غير موجود.');
  END IF;
  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.register_parent_account(TEXT, TEXT, TEXT, UUID[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_parents() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_parent_active(UUID, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_parent_account(TEXT, TEXT, TEXT, UUID[]) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_parents() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_parent_active(UUID, BOOLEAN) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 10. Per-user settings (إعداداتي)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_user_settings(p_user_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT COALESCE((SELECT settings FROM public.app_users WHERE id = p_user_id AND is_active = true), '{}'::jsonb);
$$;

CREATE OR REPLACE FUNCTION public.save_user_settings(p_user_id UUID, p_settings JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF p_settings IS NULL OR jsonb_typeof(p_settings) <> 'object' THEN
    RETURN jsonb_build_object('success', false, 'message', 'صيغة الإعدادات غير صالحة.');
  END IF;
  IF octet_length(p_settings::text) > 8192 THEN
    RETURN jsonb_build_object('success', false, 'message', 'حجم الإعدادات كبير جداً.');
  END IF;

  UPDATE public.app_users SET settings = p_settings WHERE id = p_user_id AND is_active = true;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'message', 'الحساب غير موجود.');
  END IF;
  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.get_user_settings(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.save_user_settings(UUID, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_user_settings(UUID) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_user_settings(UUID, JSONB) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 11. Make sure a system_admin exists (acts only when there is none)
-- -----------------------------------------------------------------------------
-- 11a. Promote the oldest general supervisor. They already had full access, including
--      payments, before this migration, so nobody gains or loses anything unexpectedly.
DO $$
DECLARE v_user UUID;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.supervisors s
    JOIN public.app_users u ON u.id = s.user_id AND u.is_active = true
    WHERE s.role = 'system_admin' AND COALESCE(s.is_deleted, false) = false
  ) THEN
    SELECT u.id INTO v_user
    FROM public.app_users u
    WHERE u.role = 'general_supervisor' AND u.is_active = true
    ORDER BY u.created_at, u.id
    LIMIT 1;

    IF v_user IS NOT NULL THEN
      UPDATE public.app_users SET role = 'system_admin', role_title = 'مدير النظام' WHERE id = v_user;
      UPDATE public.supervisors SET role = 'system_admin', role_title = 'مدير النظام' WHERE user_id = v_user;
      RAISE NOTICE 'Promoted existing general supervisor % to system_admin.', v_user;
    END IF;
  END IF;
END $$;

-- 11b. Brand-new empty system only: create "sysadmin" with a random one-time password.
--      The password is returned ONCE in the result grid below. Copy it, sign in, change it.
--      (Returns no rows when a system admin already exists.)
WITH new_pw AS (
  SELECT encode(gen_random_bytes(9), 'hex') AS pw
),
created AS (
  INSERT INTO public.app_users (username, password_hash, full_name, role, role_title)
  SELECT 'sysadmin', crypt(new_pw.pw, gen_salt('bf')), 'مدير النظام', 'system_admin', 'مدير النظام'
  FROM new_pw
  WHERE NOT EXISTS (
    SELECT 1 FROM public.app_users WHERE role = 'system_admin' AND is_active = true
  )
  ON CONFLICT (username) DO NOTHING
  RETURNING id, username
),
linked AS (
  INSERT INTO public.supervisors (user_id, name, role, role_title)
  SELECT id, 'مدير النظام', 'system_admin', 'مدير النظام' FROM created
  RETURNING id
)
SELECT created.username, new_pw.pw AS temporary_password
FROM created, new_pw;

COMMIT;

-- -----------------------------------------------------------------------------
-- Optional read-only checks (run them yourself; nothing here changes data)
-- -----------------------------------------------------------------------------
-- Accounts per role:
--   SELECT role, count(*) FROM public.app_users GROUP BY role ORDER BY role;
--
-- ORPHANED LOGINS: staff accounts whose supervisors row no longer exists (for example left
-- behind by an earlier permanent delete). They can still sign in. Review the list, then remove
-- the ones that should not exist, e.g.  DELETE FROM public.app_users WHERE id = '...';
--   SELECT u.id, u.username, u.full_name, u.role, u.created_at
--   FROM public.app_users u
--   WHERE u.role <> 'parent'
--     AND NOT EXISTS (SELECT 1 FROM public.supervisors s WHERE s.user_id = u.id)
--     AND NOT EXISTS (SELECT 1 FROM public.supervisors s
--                     WHERE lower(trim(s.name)) = lower(trim(u.full_name)));
--
-- NOT part of this migration: your function get_class_average() reads a column students.points
-- that does not exist, so it fails if called. The app does not call it.
