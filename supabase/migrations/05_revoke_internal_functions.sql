-- Revoke direct API execution of helpers used only by SECURITY DEFINER RPCs.
-- Do not revoke the app_session_* or app_is_* helpers; RLS policies call them.
BEGIN;

REVOKE ALL ON FUNCTION public.app_apply_supervisor_role(TEXT, UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.app_user_profile(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.app_display_name(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.app_effective_role(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.app_password_matches(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.app_assignable_roles(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.app_request_token() FROM PUBLIC, anon, authenticated;

COMMIT;
