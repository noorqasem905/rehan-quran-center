-- Test accounts for public.verify_app_user(p_username, p_password).
-- Run after schema.sql, parent_migration.sql, and roles_and_settings_migration.sql.
-- This targets the app_users/parent_students custom-login schema; it does not
-- create Supabase Auth users for the separate email-based parent portal.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
SET search_path = public, extensions;

BEGIN;

DO $seed$
DECLARE
  v_section_id UUID := md5('rehan-test-account-section')::uuid;
  v_student_id UUID := md5('rehan-test-account-student')::uuid;
  v_system_admin_supervisor_id UUID := md5('rehan-test-account-supervisor:system_admin')::uuid;
  v_center_manager_supervisor_id UUID := md5('rehan-test-account-supervisor:center_manager')::uuid;
  v_general_supervisor_id UUID := md5('rehan-test-account-supervisor:general_supervisor')::uuid;
  v_class_supervisor_id UUID := md5('rehan-test-account-supervisor:class_supervisor')::uuid;
BEGIN
  IF to_regclass('public.app_users') IS NULL
     OR to_regclass('public.supervisors') IS NULL
     OR to_regclass('public.classes') IS NULL
     OR to_regclass('public.students') IS NULL
     OR to_regclass('public.parent_students') IS NULL THEN
    RAISE EXCEPTION
      'Required tables are missing. Apply schema.sql, parent_migration.sql, and roles_and_settings_migration.sql first.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'app_users' AND column_name = 'display_name'
  ) THEN
    RAISE EXCEPTION
      'public.app_users.display_name is missing. Apply parent_migration.sql and roles_and_settings_migration.sql first.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.app_users
    WHERE lower(username) IN (
      'test.sysadmin',
      'test.center',
      'test.general',
      'test.supervisor',
      'test.parent'
    )
      AND id IS DISTINCT FROM CASE lower(username)
        WHEN 'test.sysadmin' THEN md5('rehan-test-account-user:system_admin')::uuid
        WHEN 'test.center' THEN md5('rehan-test-account-user:center_manager')::uuid
        WHEN 'test.general' THEN md5('rehan-test-account-user:general_supervisor')::uuid
        WHEN 'test.supervisor' THEN md5('rehan-test-account-user:class_supervisor')::uuid
        WHEN 'test.parent' THEN md5('rehan-test-account-user:parent')::uuid
      END
  ) THEN
    RAISE EXCEPTION
      'A reserved test username already belongs to a different account. Rename or remove that account before running this seed.';
  END IF;

  INSERT INTO public.classes (id, name, room, capacity, level, is_deleted)
  VALUES (v_section_id, 'قسم اختبار الحسابات', 'TEST', 15, 'تجريبي', false)
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    room = EXCLUDED.room,
    capacity = EXCLUDED.capacity,
    level = EXCLUDED.level,
    is_deleted = false,
    deleted_at = NULL;

  INSERT INTO public.students (
    id, name, class_id, status, juz_memorized, guardian_phone,
    tuition_paid, tuition_amount, passport_data, is_deleted, deleted_at
  )
  VALUES (
    v_student_id,
    'طالب تجريبي لاختبار ولي الأمر',
    v_section_id,
    'approved',
    1,
    '0500000000',
    false,
    0,
    '{"totalPoints": 10, "juzMemorized": 1, "test_account": true}'::jsonb,
    false,
    NULL
  )
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    class_id = EXCLUDED.class_id,
    status = EXCLUDED.status,
    juz_memorized = EXCLUDED.juz_memorized,
    guardian_phone = EXCLUDED.guardian_phone,
    tuition_paid = EXCLUDED.tuition_paid,
    tuition_amount = EXCLUDED.tuition_amount,
    passport_data = EXCLUDED.passport_data,
    is_deleted = false,
    deleted_at = NULL;

  INSERT INTO public.supervisors (
    id, name, role, role_title, assigned_class_id, is_deleted, deleted_at
  )
  VALUES
    (v_system_admin_supervisor_id, 'مدير النظام التجريبي', 'system_admin', 'مدير النظام', NULL, false, NULL),
    (v_center_manager_supervisor_id, 'مسؤول المركز التجريبي', 'center_manager', 'مسؤول المركز', NULL, false, NULL),
    (v_general_supervisor_id, 'المشرف العام التجريبي', 'general_supervisor', 'المشرف العام', NULL, false, NULL),
    (v_class_supervisor_id, 'المشرف التجريبي', 'class_supervisor', 'مشرف عادي', v_section_id, false, NULL)
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    role = EXCLUDED.role,
    role_title = EXCLUDED.role_title,
    assigned_class_id = EXCLUDED.assigned_class_id,
    is_deleted = false,
    deleted_at = NULL;

  INSERT INTO public.app_users (id, username, password_hash, role, supervisor_id, display_name, is_active)
  VALUES
    (
      md5('rehan-test-account-user:system_admin')::uuid,
      'test.sysadmin',
      crypt('RehanTest2026!', gen_salt('bf')),
      'system_admin',
      v_system_admin_supervisor_id,
      'مدير النظام التجريبي',
      true
    ),
    (
      md5('rehan-test-account-user:center_manager')::uuid,
      'test.center',
      crypt('RehanTest2026!', gen_salt('bf')),
      'center_manager',
      v_center_manager_supervisor_id,
      'مسؤول المركز التجريبي',
      true
    ),
    (
      md5('rehan-test-account-user:general_supervisor')::uuid,
      'test.general',
      crypt('RehanTest2026!', gen_salt('bf')),
      'general_supervisor',
      v_general_supervisor_id,
      'المشرف العام التجريبي',
      true
    ),
    (
      md5('rehan-test-account-user:class_supervisor')::uuid,
      'test.supervisor',
      crypt('RehanTest2026!', gen_salt('bf')),
      'class_supervisor',
      v_class_supervisor_id,
      'المشرف التجريبي',
      true
    ),
    (
      md5('rehan-test-account-user:parent')::uuid,
      'test.parent',
      crypt('RehanTest2026!', gen_salt('bf')),
      'parent',
      NULL,
      'ولي الأمر التجريبي',
      true
    )
  ON CONFLICT (username) DO UPDATE SET
    password_hash = EXCLUDED.password_hash,
    role = EXCLUDED.role,
    supervisor_id = EXCLUDED.supervisor_id,
    display_name = EXCLUDED.display_name,
    is_active = true;

  INSERT INTO public.parent_students (parent_user_id, student_id)
  SELECT u.id, v_student_id
  FROM public.app_users u
  WHERE u.username = 'test.parent'
  ON CONFLICT (parent_user_id, student_id) DO NOTHING;
