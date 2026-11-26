import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { LogOut, ShieldCheck } from 'lucide-react';
import { supabase } from '../lib/supabaseClient.js';
import StudentPassport from './StudentPassport.tsx';
import ClassStats from './ClassStats.tsx';
import PrayerTracking from './PrayerTracking.tsx';

export default function ParentDashboard() {
  const navigate = useNavigate();
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  const handleLogout = async () => {
    setIsLoggingOut(true);
    const { error } = await supabase.auth.signOut();
    if (error) {
      console.error('Failed to sign out parent:', error);
      setIsLoggingOut(false);
      return;
    }
    navigate('/parent-login', { replace: true });
  };

  return (
    <main dir="rtl" className="min-h-screen bg-slate-50 text-slate-800">
      <header className="bg-emerald-950 text-white shadow-lg">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-4">
          <div>
            <p className="text-xs font-bold text-emerald-300">مركز ريحان القرآني</p>
            <h1 className="text-xl font-black text-amber-300">بوابة ولي الأمر</h1>
          </div>
          <button type="button" onClick={handleLogout} disabled={isLoggingOut} className="flex min-h-11 items-center gap-2 rounded-xl bg-emerald-900 px-4 text-sm font-bold text-emerald-100 hover:bg-emerald-800 disabled:opacity-60">
            <LogOut className="h-4 w-4" />
            {isLoggingOut ? 'جارٍ الخروج...' : 'تسجيل الخروج'}
          </button>
        </div>
      </header>

      <div className="mx-auto max-w-6xl space-y-6 px-4 py-8">
        <section className="rounded-3xl bg-gradient-to-l from-emerald-900 to-teal-800 p-6 text-white shadow-lg">
          <div className="flex items-center gap-3">
            <ShieldCheck className="h-8 w-8 text-amber-300" />
            <div>
              <h2 className="text-2xl font-black">مرحباً بك في بوابة المتابعة</h2>
              <p className="mt-1 text-sm text-emerald-100">تابع رحلة ابنك التعليمية والإيمانية من مكان واحد.</p>
            </div>
          </div>
        </section>

        <StudentPassport />

        <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <ClassStats />
          <PrayerTracking />
        </section>
      </div>
    </main>
  );
}
