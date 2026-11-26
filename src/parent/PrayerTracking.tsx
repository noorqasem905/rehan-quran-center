import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Check, LoaderCircle, Save } from 'lucide-react';
import { supabase } from '../lib/supabaseClient.js';

const PRAYERS = [
  { key: 'fajr', label: 'الفجر' },
  { key: 'dhuhr', label: 'الظهر' },
  { key: 'asr', label: 'العصر' },
  { key: 'maghrib', label: 'المغرب' },
  { key: 'isha', label: 'العشاء' }
] as const;

type PrayerKey = typeof PRAYERS[number]['key'];
type PrayerState = Record<PrayerKey, boolean>;

const emptyPrayerState = (): PrayerState => ({
  fajr: false,
  dhuhr: false,
  asr: false,
  maghrib: false,
  isha: false
});

function todayKey() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export default function PrayerTracking() {
  const [studentId, setStudentId] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState(todayKey);
  const [prayers, setPrayers] = useState<PrayerState>(emptyPrayerState);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const completedCount = useMemo(
    () => Object.values(prayers).filter(Boolean).length,
    [prayers]
  );

  useEffect(() => {
    let isMounted = true;

    const loadPrayerRecord = async () => {
      setIsLoading(true);
      setErrorMessage('');
      setMessage('');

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
          setStudentId(null);
          setPrayers(emptyPrayerState());
          setIsLoading(false);
        }
        return;
      }

      const { data: record, error: recordError } = await supabase
        .from('prayers_tracking')
        .select('fajr, dhuhr, asr, maghrib, isha')
        .eq('student_id', link.student_id)
        .eq('prayer_date', selectedDate)
        .maybeSingle();
      if (recordError) throw recordError;

      if (isMounted) {
        setStudentId(link.student_id);
        setPrayers({
          fajr: Boolean(record?.fajr),
          dhuhr: Boolean(record?.dhuhr),
          asr: Boolean(record?.asr),
          maghrib: Boolean(record?.maghrib),
          isha: Boolean(record?.isha)
        });
        setIsLoading(false);
      }
    };

    loadPrayerRecord().catch(error => {
      console.error('Failed to load prayer tracking:', error);
      if (isMounted) {
        setErrorMessage('تعذر تحميل متابعة الصلاة. يرجى المحاولة مرة أخرى.');
        setIsLoading(false);
      }
    });

    return () => {
      isMounted = false;
    };
  }, [selectedDate]);

  const handleSave = async () => {
    if (!studentId) {
      setErrorMessage('لم يتم العثور على طالب مرتبط بهذا الحساب.');
      return;
    }

    setIsSaving(true);
    setErrorMessage('');
    setMessage('');
    const { error } = await supabase
      .from('prayers_tracking')
      .upsert(
        {
          student_id: studentId,
          prayer_date: selectedDate,
          fajr: prayers.fajr,
          dhuhr: prayers.dhuhr,
          asr: prayers.asr,
          maghrib: prayers.maghrib,
          isha: prayers.isha
        },
        { onConflict: 'student_id, prayer_date' }
      );

    if (error) {
      console.error('Failed to save prayer tracking:', error);
      setErrorMessage('تعذر حفظ متابعة الصلاة. تحقق من إعدادات جدول الصلاة ثم حاول مرة أخرى.');
    } else {
      setMessage('تم حفظ متابعة الصلاة بنجاح.');
    }
    setIsSaving(false);
  };

  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-black text-slate-900">متابعة الصلاة</h2>
          <p className="mt-1 text-sm text-slate-500">سجّل الصلوات اليومية لابنك.</p>
        </div>
        <div className="rounded-2xl bg-emerald-50 px-3 py-2 text-sm font-black text-emerald-800">
          {completedCount} / {PRAYERS.length} مكتملة
        </div>
      </div>

      <label htmlFor="prayer-date" className="mt-5 block text-sm font-bold text-slate-700">التاريخ</label>
      <input
        id="prayer-date"
        type="date"
        value={selectedDate}
        onChange={event => setSelectedDate(event.target.value)}
        className="mt-2 min-h-11 w-full rounded-xl border border-slate-200 px-3 text-left outline-none focus:border-emerald-600 focus:ring-4 focus:ring-emerald-100"
        dir="ltr"
      />

      {isLoading ? (
        <div className="flex items-center gap-2 py-8 text-sm font-bold text-slate-500">
          <LoaderCircle className="h-5 w-5 animate-spin text-emerald-700" />
          جارٍ تحميل سجل الصلاة...
        </div>
      ) : (
        <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {PRAYERS.map(prayer => {
            const checked = prayers[prayer.key];
            return (
              <label key={prayer.key} className={`flex cursor-pointer items-center justify-between rounded-2xl border p-4 transition ${checked ? 'border-emerald-300 bg-emerald-50' : 'border-slate-200 bg-slate-50 hover:border-emerald-200'}`}>
                <span className={`font-black ${checked ? 'text-emerald-900' : 'text-slate-700'}`}>{prayer.label}</span>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={event => setPrayers(previous => ({ ...previous, [prayer.key]: event.target.checked }))}
                  className="peer sr-only"
                />
                <span className={`flex h-7 w-7 items-center justify-center rounded-full border transition ${checked ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-slate-300 bg-white text-transparent'}`}>
                  <Check className="h-4 w-4" />
                </span>
              </label>
            );
          })}
        </div>
      )}

      {errorMessage && (
        <div role="alert" className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}
      {message && <p className="mt-4 text-sm font-bold text-emerald-700">{message}</p>}

      <button type="button" onClick={handleSave} disabled={isLoading || isSaving || !studentId} className="mt-5 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 font-black text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50">
        {isSaving ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <Save className="h-5 w-5" />}
        {isSaving ? 'جارٍ الحفظ...' : 'حفظ متابعة الصلاة'}
      </button>
    </section>
  );
}
