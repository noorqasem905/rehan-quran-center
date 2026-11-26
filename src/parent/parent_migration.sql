-- Parent accounts migration. Run once in the Supabase SQL Editor, AFTER schema.sql.

-- 1) Allow the 'parent' role and keep a display name for parents
ALTER TABLE app_users DROP CONSTRAINT IF EXISTS app_users_role_check;
ALTER TABLE app_users
  ADD CONSTRAINT app_users_role_check
  CHECK (role IN ('general_supervisor', 'class_supervisor', 'it_admin', 'parent'));

ALTER TABLE app_users ADD COLUMN IF NOT EXISTS display_name TEXT;

-- 2) Parent <-> student links (one parent can have several children)
CREATE TABLE IF NOT EXISTS parent_students (
  parent_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  PRIMARY KEY (parent_user_id, student_id)
);

ALTER TABLE parent_students ENABLE ROW LEVEL SECURITY;
-- No policies on purpose: the table is only reachable through the functions below.

-- 3) Login now also returns the parent's student ids
DROP FUNCTION IF EXISTS public.verify_app_user(TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.verify_app_user(
  p_username TEXT,
  p_password TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  matched_user RECORD;
BEGIN
  SELECT
    u.id,
    u.username,
    u.role,
    u.supervisor_id,
    u.display_name,
    s.name,
    s.role_title,
    s.assigned_class_id,
    COALESCE(
      (SELECT jsonb_agg(ps.student_id) FROM public.parent_students ps WHERE ps.parent_user_id = u.id),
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
      CASE WHEN matched_user.role = 'parent' THEN 'ولي أمر' ELSE 'المشرف العام' END
    ),
    'assigned_class_id', matched_user.assigned_class_id,
    'student_ids', matched_user.student_ids
  );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_app_user(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_app_user(TEXT, TEXT) TO anon, authenticated;

-- 4) Create a parent account and link children
CREATE OR REPLACE FUNCTION public.register_parent_account(
  p_name TEXT,
  p_username TEXT,
  p_password TEXT,
  p_student_ids UUID[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  new_user public.app_users;
BEGIN
  IF COALESCE(trim(p_name), '') = '' THEN
    RETURN jsonb_build_object('success', false, 'message', 'اسم ولي الأمر مطلوب.');
  END IF;
  IF p_username IS NULL OR p_username !~ '^[A-Za-z0-9._-]+$' THEN
    RETURN jsonb_build_object('success', false, 'message', 'اسم المستخدم غير صالح.');
  END IF;
  IF length(COALESCE(p_password, '')) < 8 THEN
    RETURN jsonb_build_object('success', false, 'message', 'كلمة المرور يجب أن تكون 8 أحرف على الأقل.');
  END IF;
  IF p_student_ids IS NULL OR array_length(p_student_ids, 1) IS NULL THEN
    RETURN jsonb_build_object('success', false, 'message', 'اختر ابناً واحداً على الأقل.');
  END IF;
  IF EXISTS (SELECT 1 FROM public.app_users WHERE lower(username) = lower(p_username)) THEN
    RETURN jsonb_build_object('success', false, 'message', 'اسم المستخدم محجوز.');
  END IF;

  INSERT INTO public.app_users (username, password_hash, role, display_name)
  VALUES (p_username, crypt(p_password, gen_salt('bf')), 'parent', trim(p_name))
  RETURNING * INTO new_user;

  INSERT INTO public.parent_students (parent_user_id, student_id)
  SELECT new_user.id, s.id
  FROM public.students s
  WHERE s.id = ANY(p_student_ids)
    AND s.is_deleted = false;

  RETURN jsonb_build_object(
    'success', true,
    'parent', jsonb_build_object(
      'id', new_user.id,
      'username', new_user.username,
      'name', new_user.display_name,
      'is_active', new_user.is_active,
      'student_ids', COALESCE(
        (SELECT jsonb_agg(ps.student_id) FROM public.parent_students ps WHERE ps.parent_user_id = new_user.id),
        '[]'::jsonb
      )
    )
  );
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'message', 'اسم المستخدم محجوز.');
END;
$$;

-- 5) List parent accounts (for the admin screen)
CREATE OR REPLACE FUNCTION public.list_parents()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', u.id,
      'username', u.username,
      'name', u.display_name,
      'is_active', u.is_active,
      'student_ids', COALESCE(
        (SELECT jsonb_agg(ps.student_id) FROM public.parent_students ps WHERE ps.parent_user_id = u.id),
        '[]'::jsonb
      )
    ) ORDER BY u.created_at
  ), '[]'::jsonb)
  FROM public.app_users u
  WHERE u.role = 'parent';
$$;

-- 6) Activate / deactivate a parent account
CREATE OR REPLACE FUNCTION public.set_parent_active(
  p_user_id UUID,
  p_is_active BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  UPDATE public.app_users
  SET is_active = p_is_active
  WHERE id = p_user_id AND role = 'parent';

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
