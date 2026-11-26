import { useState } from 'react';
import type { FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertCircle, BookOpen, LoaderCircle, LogIn } from 'lucide-react';
import { supabase } from '../lib/supabaseClient.js';

export default function ParentLogin() {
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMessage('');
    setIsSubmitting(true);

    const { error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password
    });

    setIsSubmitting(false);
    if (error) {
      setErrorMessage('تعذر تسجيل الدخول. تحقق من البريد الإلكتروني وكلمة المرور.');
      return;
    }

    navigate('/parent-dashboard', { replace: true });
  };

  return (
    <main dir="rtl" className="min-h-screen bg-gradient-to-br from-emerald-950 via-emerald-900 to-teal-950 px-4 py-8 flex items-center justify-center">
      <form onSubmit={handleSubmit} className="w-full max-w-md rounded-3xl bg-white p-6 sm:p-8 shadow-2xl space-y-5">
        <div className="text-center">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-emerald-900 text-amber-300 shadow-lg">
            <BookOpen className="h-8 w-8" />
          </div>
          <h1 className="mt-4 text-2xl font-black text-emerald-950">بوابة ولي الأمر</h1>
          <p className="mt-2 text-sm text-slate-500">تابع تقدم أبنائك في مركز ريحان القرآني</p>
        </div>

        <div>
          <label htmlFor="parent-email" className="mb-2 block text-sm font-bold text-slate-700">البريد الإلكتروني</label>
          <input
            id="parent-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="min-h-12 w-full rounded-2xl border border-slate-200 px-4 text-left outline-none focus:border-emerald-600 focus:ring-4 focus:ring-emerald-100"
            dir="ltr"
          />
        </div>

        <div>
          <label htmlFor="parent-password" className="mb-2 block text-sm font-bold text-slate-700">كلمة المرور</label>
          <input
            id="parent-password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="min-h-12 w-full rounded-2xl border border-slate-200 px-4 text-left outline-none focus:border-emerald-600 focus:ring-4 focus:ring-emerald-100"
            dir="ltr"
          />
        </div>

        {errorMessage && (
          <div role="alert" className="flex items-start gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        <button type="submit" disabled={isSubmitting} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-emerald-800 px-4 font-black text-white transition hover:bg-emerald-900 disabled:cursor-not-allowed disabled:opacity-60">
          {isSubmitting ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <LogIn className="h-5 w-5" />}
          <span>{isSubmitting ? 'جارٍ تسجيل الدخول...' : 'تسجيل الدخول'}</span>
        </button>
      </form>
    </main>
  );
}
