import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { LoaderCircle } from 'lucide-react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '../lib/supabaseClient.js';

type ProtectedRouteProps = {
  children: ReactNode;
};

export default function ProtectedRoute({ children }: ProtectedRouteProps) {
  const location = useLocation();
  const [session, setSession] = useState<Session | null>(null);
  const [isChecking, setIsChecking] = useState(true);

  useEffect(() => {
    let isMounted = true;
    supabase.auth.getSession().then(({ data, error }) => {
      if (error) {
        console.error('Failed to restore parent session:', error);
      }
      if (isMounted) {
        setSession(data.session);
        setIsChecking(false);
      }
    });

    const { data: subscription } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (isMounted) setSession(nextSession);
    });

    return () => {
      isMounted = false;
      subscription.subscription.unsubscribe();
    };
  }, []);

  if (isChecking) {
    return (
      <main dir="rtl" className="min-h-screen bg-slate-50 flex items-center justify-center text-emerald-900">
        <LoaderCircle className="h-8 w-8 animate-spin" aria-label="جارٍ التحقق من الجلسة" />
      </main>
    );
  }

  if (!session) {
    return <Navigate to="/parent-login" replace state={{ from: location.pathname }} />;
  }

  return <>{children}</>;
}
