import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, ArrowDown, ArrowUp, LoaderCircle, Users } from 'lucide-react';
import { supabase } from '../lib/supabaseClient.js';

type Student = {
  id: string;
  name: string;
  classId: string;
  points: number;
};

function numberValue(...values: unknown[]) {
  const value = values.find(item => item !== null && item !== undefined && item !== '');
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function mapStudent(row: Record<string, unknown>): Student {
  const passport = row.passport_data && typeof row.passport_data === 'object'
    ? row.passport_data as Record<string, unknown>
    : {};
  return {
    id: String(row.id),
    name: String(row.name || 'طالب'),
    classId: String(row.class_id || ''),
    points: numberValue(row.total_points, row.totalPoints, row.points, passport.totalPoints, passport.total_points)
  };
}

export default function ClassStats() {
  const [student, setStudent] = useState<Student | null>(null);
  const [classAverage, setClassAverage] = useState(0);
  const [classSize, setClassSize] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    let isMounted = true;

    const loadStats = async () => {
      setIsLoading(true);
      setErrorMessage('');
      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (userError) throw userError;
      if (!userData.user) throw new Error('لا توجد جلسة دخول صالحة.');

      const { data: link, error: linkError } = await supabase
        .from('parent_student')
        .select('student_id')
        .eq('parent_id', userData.user.id)
        .limit(1)
        .maybeSingle();
      if (linkError) throw linkError;
      if (!link?.student_id) {
        if (isMounted) {
          setStudent(null);
          setIsLoading(false);
        }
        return;
      }

      const { data: studentRow, error: studentError } = await supabase
        .from('students')
        .select('*')
        .eq('id', link.student_id)
        .eq('is_deleted', false)
        .maybeSingle();
      if (studentError) throw studentError;
      if (!studentRow) {
        if (isMounted) setIsLoading(false);
        return;
      }

      const currentStudent = mapStudent(studentRow);
      const { data: classRows, error: classError } = await supabase
        .from('students')
        .select('*')
        .eq('class_id', currentStudent.classId)
        .eq('status', 'approved')
        .eq('is_deleted', false);
      if (classError) throw classError;

      const points = (classRows || []).map(row => mapStudent(row).points);
      const average = points.length
        ? points.reduce((total, value) => total + value, 0) / points.length
        : 0;

      if (isMounted) {
        setStudent(currentStudent);
        setClassAverage(average);
        setClassSize(points.length);
        setIsLoading(false);
      }
    };

    loadStats().catch(error => {
      console.error('Failed to load class statistics:', error);
      if (isMounted) {
        setErrorMessage('تعذر تحميل إحصاءات الشعبة. يرجى المحاولة مرة أخرى.');
        setIsLoading(false);
      }
    });

    return () => {
      isMounted = false;
    };
  }, []);

  const difference = useMemo(
    () => (student ? student.points - classAverage : 0),
    [student, classAverage]
  );
  const comparisonLabel = difference >= 0 ? 'أعلى من متوسط الشعبة' : 'أقل من متوسط الشعبة';
  const ComparisonIcon = difference >= 0 ? ArrowUp : ArrowDown;

  if (isLoading) {
    return (
      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex items-center gap-2 text-sm font-bold text-slate-500">
          <LoaderCircle className="h-5 w-5 animate-spin text-emerald-700" />
          جارٍ تحميل إحصاءات الشعبة...
        </div>
      </section>
    );
  }

  if (errorMessage) {
    return (
      <section role="alert" className="rounded-3xl border border-rose-200 bg-rose-50 p-5 text-sm font-bold text-rose-800">
        <div className="flex items-center gap-2"><AlertCircle className="h-5 w-5" />{errorMessage}</div>
      </section>
    );
  }

  if (!student) {
    return <section className="rounded-3xl border border-amber-200 bg-amber-50 p-5 text-sm font-bold text-amber-900">لم يتم العثور على طالب مرتبط بهذا الحساب.</section>;
  }

  const progress = classAverage > 0 ? Math.min(100, Math.max(0, (student.points / classAverage) * 50)) : 0;

  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-black text-slate-900">إحصاءات الشعبة</h2>
          <p className="mt-1 text-sm text-slate-500">مقارنة نقاط الطالب بمتوسط زملائه.</p>
        </div>
        <Users className="h-7 w-7 text-emerald-700" />
      </div>
      <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-2xl bg-emerald-50 p-4">
          <p className="text-xs font-bold text-emerald-700">نقاط الطالب</p>
          <p className="mt-1 text-3xl font-black text-emerald-950">{student.points}</p>
        </div>
        <div className="rounded-2xl bg-slate-50 p-4">
          <p className="text-xs font-bold text-slate-600">متوسط الشعبة</p>
          <p className="mt-1 text-3xl font-black text-slate-900">{classAverage.toFixed(1)}</p>
        </div>
      </div>
      <div className="mt-4">
        <div className="mb-2 flex justify-between text-xs font-bold text-slate-500"><span>مؤشر المقارنة</span><span>{classSize} طلاب</span></div>
        <div className="h-3 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${progress}%` }} /></div>
      </div>
      <p className={`mt-4 flex items-center gap-2 text-sm font-black ${difference >= 0 ? 'text-emerald-700' : 'text-amber-700'}`}>
        <ComparisonIcon className="h-5 w-5" />
        {comparisonLabel} ({Math.abs(difference).toFixed(1)} نقطة)
      </p>
    </section>
  );
}
