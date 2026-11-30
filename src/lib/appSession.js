import { supabase, setSessionToken } from './supabaseClient.js';

// ---------------------------------------------------------------------------
// Shared session helpers.
// The server issues a random token at sign-in (verify_app_user). It is kept inside the
// `rehan_current_user` localStorage entry and sent on every request (see supabaseClient.js).
// ---------------------------------------------------------------------------
export const SESSION_STORAGE_KEY = 'rehan_current_user';

const ROLE_TITLES = {
  system_admin: 'مدير النظام',
  center_manager: 'مسؤول المركز',
  general_supervisor: 'المشرف العام',
  class_supervisor: 'مشرف عادي',
  parent: 'ولي أمر'
};

export function normalizeSessionRole(role) {
  if (role === 'it_admin') return 'system_admin';
  if (role === 'supervisor') return 'class_supervisor';
  return role || '';
}

// Turns a verify_app_user / validate_app_session result into the user object the app uses.
export function buildSessionUser(result, token, fallbackUsername = '', signedInAt = null) {
  const role = normalizeSessionRole(result?.role);
  return {
    id: result?.id,
    name: result?.name || result?.full_name || '',
    username: result?.username || fallbackUsername,
    role,
    roleTitle: result?.role_title || ROLE_TITLES[role] || 'مشرف عادي',
    assignedClassId: result?.assigned_class_id || null,
    supervisorId: result?.supervisor_id || null,
    studentIds: Array.isArray(result?.student_ids) ? result.student_ids : [],
    token: token || null,
    signedInAt: signedInAt || new Date().toISOString()
  };
}

// Returns the stored user only when it carries a server token (older token-less sessions are ignored).
export function readStoredSession() {
  try {
    const raw = window.localStorage.getItem(SESSION_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && parsed.id && typeof parsed.token === 'string' && parsed.token) return parsed;
  } catch (error) {
    console.error('Failed to read stored session:', error);
  }
  return null;
}

export function saveSession(user) {
  setSessionToken(user?.token || null);
  try {
    window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(user));
    return true;
  } catch (error) {
    console.error('Failed to store session:', error);
    return false;
  }
}

export function clearSession() {
  setSessionToken(null);
  try {
    window.localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch (error) {
    console.error('Failed to clear stored session:', error);
  }
}

// Restores the session when the app opens and re-checks it with the server.
// status: 'none'    -> nobody signed in (or an old session without a token)
//         'valid'   -> server confirmed; `user` carries the fresh role / class / children
//         'invalid' -> server rejected it (expired, account disabled); local copy was cleared
//         'offline' -> could not reach the server; `user` is the stored copy
//         'stale'   -> another tab changed the stored session while validation was in flight
export async function restoreSession() {
  const stored = readStoredSession();
  if (!stored) {
    clearSession();
    return { status: 'none', user: null, message: '' };
  }
  setSessionToken(stored.token);

  let data;
  let error;
  try {
    ({ data, error } = await supabase.rpc('validate_app_session'));
  } catch (caught) {
    error = caught;
  }
  const latestStored = readStoredSession();
  if (!latestStored || latestStored.token !== stored.token) {
    setSessionToken(latestStored?.token || null);
    return { status: 'stale', user: null, message: '' };
  }

  if (error) {
    console.error('Failed to validate stored session:', error);
    return { status: 'offline', user: stored, message: 'تعذر التحقق من الجلسة. تحقق من الاتصال.' };
  }

  const result = Array.isArray(data) ? data[0] : data;
  if (!result?.success) {
    clearSession();
    return { status: 'invalid', user: null, message: result?.message || 'انتهت الجلسة. يرجى تسجيل الدخول من جديد.' };
  }

  const user = buildSessionUser(result, stored.token, stored.username || '', stored.signedInAt || null);
  saveSession(user);
  return { status: 'valid', user, message: '' };
}

// Signs out: the server session is deleted first (best effort, never blocks for long),
// then the local copy is removed.
export async function endSession() {
  let timeoutId;
  try {
    await Promise.race([
      supabase.rpc('logout_app_session'),
      new Promise(resolve => { timeoutId = window.setTimeout(resolve, 4000); })
    ]);
  } catch (error) {
    console.error('Failed to end server session:', error);
  } finally {
    if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    clearSession();
  }
}