END;
$seed$;

COMMIT;

-- Result grid: confirms the seeded login identifiers and actual linked test data.
SELECT
  u.role,
  u.username,
  u.display_name AS full_name,
  CASE u.role
    WHEN 'class_supervisor' THEN 'الشعبة: ' || c.name
    WHEN 'parent' THEN 'الطالب: ' || s.name
    ELSE 'لا يوجد ارتباط بعنصر محدد'
  END AS linked_info
FROM public.app_users u
LEFT JOIN public.supervisors sup ON sup.id = u.supervisor_id
LEFT JOIN public.classes c ON c.id = sup.assigned_class_id
LEFT JOIN public.parent_students ps ON ps.parent_user_id = u.id
LEFT JOIN public.students s ON s.id = ps.student_id
WHERE u.username IN (
  'test.sysadmin',
  'test.center',
  'test.general',
  'test.supervisor',
  'test.parent'
)
ORDER BY CASE u.role
  WHEN 'system_admin' THEN 1
  WHEN 'center_manager' THEN 2
  WHEN 'general_supervisor' THEN 3
  WHEN 'class_supervisor' THEN 4
  WHEN 'parent' THEN 5
  ELSE 6
END;

-- Optional cleanup: removes only these test accounts and their test records.
-- If you have created related prayer/alert rows for the test student, remove
-- those rows first if their foreign keys prevent deleting the sample student.
--
-- BEGIN;
-- DELETE FROM public.parent_students
-- WHERE parent_user_id = md5('rehan-test-account-user:parent')::uuid
--    OR student_id = md5('rehan-test-account-student')::uuid;
-- DELETE FROM public.app_users
-- WHERE username IN ('test.sysadmin', 'test.center', 'test.general', 'test.supervisor', 'test.parent');
-- DELETE FROM public.supervisors
-- WHERE id IN (
--   md5('rehan-test-account-supervisor:system_admin')::uuid,
--   md5('rehan-test-account-supervisor:center_manager')::uuid,
--   md5('rehan-test-account-supervisor:general_supervisor')::uuid,
--   md5('rehan-test-account-supervisor:class_supervisor')::uuid
-- );
-- DELETE FROM public.students
-- WHERE id = md5('rehan-test-account-student')::uuid;
-- DELETE FROM public.classes
-- WHERE id = md5('rehan-test-account-section')::uuid;
-- COMMIT;
