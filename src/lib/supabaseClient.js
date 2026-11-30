import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

if (!supabaseUrl || !supabaseKey) {
  throw new Error(
    'Missing Supabase configuration. Define VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in .env.'
  );
}

// ---------------------------------------------------------------------------
// Session token
// The app signs users in through its own table (verify_app_user), not Supabase Auth.
// The server-issued session token is sent on EVERY request in the `x-rehan-session`
// header; the database reads it (app_session_user()) to decide who the caller is.
// The token lives in this module variable and, across page reloads, inside the
// `rehan_current_user` entry of localStorage (written by lib/appSession.js).
// ---------------------------------------------------------------------------
const SESSION_HEADER = 'x-rehan-session';
const STORAGE_KEY = 'rehan_current_user';

function readStoredToken() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed.token === 'string' && parsed.token ? parsed.token : null;
  } catch {
    return null;
  }
}

let sessionToken = readStoredToken();

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY || event.key === null) {
      sessionToken = readStoredToken();
    }
  });
}

export function setSessionToken(token) {
  sessionToken = typeof token === 'string' && token ? token : null;
}

export function getSessionToken() {
  return sessionToken;
}

function fetchWithSession(input, init) {
  if (!sessionToken) return fetch(input, init);
  const baseHeaders = (init && init.headers) || (typeof Request !== 'undefined' && input instanceof Request ? input.headers : undefined);
  const headers = new Headers(baseHeaders);
  headers.set(SESSION_HEADER, sessionToken);
  return fetch(input, { ...(init || {}), headers });
}

export const supabase = createClient(supabaseUrl, supabaseKey, {
  // Supabase Auth is not used by this app: no GoTrue session storage or refresh timers.
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  global: { fetch: fetchWithSession }
});