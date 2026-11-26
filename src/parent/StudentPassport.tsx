import { useEffect, useState } from 'react';
import { AlertCircle, Award, BookOpen, LoaderCircle, Star, UserRound } from 'lucide-react';
import { supabase } from '../lib/supabaseClient.js';

type Student = {
  id: string;
  name: string;
  juzMemorized: number;
  points: number;
  className: string;
  passport: Record<string, unknown> | null;
};

function firstNumber(...values: unknown[]) {
  const value = values.find(item => item !== null && item !== undefined && item !== '');
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function mapStudent(row: Record<string, unknown>): Student {
  const passport = row.passport_data && typeof row.passport_data === 'object'
    ? row.passport_data as Record<string, unknown>
    : null;
  const passportPoints = passport?.totalPoints ?? passport?.total_points;

  return {
    id: String(row.id),
    name: String(row.name || row.full_name || 'طالب'),
    juzMemorized: firstNumber(row.juz_memorized, row.juzMemorized, passport?.juzMemorized, passport?.juz_memorized),
    points: firstNumber(row.total_points, row.totalPoints, row.points, passportPoints),
    className: String(row.class_name || row.className || ''),
    passport
  };
}

export default function StudentPassport() {
  const [student, setStudent] = useState<Student | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    let isMounted = true;

    const loadStudent = async () => {
      setIsLoading(true);
      setErrorMessage('');

      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (userError) throw userError;
      if (!userData.user) {
        if (isMounted) {
          setStudent(null);
          setIsLoading(false);
        }
        return;
      }

      const { data: links, error: linksError } = await supabase
        .from('parent_student')
        .select('student_id')
        .eq('parent_id', userData.user.id);
      if (linksError) throw linksError;

      const studentIds = (links || [])
        .map(link => link.student_id)
        .filter(Boolean);
      if (studentIds.length === 0) {
        if (isMounted) {
          setStudent(null);
          setIsLoading(false);
        }
        return;
      }

      const { data: studentRow, error: studentError } = await supabase
        .from('students')
        .select('*')
        .in('id', studentIds)
        .eq('is_deleted', false)
        .eq('status', 'approved')
        .limit(1)
        .maybeSingle();
      if (studentError) throw studentError;

      if (isMounted) {
        setStudent(studentRow ? mapStudent(studentRow) : null);
        setIsLoading(false);
      }
    };

    loadStudent().catch(error => {
      console.error('Failed to load parent student passport:', error);
      if (isMounted) {
        setErrorMessage('تعذر تحميل بيانات جواز السفر. يرجى المحاولة مرة أخرى.');
        setIsLoading(false);
      }
    });

    return () => {
      isMounted = false;
    };
  }, []);

  if (isLoading) {
    return (
      <section aria-busy="true" className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex items-center gap-3">
          <LoaderCircle className="h-6 w-6 animate-spin text-emerald-700" />
          <span className="text-sm font-bold text-slate-600">جارٍ تحميل جواز السفر...</span>
        </div>
        <div className="mt-5 h-5 w-2/3 animate-pulse rounded-lg bg-slate-100" />
        <div className="mt-3 h-12 w-full animate-pulse rounded-2xl bg-slate-100" />
      </section>
    );
  }

  if (errorMessage) {
    return (
      <section role="alert" className="rounded-3xl border border-rose-200 bg-rose-50 p-6 text-rose-800">
        <div className="flex items-center gap-2">
          <AlertCircle className="h-5 w-5" />
          <p className="text-sm font-bold">{errorMessage}</p>
        </div>
      </section>
    );
  }

  if (!student) {
    return (
      <section className="rounded-3xl border border-amber-200 bg-amber-50 p-6 text-amber-900">
        <div className="flex items-start gap-3">
          <UserRound className="mt-0.5 h-6 w-6 shrink-0" />
          <p className="text-sm font-bold leading-7">لم يتم العثور على بيانات طالب مرتبطة بهذا الحساب. يرجى مراجعة الإدارة.</p>
        </div>
      </section>
    );
  }

  return (
    <section className="overflow-hidden rounded-3xl border border-emerald-200 bg-white shadow-lg">
      <div className="bg-gradient-to-l from-emerald-950 via-emerald-900 to-teal-900 p-6 text-white">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-400 text-emerald-950">
              <BookOpen className="h-8 w-8" />
            </div>
            <div>
              <p className="text-xs font-bold text-emerald-200">جواز سفر الطالب</p>
              <h2 className="mt-1 text-2xl font-black">{student.name}</h2>
              {student.className && <p className="mt-1 text-sm text-emerald-100">الشعبة: {student.className}</p>}
            </div>
          </div>
          <Award className="h-9 w-9 text-amber-300" />
        </div>
      </div>
      <div className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-3">
        <div className="rounded-2xl bg-emerald-50 p-4">
          <p className="text-xs font-bold text-emerald-700">المجموع الحالي</p>
          <p className="mt-1 text-2xl font-black text-emerald-950">{student.points} <span className="text-sm">نقطة</span></p>
        </div>
        <div className="rounded-2xl bg-amber-50 p-4">
          <p className="text-xs font-bold text-amber-700">الأجزاء المحفوظة</p>
          <p className="mt-1 text-2xl font-black text-amber-950">{student.juzMemorized} <span className="text-sm">جزء</span></p>
        </div>
        <div className="rounded-2xl bg-slate-50 p-4">
          <p className="text-xs font-bold text-slate-600">الحالة</p>
          <p className="mt-1 flex items-center gap-1 text-lg font-black text-slate-900"><Star className="h-5 w-5 text-amber-500" /> طالب معتمد</p>
        </div>
      </div>
    </section>
  );
}
