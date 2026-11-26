-- Repair the custom app_users login for the five test accounts.
-- Run after schema.sql, parent_migration.sql, and roles_and_settings_migration.sql.
-- This does not provision Supabase Auth users for the email-based parent portal.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
SET search_path = public, extensions;

BEGIN;

DO $check_schema$
BEGIN
  IF to_regclass('public.app_users') IS NULL
     OR to_regclass('public.supervisors') IS NULL
     OR to_regclass('public.parent_students') IS NULL THEN
    RAISE EXCEPTION
      'Required tables are missing. Apply schema.sql, parent_migration.sql, and roles_and_settings_migration.sql first.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'app_users' AND column_name = 'display_name'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'app_users' AND column_name = 'settings'
  ) THEN
    RAISE EXCEPTION
      'The latest app_users columns are missing. Apply roles_and_settings_migration.sql first.';
  END IF;
END;
$check_schema$;

CREATE OR REPLACE FUNCTION public.verify_app_user(
  p_username TEXT,
  p_password TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  matched_user RECORD;
BEGIN
  SELECT
    u.id,
    u.username,
    u.role,
    u.supervisor_id,
    u.display_name,
    u.settings,
    s.name,
    s.role_title,
    s.assigned_class_id,
    COALESCE(
      (
        SELECT jsonb_agg(ps.student_id)
        FROM public.parent_students ps
        WHERE ps.parent_user_id = u.id
      ),
      '[]'::jsonb
    ) AS student_ids
  INTO matched_user
  FROM public.app_users u
  LEFT JOIN public.supervisors s ON s.id = u.supervisor_id
  WHERE lower(u.username) = lower(p_username)
    AND u.is_active = true
    AND u.password_hash = crypt(p_password, u.password_hash)
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false);
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'id', matched_user.id,
    'username', matched_user.username,
    'role', matched_user.role,
    'supervisor_id', matched_user.supervisor_id,
    'name', COALESCE(matched_user.name, matched_user.display_name, ''),
    'role_title', COALESCE(
      matched_user.role_title,
      CASE matched_user.role
        WHEN 'parent' THEN 'ولي أمر'
        WHEN 'system_admin' THEN 'مدير النظام'
        WHEN 'center_manager' THEN 'مسؤول المركز'
        ELSE 'المشرف العام'
      END
    ),
    'assigned_class_id', matched_user.assigned_class_id,
    'student_ids', matched_user.student_ids,
    'settings', COALESCE(matched_user.settings, '{}'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.verify_app_user(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_app_user(TEXT, TEXT) TO anon, authenticated;

DO $repair_accounts$
DECLARE
  updated_count INTEGER;
  linked_student_count INTEGER;
BEGIN
  UPDATE public.app_users AS u
  SET password_hash = crypt('RehanTest2026!', gen_salt('bf')),
      role = expected.role,
      is_active = true
  FROM (
    VALUES
      ('test.sysadmin', 'system_admin'),
      ('test.center', 'center_manager'),
      ('test.general', 'general_supervisor'),
      ('test.supervisor', 'class_supervisor'),
      ('test.parent', 'parent')
  ) AS expected(username, role)
  WHERE u.username = expected.username;

  GET DIAGNOSTICS updated_count = ROW_COUNT;
  IF updated_count <> 5 THEN
    RAISE EXCEPTION
      'Expected to update 5 test accounts, but updated %. Run seed_test_accounts.sql first and confirm the role constraint allows all five roles.',
      updated_count;
  END IF;

  SELECT count(*) INTO linked_student_count
  FROM public.parent_students ps
  JOIN public.app_users u ON u.id = ps.parent_user_id
  WHERE u.username = 'test.parent';

  IF linked_student_count = 0 THEN
    RAISE EXCEPTION
      'test.parent has no linked student in public.parent_students. Re-run seed_test_accounts.sql.';
  END IF;
END;
$check_accounts$;

COMMIT;

-- Direct login check; success should be true and role should be parent.
SELECT * FROM verify_app_user('test.parent', 'RehanTest2026!');
