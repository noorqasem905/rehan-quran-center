// The application is a legacy single-file UI; runtime validation remains covered by the Vite build.
// @ts-nocheck
import { useState, useMemo, useEffect, useRef, createContext, useContext } from 'react';
import {
  BookOpen,
  Award,
  Users,
  Calendar,
  CheckCircle2,
  Clock,
  Shield,
  Plus,
  Trash2,
  AlertCircle,
  Layers,
  ChevronRight,
  ChevronLeft,
  X,
  UserPlus,
  Edit2,
  FileText,
  RotateCcw,
  Sparkles,
  Trophy,
  BarChart3,
  DollarSign,
  Bookmark,
  LogOut,
  LogIn,
  Menu,
  Stamp,
  CheckCheck,
  BookmarkCheck,
  Compass,
  HeartHandshake,
  Sun,
  PenTool,
  Eye,
  EyeOff,
  XCircle,
  Bell,
  Settings
} from 'lucide-react';
import { supabase } from './lib/supabaseClient';
import { buildSessionUser, saveSession, restoreSession, endSession, SESSION_STORAGE_KEY } from './lib/appSession.js';

const ROLES = {
  SYSTEM_ADMIN: 'system_admin',
  CENTER_MANAGER: 'center_manager',
  GENERAL_SUPERVISOR: 'general_supervisor',
  CLASS_SUPERVISOR: 'class_supervisor',
  PARENT: 'parent',
  IT_ADMIN: 'it_admin' // legacy name of system_admin; normalized on login
};

const ALL_WEEK_DAYS = ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'];
const DEFAULT_CENTER_DAYS = ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء'];
const DAYS_OF_WEEK = DEFAULT_CENTER_DAYS;
const DEFAULT_WELCOME_DUA = 'اللهم افتح لنا أبواب العلم والبركة، ووفقنا لخدمة كتابك وتعليم أبنائنا ما ينفعهم.';

// ---------- Dates, term anchor, weekly sheet mapping ----------
const TermContext = createContext({ termStartDate: null, onChangeTermStart: null });
const useTerm = () => useContext(TermContext);
const MS_DAY = 86400000;
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
function toISODate(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
function parseISODate(value) { const [y, m, d] = String(value).split('-').map(Number); return new Date(y, m - 1, d); }
function addDays(date, count) { const r = new Date(date); r.setDate(r.getDate() + count); return r; }
function weekSaturday(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  return addDays(d, -((d.getDay() + 1) % 7)); // weeks start on Saturday
}
// Week 0 = the week of term_start_date. Without a date it falls back to the current week.
function getTermAnchor(termStartDate) { return weekSaturday(ISO_RE.test(termStartDate || '') ? parseISODate(termStartDate) : new Date()); }
function weekIndexOf(date, anchor) { return Math.round((weekSaturday(date) - anchor) / (7 * MS_DAY)); }
function sheetDate(anchor, weekIndex, day) { return toISODate(addDays(anchor, weekIndex * 7 + Math.max(0, ALL_WEEK_DAYS.indexOf(day)))); }
function currentWeekDate(day) { return toISODate(addDays(weekSaturday(new Date()), Math.max(0, ALL_WEEK_DAYS.indexOf(day)))); }
// A section = 2 rubric weeks. Section s owns weeks 2s and 2s+1. Its prayer page shows the current week when it falls inside the section.
function prayerPageWeek(sectionIndex, todayWeek) { return Math.min(sectionIndex * 2 + 1, Math.max(sectionIndex * 2, todayWeek)); }
// Attendance status for a day of THIS week (undefined for days that have not started).
function attendanceFor(student, day) {
  const date = currentWeekDate(day);
  return date > toISODate() ? undefined : student?.attendanceRecords?.[date];
}
function prayerScoreFromRow(row) { return PRAYERS_LIST.filter(p => [1, 2].includes(Number(row?.[p.key]))).length * 2; } // 0..10
function locateRubricPage(passport, anchor, dateISO) {
  const date = parseISODate(dateISO);
  const week = weekIndexOf(date, anchor);
  if (week < 0) return null;
  const section = passport?.sections?.[Math.floor(week / 2)];
  const page = section ? (section.pages || []).filter(p => p.type === 'supervisor_rubric')[week % 2] : null;
  return page ? { page, day: ALL_WEEK_DAYS[(date.getDay() + 1) % 7], week } : null;
}
function getOrCreateRubricRecord(page, day) {
  if (!page.records) page.records = [];
  let record = page.records.find(item => item.day === day);
  if (!record) { record = createDefaultRubricRecord(day); page.records.push(record); }
  return record;
}
async function fetchAnnouncementsFor(session) {
  if (session?.role === ROLES.PARENT) { // parents never read the table directly: staff-only memos stay hidden
    const { data, error } = await supabase.rpc('list_parent_announcements', { p_user_id: session.id });
    if (error) throw error;
    return Array.isArray(data) ? data : [];
  }
  const { data, error } = await supabase.from('announcements').select('*').eq('is_deleted', false).order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

async function fetchStudentsFor(session) {
  if (session?.role === ROLES.PARENT) { // parents never read the students table directly: classmates arrive anonymised
    const { data, error } = await supabase.rpc('list_parent_class_students');
    if (error) throw error;
    return Array.isArray(data) ? data : [];
  }
  const { data, error } = await supabase.from('students').select('*').eq('is_deleted', false);
  if (error) throw error;
  return data || [];
}

function formatLiveDates(date = new Date()) {
  return {
    hijri: new Intl.DateTimeFormat('ar-SA-u-ca-islamic', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    }).format(date),
    gregorian: new Intl.DateTimeFormat('ar-JO', {
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    }).format(date)
  };
}

function formatSectionPeriod(startDate, endDate) {
  if (!startDate) return 'الفترة غير محددة';
  const start = new Date(`${startDate}T00:00:00`);
  const end = endDate ? new Date(`${endDate}T00:00:00`) : start;
  return `الفترة: ${start.getDate()} - ${end.getDate()} / ${start.getMonth() + 1}`;
}

function normalizeCenterDays(days) {
  if (!Array.isArray(days)) return null;
  const normalizedDays = ALL_WEEK_DAYS.filter(day => days.includes(day));
  return normalizedDays.length > 0 ? normalizedDays : null;
}

const PRAYERS_LIST = [
  { key: 'fajr', label: 'الفجر' },
  { key: 'dhuhr', label: 'الظهر' },
  { key: 'asr', label: 'العصر' },
  { key: 'maghrib', label: 'المغرب' },
  { key: 'isha', label: 'العشاء' }
];
const PRAYER_TIME_FIELDS = [
  { key: 'fajr', label: 'الفجر' },
  { key: 'sunrise', label: 'الشروق' },
  { key: 'dhuhr', label: 'الظهر' },
  { key: 'asr', label: 'العصر' },
  { key: 'maghrib', label: 'المغرب' },
  { key: 'isha', label: 'العشاء' }
];

function getLocalDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function mapScheduleRow(row) {
  return {
    id: row.id,
    classId: row.class_id || row.classId,
    date: row.schedule_date || row.date,
    dayOfWeek: row.day_of_week ?? row.weekday ?? row.dayOfWeek ?? row.day ?? null,
    startTime: row.start_time || row.startTime || '',
    endTime: row.end_time || row.endTime || '',
    tasks: Array.isArray(row.tasks) ? row.tasks : []
  };
}

function mapPrayerTimeRow(row) {
  return {
    id: row.id,
    date: row.prayer_date || row.date,
    ...PRAYER_TIME_FIELDS.reduce((times, prayer) => {
      times[prayer.key] = row[prayer.key] || '';
      return times;
    }, {})
  };
}

function parsePrayerScheduleText(input) {
  const entries = [];
  const datePattern = /(\d{1,2})\/(\d{1,2})\/(\d{4})/g;
  let dateMatch;
  while ((dateMatch = datePattern.exec(String(input || ''))) !== null) {
    const [, day, month, year] = dateMatch;
    const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const remainder = String(input).slice(datePattern.lastIndex);
    const nextDateIndex = remainder.search(/\d{1,2}\/\d{1,2}\/\d{4}/);
    const segment = nextDateIndex >= 0 ? remainder.slice(0, nextDateIndex) : remainder;
    const compactDigits = segment.replace(/\D/g, '');
    const compactTimes = [];
    for (let index = 0; index + 6 <= compactDigits.length && compactTimes.length < PRAYER_TIME_FIELDS.length; index += 6) {
      const hours = compactDigits.slice(index, index + 2);
      const minutes = compactDigits.slice(index + 2, index + 4);
      if (Number(hours) > 23 || Number(minutes) > 59) break;
      compactTimes.push(`${hours}:${minutes}`);
    }
    const times = compactTimes.length === PRAYER_TIME_FIELDS.length
      ? compactTimes
      : [...segment.matchAll(/(?:^|[^\d])(\d{1,2}):?(\d{2})(?::?(\d{2}))?/g)]
        .map(match => `${String(match[1]).padStart(2, '0')}:${match[2]}`)
        .slice(0, PRAYER_TIME_FIELDS.length);
    if (times.length === PRAYER_TIME_FIELDS.length) {
      entries.push({
        prayer_date: date,
        ...PRAYER_TIME_FIELDS.reduce((values, prayer, index) => {
          values[prayer.key] = times[index];
          return values;
        }, {})
      });
    }
    if (nextDateIndex >= 0) datePattern.lastIndex += nextDateIndex;
  }
  return entries;
}

function PrayerTimesCards({ prayerTimes = [] }) {
  const today = getLocalDateKey();
  const tomorrowDate = new Date();
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  const dates = [today, getLocalDateKey(tomorrowDate)];
  const visibleTimes = dates.map(date => prayerTimes.find(item => item.date === date)).filter(Boolean);
  return (
    <section className="bg-white rounded-3xl border border-slate-200 p-4 md:p-6 shadow-xs">
      <div className="flex items-center gap-2 mb-4">
        <Sun className="w-5 h-5 text-amber-500" />
        <h2 className="font-black text-slate-900">مواقيت الصلاة</h2>
        <span className="text-xs text-slate-500">اليوم والغد</span>
      </div>
      {visibleTimes.length === 0 ? (
        <p className="text-sm text-slate-500">لم تُحفظ مواقيت اليوم أو الغد بعد.</p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {visibleTimes.map(item => (
            <div key={item.date} className="rounded-2xl bg-emerald-50 border border-emerald-100 p-3">
              <p className="text-xs font-black text-emerald-900 mb-2">{item.date}</p>
              <div className="grid grid-cols-2 gap-2">
                {PRAYER_TIME_FIELDS.map(prayer => (
                  <div key={prayer.key} className="flex items-center justify-between text-xs">
                    <span className="text-slate-600">{prayer.label}</span>
                    <b className="text-emerald-800" dir="ltr">{item[prayer.key] || '--:--'}</b>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function AzkariView({ schedules, prayerTimes, classes, currentUser, isGeneralSupervisor, onSaveSchedule }) {
  const today = getLocalDateKey();
  const ownClassId = isGeneralSupervisor ? null : currentUser?.assignedClassId;
  const visibleClasses = isGeneralSupervisor ? classes : classes.filter(item => String(item.id) === String(ownClassId));
  const [selectedClassId, setSelectedClassId] = useState(ownClassId || visibleClasses[0]?.id || '');
  const [selectedDate, setSelectedDate] = useState(today);
  const [form, setForm] = useState({ startTime: '16:00', endTime: '19:00', tasks: [] });
  const [task, setTask] = useState({ title: '', startTime: '', endTime: '', silent: false });
  const [currentTime, setCurrentTime] = useState(() => new Date());
  const currentSchedule = schedules.find(item => String(item.classId) === String(selectedClassId) && item.date === selectedDate);

  useEffect(() => {
    const timer = window.setInterval(() => setCurrentTime(new Date()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const source = currentSchedule || { startTime: '16:00', endTime: '19:00', tasks: [] };
    setForm({ startTime: source.startTime, endTime: source.endTime, tasks: source.tasks || [] });
  }, [selectedClassId, selectedDate, currentSchedule?.id]);

  const addTask = () => {
    if (!task.title || !task.startTime || !task.endTime) return;
    setForm(previous => ({ ...previous, tasks: [...previous.tasks, task] }));
    setTask({ title: '', startTime: '', endTime: '', silent: false });
  };
  const displaySchedule = currentSchedule || { ...form, tasks: form.tasks };
  const nowMinutes = currentTime.getHours() * 60 + currentTime.getMinutes();
  const activeTask = displaySchedule.tasks.find(item => {
    const [startHour, startMinute] = item.startTime.split(':').map(Number);
    const [endHour, endMinute] = item.endTime.split(':').map(Number);
    return nowMinutes >= startHour * 60 + startMinute && nowMinutes < endHour * 60 + endMinute;
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="text-2xl font-black text-slate-900">جدول الشعب</h1><p className="text-sm text-slate-500">مهام وتذكيرات الشُعب اليومية</p></div>
        <Clock className="w-8 h-8 text-emerald-700" />
      </div>
      {activeTask && (
        <div className={`rounded-2xl border px-4 py-3 ${activeTask.silent ? 'bg-slate-50 border-slate-200' : 'bg-amber-50 border-amber-200'}`}>
          <p className="font-black text-slate-900">⏰ المهمة الحالية: {activeTask.title}</p>
          <p className="text-xs text-slate-600 mt-1">{activeTask.startTime} - {activeTask.endTime}{activeTask.silent ? ' · تذكير صامت' : ''}</p>
        </div>
      )}
      {isGeneralSupervisor && (
        <section className="bg-white rounded-3xl border border-slate-200 p-4 md:p-6 shadow-xs space-y-4">
          <h2 className="font-black text-slate-900">إعداد جدول الشُعبة</h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <select value={selectedClassId} onChange={event => setSelectedClassId(event.target.value)} className="rounded-xl border border-slate-200 px-3 py-2">
              <option value="">اختر الشُعبة</option>{visibleClasses.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            <input type="date" value={selectedDate} onChange={event => setSelectedDate(event.target.value)} className="rounded-xl border border-slate-200 px-3 py-2" />
            <div className="flex gap-2"><input type="time" value={form.startTime} onChange={event => setForm({ ...form, startTime: event.target.value })} className="w-full rounded-xl border border-slate-200 px-2 py-2" /><input type="time" value={form.endTime} onChange={event => setForm({ ...form, endTime: event.target.value })} className="w-full rounded-xl border border-slate-200 px-2 py-2" /></div>
          </div>
          <div className="flex flex-wrap gap-2 items-end">
            <input placeholder="اسم المهمة" value={task.title} onChange={event => setTask({ ...task, title: event.target.value })} className="flex-1 min-w-40 rounded-xl border border-slate-200 px-3 py-2" />
            <input type="time" value={task.startTime} onChange={event => setTask({ ...task, startTime: event.target.value })} className="rounded-xl border border-slate-200 px-2 py-2" />
            <input type="time" value={task.endTime} onChange={event => setTask({ ...task, endTime: event.target.value })} className="rounded-xl border border-slate-200 px-2 py-2" />
            <label className="text-xs flex items-center gap-1 py-2"><input type="checkbox" checked={task.silent} onChange={event => setTask({ ...task, silent: event.target.checked })} /> تذكير صامت</label>
            <button type="button" onClick={addTask} className="rounded-xl bg-slate-100 px-3 py-2 font-bold">إضافة مهمة</button>
          </div>
          <div className="space-y-2">{form.tasks.map((item, index) => <div key={`${item.title}-${index}`} className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2 text-sm"><span>{item.startTime} - {item.endTime} · {item.title}{item.silent ? ' · صامت' : ''}</span><button type="button" onClick={() => setForm({ ...form, tasks: form.tasks.filter((_, taskIndex) => taskIndex !== index) })} className="text-rose-600" aria-label="حذف المهمة"><X className="w-4 h-4" /></button></div>)}</div>
          <button type="button" disabled={!selectedClassId} onClick={() => onSaveSchedule({ classId: selectedClassId, date: selectedDate, ...form })} className="rounded-xl bg-emerald-800 px-4 py-2 text-white font-black disabled:opacity-50">حفظ جدول الشُعبة</button>
        </section>
      )}
      <section className="bg-white rounded-3xl border border-slate-200 p-4 md:p-6 shadow-xs">
        <h2 className="font-black text-slate-900 mb-3">جدول اليوم</h2>
        {visibleClasses.length === 0 ? <p className="text-sm text-slate-500">لا توجد شُعبة مسندة لهذا المستخدم.</p> : (
          <div className="space-y-2">{displaySchedule.tasks.length ? displaySchedule.tasks.map((item, index) => <div key={`${item.title}-${index}`} className="flex items-center justify-between rounded-2xl border border-slate-100 px-4 py-3"><span className="font-bold">{item.title}</span><span className="text-xs text-emerald-700" dir="ltr">{item.startTime} - {item.endTime}</span></div>) : <p className="text-sm text-slate-500">لم تُحدد مهام لهذا اليوم.</p>}</div>
        )}
      </section>
      <PrayerTimesCards prayerTimes={prayerTimes} />
    </div>
  );
}

function QuranPrayerView({ prayerTimes, isGeneralSupervisor, onSavePrayerTimes }) {
  const [rawText, setRawText] = useState('');
  const [parseMessage, setParseMessage] = useState('');
  const handleParse = async () => {
    const entries = parsePrayerScheduleText(rawText);
    if (!entries.length) { setParseMessage('تعذر تحليل النص. تأكد من وجود تاريخ وستة أوقات لكل يوم.'); return; }
    await onSavePrayerTimes(entries);
    setParseMessage(`تم تحليل وحفظ ${entries.length} يوماً بنجاح.`);
    setRawText('');
  };
  return (
    <div className="space-y-5">
      <div><h1 className="text-2xl font-black text-slate-900">الأذكار والقرآن ومواقيت الصلاة</h1><p className="text-sm text-slate-500">ورد يومي وأوقات الصلاة لليوم والغد</p></div>
      {isGeneralSupervisor && <section className="bg-white rounded-3xl border border-slate-200 p-4 md:p-6 shadow-xs space-y-3"><h2 className="font-black">تحليل جدول مواقيت الصلاة</h2><textarea value={rawText} onChange={event => setRawText(event.target.value)} rows={4} placeholder="23/11/202605:46:0007:05:00..." className="w-full rounded-2xl border border-slate-200 p-3 text-left" dir="ltr" /><button type="button" onClick={handleParse} className="rounded-xl bg-emerald-800 px-4 py-2 text-white font-black">تحليل وحفظ جدول الصلاة</button>{parseMessage && <p className="text-sm text-emerald-700">{parseMessage}</p>}</section>}
      <PrayerTimesCards prayerTimes={prayerTimes} />
      <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {['أذكار الصباح والمساء', 'ورد القرآن اليومي', 'أدعية مختارة'].map((title, index) => <article key={title} className="bg-white rounded-3xl border border-slate-200 p-4 md:p-6 shadow-xs"><h2 className="font-black text-emerald-900">{title}</h2><p className="text-sm text-slate-600 leading-7 mt-3">{index === 0 ? 'سبحان الله وبحمده، سبحان الله العظيم.' : index === 1 ? 'اقرأ وردك اليومي بتدبر وثبات، ولو آيات يسيرة.' : 'اللهم أعنا على ذكرك وشكرك وحسن عبادتك.'}</p><div className="flex gap-2 mt-4"><button type="button" className="rounded-xl bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800">تم الإنجاز ✓</button><button type="button" className="rounded-xl bg-slate-50 px-3 py-2 text-xs font-bold text-slate-600">التالي</button></div></article>)}
      </section>
    </div>
  );
}

function mapClassRow(row) {
  return {
    id: row.id,
    name: row.name,
    room: row.room,
    capacity: row.capacity,
    level: row.level,
    curriculumJuz: row.curriculum_juz || '',
    sectionsCount: Number(row.sections_count) || 3,
    supervisorId: row.supervisor_id || row.supervisorId,
    isDeleted: row.is_deleted || false,
    deletedAt: row.deleted_at || null
  };
}

function mapSupervisorRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    role: row.role,
    roleTitle: row.role_title,
    assignedClassId: row.assigned_class_id,
    phone: row.phone || '',
    nationalId: row.national_id || '',
    qualification: row.qualification || '',
    specialty: row.specialty || '',
    isDeleted: row.is_deleted || false,
    deletedAt: row.deleted_at || null,
    hireDate: row.created_at?.split('T')[0] || ''
  };
}

function normalizePrayerRow(row, day) {
  return {
    fajr: 0,
    dhuhr: 0,
    asr: 0,
    maghrib: 0,
    isha: 0,
    sunnah: false,
    adhkar: false,
    salawat: false,
    guardianSignature: false,
    ...row,
    day
  };
}

function normalizePassport(passport) {
  const source = passport && typeof passport === 'object' ? passport : {};
  const sections = Array.isArray(source.sections) ? source.sections : [];

  return {
    ...source,
    sections: sections.map(section => {
      const sourceSection = section && typeof section === 'object' ? section : {};
      return {
        ...sourceSection,
        pages: (Array.isArray(sourceSection.pages) ? sourceSection.pages : []).map(page => {
          if (!page || typeof page !== 'object' || page.type !== 'prayer_tracking') return page;
          const prayerData = Array.isArray(page.prayerData) ? page.prayerData : [];
          const rowsByDay = new Map(prayerData
            .filter(row => row && typeof row === 'object')
            .map(row => [row.day, row]));
          return {
            ...page,
            prayerData: ALL_WEEK_DAYS.map(day => normalizePrayerRow(rowsByDay.get(day), day))
          };
        })
      };
    })
  };
}

function mapStudentRow(row) {
  if (row.parent_row_type === 'classmate_metric') {
    return {
      parentRowType: 'classmate_metric',
      classId: row.class_id,
      totalPoints: Number(row.total_points) || 0,
      mosqueRate: Number(row.mosque_rate) || 0,
      juzMemorized: Number(row.juz_memorized) || 0
    };
  }
  if (row.parent_row_type === 'class_summary') {
    return {
      parentRowType: 'class_summary',
      classId: row.class_id,
      attendance: row.attendance || { present: 0, late: 0, excused: 0, absent: 0 }
    };
  }
  const attendanceRecords = { ...(row.attendance_records ?? {}) };
  ALL_WEEK_DAYS.forEach(day => {
    const date = currentWeekDate(day);
    if (attendanceRecords[date] === undefined && attendanceRecords[day] !== undefined) {
      attendanceRecords[date] = attendanceRecords[day];
    }
  });
  return {
    parentRowType: row.parent_row_type || 'student',
    isOwnChild: row.parent_row_type === 'child',
    parentTotalPoints: row.parent_total_points == null ? null : Number(row.parent_total_points) || 0,
    parentMosqueRate: row.parent_mosque_rate == null ? null : Number(row.parent_mosque_rate) || 0,
    id: row.id,
    name: row.name,
    classId: row.class_id,
    status: row.status || 'approved',
    juzMemorized: row.juz_memorized ?? 0,
    guardianPhone: row.guardian_phone ?? '',
    tuitionPaid: row.tuition_paid ?? false,
    tuitionAmount: row.tuition_amount ?? 0,
    attendanceRecords,
    passport: normalizePassport(row.passport_data ?? null)
  };
}

function mapShiftRow(row, supervisors) {
  return {
    id: row.id,
    supervisorId: row.supervisor_id,
    supervisorName: supervisors.find(sup => sup.id === row.supervisor_id)?.name || 'مشرف غير معروف',
    date: row.shift_date,
    startTime: row.start_time?.slice(0, 5) || '',
    endTime: row.end_time?.slice(0, 5) || null,
    durationMinutes: row.duration_minutes,
    approved: row.approved || false
  };
}

const RUBRIC_LIMITS = {
  attendance: 10,
  recitation: 20,
  prayerFollowup: 10,
  lesson: 10,
  excellence: 10
};

function clampRubricValue(fieldKey: string, value: unknown): number {
  if (!(fieldKey in RUBRIC_LIMITS)) return 0;
  const max = RUBRIC_LIMITS[fieldKey as keyof typeof RUBRIC_LIMITS];
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) return 0;
  return Math.min(max, Math.max(0, Math.trunc(numericValue)));
}

// ==========================================
// Roles & access control
// ==========================================
// "class_supervisor" is the stored value for the regular supervisor (مشرف عادي), so existing
// database rows keep working. "it_admin" is the legacy name of system_admin.
const ROLE_LABELS = {
  [ROLES.SYSTEM_ADMIN]: 'مدير النظام',
  [ROLES.CENTER_MANAGER]: 'مسؤول المركز',
  [ROLES.GENERAL_SUPERVISOR]: 'المشرف العام',
  [ROLES.CLASS_SUPERVISOR]: 'مشرف عادي',
  [ROLES.PARENT]: 'ولي أمر'
};

// Management-level roles see every section and student. Only the two finance roles see money.
const MANAGEMENT_ROLES = [ROLES.SYSTEM_ADMIN, ROLES.CENTER_MANAGER, ROLES.GENERAL_SUPERVISOR];
const FINANCE_ROLES = [ROLES.SYSTEM_ADMIN, ROLES.CENTER_MANAGER];
const PREVIEW_ROLES = [ROLES.SYSTEM_ADMIN];

function normalizeRole(role) {
  if (role === ROLES.IT_ADMIN) return ROLES.SYSTEM_ADMIN;
  if (role === 'supervisor') return ROLES.CLASS_SUPERVISOR;
  return role || '';
}

const isManagementRole = (role) => MANAGEMENT_ROLES.includes(normalizeRole(role));
const canRoleViewPayments = (role) => FINANCE_ROLES.includes(normalizeRole(role));

// Which roles a user may create/edit. Only the system admin manages the top-level roles.
function getAssignableRoles(role) {
  switch (normalizeRole(role)) {
    case ROLES.SYSTEM_ADMIN:
      return [ROLES.SYSTEM_ADMIN, ROLES.CENTER_MANAGER, ROLES.GENERAL_SUPERVISOR, ROLES.CLASS_SUPERVISOR];
    case ROLES.CENTER_MANAGER:
      return [ROLES.GENERAL_SUPERVISOR, ROLES.CLASS_SUPERVISOR];
    case ROLES.GENERAL_SUPERVISOR:
      return [ROLES.CLASS_SUPERVISOR];
    default:
      return [];
  }
}

// Administrative accounts (system admin, center manager, general supervisor) are protected from
// deletion, exactly like the database enforces it: change the role first, then delete.
function canRoleDeleteSupervisor(actorRole, target) {
  const targetRole = normalizeRole(target?.role);
  if (isManagementRole(targetRole) || target?.roleTitle === 'المشرف العام') return false;
  return isManagementRole(actorRole);
}

const AccessContext = createContext({
  role: '',
  canViewPayments: false,
  assignableRoles: [],
  canManageRole: () => false,
  canDeleteSupervisor: () => false
});
const useAccess = () => useContext(AccessContext);

// ==========================================
// Per-user settings (إعداداتي)
// ==========================================
const DEFAULT_USER_SETTINGS = {
  notificationsEnabled: true,
  browserNotifications: true,
  soundEnabled: true,
  density: 'normal',          // 'normal' | 'large'
  defaultTab: 'dashboard',
  reminderMinutes: 0,         // 0 = at the exact time, 5, 10 (staff)
  defaultClassId: 'all',      // staff
  defaultChildId: '',         // parent
  parentAlerts: { absence: true, points: true, classAverage: true }
};
const REMINDER_OPTIONS = [0, 5, 10];

function sanitizeSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const flag = (value, fallback) => (typeof value === 'boolean' ? value : fallback);
  const text = (value, fallback, max) => (typeof value === 'string' && value ? value.slice(0, max) : fallback);
  const alerts = source.parentAlerts && typeof source.parentAlerts === 'object' ? source.parentAlerts : {};
  const base = DEFAULT_USER_SETTINGS;
  return {
    notificationsEnabled: flag(source.notificationsEnabled, base.notificationsEnabled),
    browserNotifications: flag(source.browserNotifications, base.browserNotifications),
    soundEnabled: flag(source.soundEnabled, base.soundEnabled),
    density: source.density === 'large' ? 'large' : 'normal',
    defaultTab: text(source.defaultTab, base.defaultTab, 40),
    reminderMinutes: REMINDER_OPTIONS.includes(Number(source.reminderMinutes)) ? Number(source.reminderMinutes) : 0,
    defaultClassId: text(source.defaultClassId, base.defaultClassId, 64),
    defaultChildId: typeof source.defaultChildId === 'string' ? source.defaultChildId.slice(0, 64) : '',
    parentAlerts: {
      absence: flag(alerts.absence, true),
      points: flag(alerts.points, true),
      classAverage: flag(alerts.classAverage, true)
    }
  };
}

const settingsStorageKey = (userId) => `rehan_user_settings_${userId}`;

function readLocalSettings(userId) {
  try {
    const raw = window.localStorage.getItem(settingsStorageKey(userId));
    return raw ? sanitizeSettings(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function writeLocalSettings(userId, settings) {
  try {
    window.localStorage.setItem(settingsStorageKey(userId), JSON.stringify(settings));
  } catch {
    /* storage can be unavailable (private mode); the server copy still applies */
  }
}

const UserSettingsContext = createContext(DEFAULT_USER_SETTINGS);
const useUserSettings = () => useContext(UserSettingsContext);

// A management user's saved default section, if it still exists.
function getDefaultClassFilter(defaultClassId, classes) {
  const exists = defaultClassId && defaultClassId !== 'all'
    && classes.some(item => String(item.id) === String(defaultClassId));
  return exists ? [defaultClassId] : ['all'];
}

// ==========================================
// Sound + system notifications
// ==========================================
let sharedAudioContext = null;

function getAudioContext() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    sharedAudioContext = sharedAudioContext || new Ctx();
    return sharedAudioContext;
  } catch {
    return null;
  }
}

// Browsers only allow audio after a user gesture, so the first tap/keypress unlocks it.
function primeAudio() {
  const ctx = getAudioContext();
  if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
}

// Two soft sine tones at low volume: noticeable, never harsh.
function playChime() {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const start = ctx.currentTime;
    [[659.25, 0], [880, 0.22]].forEach(([frequency, offset]) => {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start + offset);
      gain.gain.exponentialRampToValueAtTime(0.12, start + offset + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.9);
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.start(start + offset);
      oscillator.stop(start + offset + 1);
    });
  } catch {
    /* sound is optional */
  }
}

// Installed PWAs / Android need the service worker to show notifications; desktop can use the
// Notification constructor directly. Permission is never requested here (see the permission bar).
async function showSystemNotification(title, options = {}) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
  const settings = { dir: 'rtl', lang: 'ar', icon: '/favicon.svg', badge: '/favicon.svg', ...options };
  try {
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      const registration = await navigator.serviceWorker.ready;
      if (registration?.showNotification) {
        await registration.showNotification(title, settings);
        return true;
      }
    }
  } catch {
    /* fall back to the constructor */
  }
  try {
    new Notification(title, settings);
    return true;
  } catch {
    return false;
  }
}

// ==========================================
// Section schedule reminders (جدول الشعبة / المهام)
// ==========================================
// Accepts "16:00", "16:00:00" (Postgres TIME), "9:05", "16:00:00+03" and returns "HH:mm" (or '').
function normalizeTimeString(value) {
  if (value === null || value === undefined) return '';
  const match = String(value).trim().match(/^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(?:Z|[+-]\d{2}(?::?\d{2})?)?$/i);
  if (!match) return '';
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return '';
  return `${String(hours).padStart(2, '0')}:${match[2]}`;
}

function timeToMinutes(hhmm) {
  if (!hhmm) return null;
  const [hours, minutes] = hhmm.split(':').map(Number);
  return hours * 60 + minutes;
}

// Day-of-week indices follow JavaScript / PostgreSQL EXTRACT(DOW): Sunday = 0 ... Saturday = 6.
// Accepts 0-6 (7 = Sunday), numeric strings, Arabic names (with or without hamza/diacritics,
// optional "يوم" prefix) and English names.
const DAY_NAME_TO_INDEX = {
  'الاحد': 0, 'الاثنين': 1, 'الثلاثاء': 2, 'الاربعاء': 3, 'الخميس': 4, 'الجمعة': 5, 'السبت': 6,
  sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, wednesday: 3, wed: 3,
  thursday: 4, thu: 4, friday: 5, fri: 5, saturday: 6, sat: 6
};

function normalizeDayOfWeek(value) {
  if (value === null || value === undefined || value === '') return null;
  const asText = String(value).trim();
  if (/^\d+$/.test(asText)) {
    const index = Number(asText);
    if (index > 7) return null;
    return index === 7 ? 0 : index;
  }
  const key = asText
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/^يوم\s+/, '')
    .trim();
  return key in DAY_NAME_TO_INDEX ? DAY_NAME_TO_INDEX[key] : null;
}

// A schedule applies today if it is dated today, or (when it has no date) if its weekday matches.
function scheduleAppliesToday(schedule, now) {
  if (schedule.date) return String(schedule.date).slice(0, 10) === getLocalDateKey(now);
  const weekday = normalizeDayOfWeek(schedule.dayOfWeek);
  return weekday !== null && weekday === now.getDay();
}

const REMINDER_GRACE_MINUTES = 5; // still fire if the tab was asleep when the time arrived

// Events that are due right now: from (start - reminder) until a few minutes after the start.
// `classIds` = null means every section.
function getDueScheduleEvents(schedules, classes, now, { classIds = null, reminderMinutes = 0 } = {}) {
  const nowMinutes = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
  const due = [];
  (schedules || []).forEach(schedule => {
    if (classIds && !classIds.map(String).includes(String(schedule.classId))) return;
    if (!scheduleAppliesToday(schedule, now)) return;
    const className = classes.find(item => String(item.id) === String(schedule.classId))?.name || 'الشُعبة';
    const scheduleKey = schedule.id || `${schedule.classId}-${schedule.date || schedule.dayOfWeek}`;

    const candidates = [];
    const scheduleStart = normalizeTimeString(schedule.startTime);
    if (scheduleStart) {
      candidates.push({
        id: `${scheduleKey}:start:${scheduleStart}`,
        title: 'بدء جدول الشُعبة',
        startTime: scheduleStart,
        silent: false
      });
    }
    (schedule.tasks || []).forEach((task, index) => {
      const taskStart = normalizeTimeString(task?.startTime);
      if (!taskStart || !task?.title) return;
      candidates.push({
        id: `${scheduleKey}:task:${index}:${taskStart}`,
        title: task.title,
        startTime: taskStart,
        silent: Boolean(task.silent)
      });
    });

    candidates.forEach(candidate => {
      const startMinutes = timeToMinutes(candidate.startTime);
      if (nowMinutes >= startMinutes - reminderMinutes && nowMinutes < startMinutes + REMINDER_GRACE_MINUTES) {
        const minutesLeft = Math.ceil(startMinutes - nowMinutes);
        due.push({
          ...candidate,
          className,
          classId: schedule.classId,
          body: minutesLeft > 0
            ? `تبدأ بعد ${minutesLeft} دقيقة (${candidate.startTime})`
            : `حان الآن موعد البدء (${candidate.startTime})`
        });
      }
    });
  });
  return due;
}

// Each event fires once per user per day. Only today's ids are kept, so the key never grows.
const notifiedStorageKey = (userId) => `rehan_notified_schedules_${userId}`;

function readNotified(userId, dateKey) {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(notifiedStorageKey(userId)) || '{}');
    return new Set(Array.isArray(parsed[dateKey]) ? parsed[dateKey] : []);
  } catch {
    return new Set();
  }
}

function writeNotified(userId, dateKey, ids) {
  try {
    window.localStorage.setItem(notifiedStorageKey(userId), JSON.stringify({ [dateKey]: [...ids] }));
  } catch {
    /* ignore */
  }
}

// Runs the check every 15 seconds (and when the tab becomes visible again, or the data changes).
function useScheduleReminders({ enabled, userId, schedules, classes, classIds, settings, onAlert }) {
  const latest = useRef({});
  latest.current = { schedules, classes, classIds, settings, onAlert };
  const checkRef = useRef(() => {});

  useEffect(() => {
    if (!enabled || !userId) return undefined;

    const check = () => {
      const current = latest.current;
      if (!current.settings.notificationsEnabled) return;
      const now = new Date();
      const due = getDueScheduleEvents(current.schedules, current.classes, now, {
        classIds: current.classIds,
        reminderMinutes: current.settings.reminderMinutes
      });
      if (due.length === 0) return;

      const dateKey = getLocalDateKey(now);
      const notified = readNotified(userId, dateKey);
      let changed = false;
      due.forEach(event => {
        if (notified.has(event.id)) return;
        notified.add(event.id);
        changed = true;
        current.onAlert(event);
      });
      if (changed) writeNotified(userId, dateKey, notified);
    };

    checkRef.current = check;
    check();
    const timer = window.setInterval(check, 15000);
    const handleVisibility = () => { if (!document.hidden) check(); };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [enabled, userId]);

  // Re-check immediately when schedules load/change or the reminder window is edited.
  useEffect(() => {
    checkRef.current();
  }, [schedules, settings.reminderMinutes, settings.notificationsEnabled]);
}

// ==========================================
// Component: ScheduleAlertStack (in-app reminder banners)
// ==========================================
function ScheduleAlertStack({ alerts, onDismiss, lowered }) {
  if (alerts.length === 0) return null;
  return (
    <div
      role="alert"
      aria-live="assertive"
      className={`fixed ${lowered ? 'top-28' : 'top-3'} left-3 right-3 md:left-auto md:right-4 md:w-[26rem] z-[85] space-y-2`}
    >
      {alerts.map(alert => (
        <div
          key={alert.id}
          className="flex items-start gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-amber-950 shadow-lg"
        >
          <Clock className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
          <div className="min-w-0 flex-1">
            <p className="font-black leading-7">{alert.className}: {alert.title}</p>
            <p className="text-sm leading-6 text-amber-900">{alert.body}</p>
            {alert.silent && <p className="text-[11px] text-amber-800">تذكير صامت</p>}
          </div>
          <button
            type="button"
            onClick={() => onDismiss(alert.id)}
            aria-label="إغلاق التذكير"
            className="min-h-11 min-w-11 rounded-xl text-amber-800 hover:bg-amber-100"
          >
            <X className="mx-auto h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
}

// ==========================================
// Component: NotificationPermissionBar
// ==========================================
// Asks for browser-notification permission only after an explicit tap, never on page load.
function NotificationPermissionBar({ onEnable, onDismiss }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sky-950">
      <Bell className="h-5 w-5 shrink-0 text-sky-700" />
      <p className="min-w-0 flex-1 text-sm leading-7">
        فعّل إشعارات المتصفح لتصلك تذكيرات جدول الشُعبة حتى عندما تكون الصفحة في الخلفية.
      </p>
      <button type="button" onClick={onEnable} className="min-h-11 rounded-xl bg-sky-700 px-4 text-sm font-black text-white hover:bg-sky-800">
        تفعيل
      </button>
      <button type="button" onClick={onDismiss} className="min-h-11 rounded-xl px-3 text-sm font-bold text-sky-800 hover:bg-sky-100">
        لاحقاً
      </button>
    </div>
  );
}

// ==========================================
// Component: MySettingsModal (إعداداتي)
// ==========================================
function SettingsToggle({ label, hint, checked, onChange, disabled = false }) {
  return (
    <div className={`flex items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-3 ${disabled ? 'opacity-60' : ''}`}>
      <div className="min-w-0">
        <p className="text-sm font-black text-slate-900">{label}</p>
        {hint && <p className="text-xs leading-6 text-slate-500">{hint}</p>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative h-8 w-14 shrink-0 rounded-full transition-colors ${checked ? 'bg-emerald-600' : 'bg-slate-300'}`}
      >
        <span className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-all ${checked ? 'right-1' : 'right-7'}`} />
      </button>
    </div>
  );
}

function SettingsChoice({ options, value, onChange, label }) {
  return (
    <div role="radiogroup" aria-label={label} className="grid grid-cols-1 gap-2 sm:grid-cols-3">
      {options.map(option => (
        <button
          key={String(option.value)}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          onClick={() => onChange(option.value)}
          className={`min-h-11 rounded-xl border px-3 text-sm font-bold transition-colors ${
            value === option.value
              ? 'border-emerald-600 bg-emerald-50 text-emerald-900 ring-2 ring-emerald-500/40'
              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function MySettingsModal({ settings, role, userId, navItems, classes, kids, assignedClass, permission, onRequestPermission, onSave, onClose }) {
  const [draft, setDraft] = useState(settings);
  const isParentRole = role === ROLES.PARENT;
  const isManagement = isManagementRole(role);
  const update = (patch) => setDraft(previous => ({ ...previous, ...patch }));

  const handleBrowserToggle = async (next) => {
    update({ browserNotifications: next });
    if (next && permission === 'default') await onRequestPermission();
  };

  const permissionHint = permission === 'unsupported'
    ? 'متصفحك لا يدعم إشعارات النظام.'
    : permission === 'denied'
      ? 'الإشعارات محظورة من إعدادات المتصفح. فعّلها من إعدادات الموقع ثم أعد المحاولة.'
      : permission === 'granted'
        ? 'تم منح الإذن. ستصلك تنبيهات حتى والصفحة في الخلفية.'
        : 'سيطلب المتصفح إذنك عند التفعيل.';

  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-slate-950/50 p-0 sm:items-center sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="إعداداتي"
        className="max-h-[92dvh] w-full max-w-lg space-y-5 overflow-y-auto rounded-t-3xl bg-slate-50 p-4 shadow-2xl sm:rounded-3xl md:p-6"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-lg font-black text-slate-900">
            <Settings className="h-5 w-5 text-emerald-800" />
            <span>إعداداتي</span>
          </h2>
          <button type="button" onClick={onClose} aria-label="إغلاق" className="min-h-11 min-w-11 rounded-xl text-slate-500 hover:bg-slate-200">
            <X className="mx-auto h-5 w-5" />
          </button>
        </div>
        <p className="text-xs leading-6 text-slate-500">هذه الإعدادات خاصة بحسابك وحدك ولا تؤثر على بقية المستخدمين.</p>

        <section className="space-y-2">
          <h3 className="text-sm font-black text-emerald-900">الإشعارات</h3>
          <SettingsToggle
            label="تفعيل الإشعارات داخل التطبيق"
            hint="تنبيهات التذكير والتعاميم أثناء استخدامك للتطبيق."
            checked={draft.notificationsEnabled}
            onChange={value => update({ notificationsEnabled: value })}
          />
          <SettingsToggle
            label="إشعارات المتصفح"
            hint={permissionHint}
            checked={draft.browserNotifications && draft.notificationsEnabled}
            disabled={!draft.notificationsEnabled || permission === 'unsupported'}
            onChange={handleBrowserToggle}
          />
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <SettingsToggle
                label="صوت التنبيه"
                hint="نغمة هادئة قصيرة عند وصول تذكير."
                checked={draft.soundEnabled}
                disabled={!draft.notificationsEnabled}
                onChange={value => update({ soundEnabled: value })}
              />
            </div>
            <button
              type="button"
              onClick={playChime}
              className="min-h-11 shrink-0 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-100"
            >
              تجربة
            </button>
          </div>
        </section>

        <section className="space-y-2">
          <h3 className="text-sm font-black text-emerald-900">المظهر والصفحة الافتتاحية</h3>
          <SettingsChoice
            label="حجم الخط"
            value={draft.density}
            onChange={value => update({ density: value })}
            options={[{ value: 'normal', label: 'عادي' }, { value: 'large', label: 'كبير لراحة العين' }]}
          />
          <label className="block space-y-1">
            <span className="text-sm font-black text-slate-900">الصفحة الافتتاحية عند فتح التطبيق</span>
            <select
              value={navItems.some(item => item.id === draft.defaultTab) ? draft.defaultTab : 'dashboard'}
              onChange={event => update({ defaultTab: event.target.value })}
              className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3"
            >
              {navItems.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
        </section>

        {!isParentRole && (
          <section className="space-y-2">
            <h3 className="text-sm font-black text-emerald-900">تذكيرات جدول الشُعبة</h3>
            <SettingsChoice
              label="توقيت التذكير"
              value={draft.reminderMinutes}
              onChange={value => update({ reminderMinutes: value })}
              options={[
                { value: 0, label: 'عند الموعد تماماً' },
                { value: 5, label: 'قبل 5 دقائق' },
                { value: 10, label: 'قبل 10 دقائق' }
              ]}
            />
            {isManagement ? (
              <label className="block space-y-1">
                <span className="text-sm font-black text-slate-900">الشُعبة الافتراضية</span>
                <select
                  value={draft.defaultClassId}
                  onChange={event => update({ defaultClassId: event.target.value })}
                  className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3"
                >
                  <option value="all">كل الشُعب</option>
                  {classes.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
                <span className="block text-xs leading-6 text-slate-500">
                  تُفتح بها صفحات الجواز والإحصاء والحضور، وتقتصر عليها تذكيرات الجدول.
                </span>
              </label>
            ) : (
              <p className="rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-700">
                شُعبتك: <strong>{assignedClass?.name || 'غير مسندة بعد'}</strong>
              </p>
            )}
          </section>
        )}

        {isParentRole && (
          <section className="space-y-2">
            <h3 className="text-sm font-black text-emerald-900">أبنائي والتنبيهات</h3>
            {kids.length > 1 && (
              <label className="block space-y-1">
                <span className="text-sm font-black text-slate-900">الابن الذي يُفتح افتراضياً</span>
                <select
                  value={kids.some(kid => String(kid.id) === String(draft.defaultChildId)) ? draft.defaultChildId : String(kids[0].id)}
                  onChange={event => update({ defaultChildId: event.target.value })}
                  className="min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3"
                >
                  {kids.map(kid => <option key={kid.id} value={kid.id}>{kid.name}</option>)}
                </select>
              </label>
            )}
            <SettingsToggle
              label="تنبيهات الغياب"
              hint="إظهار تنبيه عند غياب ابنك."
              checked={draft.parentAlerts.absence}
              onChange={value => update({ parentAlerts: { ...draft.parentAlerts, absence: value } })}
            />
            <SettingsToggle
              label="تنبيهات تراجع النقاط"
              hint="إظهار تنبيه عند انخفاض نقاط التقييم."
              checked={draft.parentAlerts.points}
              onChange={value => update({ parentAlerts: { ...draft.parentAlerts, points: value } })}
            />
            <SettingsToggle
              label="مقارنة بمتوسط الشُعبة"
              hint="إظهار تنبيه إذا كان ابنك أقل من متوسط شُعبته."
              checked={draft.parentAlerts.classAverage}
              onChange={value => update({ parentAlerts: { ...draft.parentAlerts, classAverage: value } })}
            />
          </section>
        )}

        <ChangePasswordCard userId={userId} />

        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={() => { onSave(draft); onClose(); }}
            className="min-h-12 flex-1 rounded-2xl bg-emerald-800 text-sm font-black text-white hover:bg-emerald-900"
          >
            حفظ الإعدادات
          </button>
          <button type="button" onClick={onClose} className="min-h-12 rounded-2xl bg-slate-200 px-5 text-sm font-bold text-slate-700 hover:bg-slate-300">
            إلغاء
          </button>
        </div>
      </div>
    </div>
  );
}

// ==========================================
// Parent role: shared helpers
// ==========================================
const PARENT_TABS = ['dashboard', 'passport', 'analytics'];
const MAX_RUBRIC_PER_DAY = Object.values(RUBRIC_LIMITS).reduce((sum, value) => sum + value, 0);
const ATTENDANCE_LABELS = {
  present: 'حاضر',
  absent: 'غائب',
  excused: 'غياب بعذر',
  late: 'متأخر'
};

function getDefaultRoleTitle(role) {
  return ROLE_LABELS[normalizeRole(role)] || 'مشرف عادي';
}

// JS getDay(): Sunday = 0 ... Saturday = 6. ALL_WEEK_DAYS starts on Saturday.
function getTodayArabicDay(date = new Date()) {
  return ALL_WEEK_DAYS[(date.getDay() + 1) % 7];
}

function rubricRecordTotal(record) {
  return Object.keys(RUBRIC_LIMITS).reduce((sum, key) => sum + (Number(record?.[key]) || 0), 0);
}

function computeStudentStats(student, activeCenterDays, termStartDate = null) {
  const todayISO = toISODate();
  const anchor = getTermAnchor(termStartDate);
  const todayWeek = weekIndexOf(new Date(), anchor);
  // only official working days whose date is today or earlier
  const counts = (week, day) => activeCenterDays.includes(day) && sheetDate(anchor, week, day) <= todayISO;
  let mosqueCount = 0, onTimeCount = 0, missedCount = 0, prayerPoints = 0, rubricPoints = 0;
  const weeklyRubric = [];

  (student.passport?.sections || []).forEach((section, sectionIndex) => {
    let rubricOrdinal = 0;
    (section.pages || []).forEach(page => {
      if (page.type === 'prayer_tracking' && page.prayerData) {
        const week = prayerPageWeek(sectionIndex, todayWeek);
        page.prayerData.filter(row => counts(week, row.day)).forEach(day => {
          PRAYERS_LIST.forEach(prayer => {
            if (day[prayer.key] === 1) { mosqueCount++; prayerPoints += 2; }
            else if (day[prayer.key] === 2) { onTimeCount++; prayerPoints += 1; }
            else if (day[prayer.key] === 3) { missedCount++; }
          });
          prayerPoints += [day.sunnah, day.adhkar, day.salawat].filter(Boolean).length;
        });
      }
      if (page.type === 'supervisor_rubric' && page.records) {
        const week = sectionIndex * 2 + rubricOrdinal;
        rubricOrdinal += 1;
        const records = page.records.filter(record => counts(week, record.day));
        const scored = records.filter(record => rubricRecordTotal(record) > 0);
        const total = records.reduce((sum, record) => sum + rubricRecordTotal(record), 0);
        rubricPoints += total;
        if (scored.length > 0) {
          weeklyRubric.push({
            title: `${section.title} - ${page.title}`,
            total,
            daysScored: scored.length,
            dailyAverage: total / scored.length
          });
        }
      }
    });
  });

  let presentDays = 0, absentDays = 0, excusedDays = 0, recordedDays = 0;
  Object.entries(student.attendanceRecords || {}).forEach(([key, status]) => {
    if (!ISO_RE.test(key) || key > todayISO) return;
    if (!activeCenterDays.includes(ALL_WEEK_DAYS[(parseISODate(key).getDay() + 1) % 7])) return;
    recordedDays++;
    if (status === 'present' || status === 'late') presentDays++;
    else if (status === 'absent') absentDays++;
    else if (status === 'excused') excusedDays++;
  });

  const totalPrayers = mosqueCount + onTimeCount + missedCount;
  return {
    mosqueCount,
    onTimeCount,
    missedCount,
    totalPrayers,
    mosqueRate: totalPrayers > 0 ? Math.round((mosqueCount / totalPrayers) * 100) : 0,
    prayerPoints,
    rubricPoints,
    totalPoints: prayerPoints + rubricPoints,
    weeklyRubric,
    presentDays,
    absentDays,
    recordedDays,
    attendanceRate: recordedDays - excusedDays > 0 ? Math.round((presentDays / (recordedDays - excusedDays)) * 100) : 0
  };
}

// Builds the messages a parent should see about one child.
function getParentAlerts(student, stats, classAverage, activeCenterDays) {
  const alerts = [];
  const today = getTodayArabicDay();

  if (activeCenterDays.includes(today) && attendanceFor(student, today) === 'absent') {
    alerts.push({
      id: 'absent-today',
      level: 'danger',
      title: `لم يحضر ${student.name} اليوم`,
      message: `سُجّل غياب ${student.name} اليوم (${today}). نرجو التواصل مع مشرف الشعبة لمعرفة السبب.`
    });
  }

  const otherAbsentDays = activeCenterDays.filter(day => day !== today && attendanceFor(student, day) === 'absent');
  if (otherAbsentDays.length > 0) {
    alerts.push({
      id: 'absent-week',
      level: 'warning',
      title: 'غياب مسجّل هذا الأسبوع',
      message: `سُجّل غياب ${student.name} في: ${otherAbsentDays.join('، ')}.`
    });
  }

  const weeks = stats.weeklyRubric;
  if (weeks.length >= 2) {
    const last = weeks[weeks.length - 1];
    const previous = weeks[weeks.length - 2];
    if (last.dailyAverage < previous.dailyAverage) {
      alerts.push({
        id: 'points-declining',
        level: 'warning',
        title: 'تراجع في نقاط التقييم',
        message: `معدل نقاط ${student.name} اليومي انخفض من ${previous.dailyAverage.toFixed(1)} إلى ${last.dailyAverage.toFixed(1)} من ${MAX_RUBRIC_PER_DAY} مقارنة بالأسبوع السابق.`
      });
    }
  }
  if (weeks.length >= 1) {
    const last = weeks[weeks.length - 1];
    if (last.dailyAverage < MAX_RUBRIC_PER_DAY * 0.6) {
      alerts.push({
        id: 'points-low',
        level: 'warning',
        title: 'نقاط التقييم منخفضة',
        message: `معدل نقاط ${student.name} في آخر تقييم ${last.dailyAverage.toFixed(1)} من ${MAX_RUBRIC_PER_DAY} يومياً. يُنصح بمتابعته في الحفظ والمراجعة.`
      });
    }
  }
  if (classAverage > 0 && stats.totalPoints > 0 && stats.totalPoints < classAverage * 0.8) {
    alerts.push({
      id: 'below-class-average',
      level: 'warning',
      title: 'أقل من متوسط الشعبة',
      message: `مجموع نقاط ${student.name} (${stats.totalPoints}) أقل من متوسط شعبته (${Math.round(classAverage)}).`
    });
  }

  return alerts;
}

// Parents may only change the prayer-tracking pages of their own children.
// Everything else in the passport is taken from the stored copy.
function mergeParentPrayerEdits(storedPassport, editedPassport) {
  if (!storedPassport?.sections || !editedPassport?.sections) return storedPassport;
  const merged = JSON.parse(JSON.stringify(storedPassport));
  merged.sections.forEach((section, sectionIndex) => {
    (section.pages || []).forEach((page, pageIndex) => {
      if (page.type !== 'prayer_tracking') return;
      const editedPage = editedPassport.sections[sectionIndex]?.pages?.[pageIndex];
      if (editedPage?.type !== 'prayer_tracking') return;
      const editedByDay = new Map((editedPage.prayerData || []).map(row => [row.day, row]));
      page.prayerData = (page.prayerData || []).map(row => {
        const edited = editedByDay.get(row.day);
        if (!edited) return row;
        const next = { ...row };
        PRAYERS_LIST.forEach(prayer => {
          const value = Number(edited[prayer.key]);
          next[prayer.key] = [0, 1, 2, 3].includes(value) ? value : row[prayer.key];
        });
        ['sunnah', 'adhkar', 'salawat', 'guardianSignature'].forEach(key => {
          next[key] = Boolean(edited[key]);
        });
        return next;
      });
    });
  });
  return merged;
}

// ==========================================
// Component: ParentHomeView (alerts + children summary)
// ==========================================
function ParentHomeView({ kids, allStudents, classes, activeCenterDays, currentUser, onOpenPassport, announcements = [] }) {
  const today = getTodayArabicDay();
  const { termStartDate } = useTerm();
  const settings = useUserSettings();
  const prefs = settings.parentAlerts;
  const orderedKids = useMemo(() => [...kids].sort((a, b) => (
    Number(String(b.id) === String(settings.defaultChildId)) - Number(String(a.id) === String(settings.defaultChildId))
  )), [kids, settings.defaultChildId]);
  const alertAllowed = (alert) => {
    if (alert.id.startsWith('absent')) return prefs.absence;
    if (alert.id.startsWith('points')) return prefs.points;
    if (alert.id === 'below-class-average') return prefs.classAverage;
    return true;
  };

  const cards = useMemo(() => orderedKids.map(kid => {
    const klass = classes.find(item => String(item.id) === String(kid.classId));
    const classmates = allStudents.filter(student => (
      String(student.classId) === String(kid.classId)
      && (student.parentRowType === 'classmate_metric'
        || (student.parentRowType !== 'class_summary' && student.status === 'approved'))
    ));
    const ranked = classmates
      .map(student => student.parentRowType === 'classmate_metric'
        ? { totalPoints: student.totalPoints, mosqueRate: student.mosqueRate }
        : {
            id: student.id,
            ...computeStudentStats(student, activeCenterDays, termStartDate),
            ...(student.parentRowType === 'child'
              ? { totalPoints: student.parentTotalPoints, mosqueRate: student.parentMosqueRate }
              : {})
          })
      .sort((a, b) => (b.totalPoints - a.totalPoints) || (b.mosqueRate - a.mosqueRate));
    const stats = ranked.find(item => item.id === kid.id) || { id: kid.id, ...computeStudentStats(kid, activeCenterDays, termStartDate) };
    const classAverage = ranked.length
      ? ranked.reduce((sum, item) => sum + item.totalPoints, 0) / ranked.length
      : 0;
    return {
      kid,
      klass,
      stats,
      rank: ranked.findIndex(item => item.id === kid.id) + 1,
      classSize: ranked.length,
      alerts: getParentAlerts(kid, stats, classAverage, activeCenterDays).filter(alertAllowed)
    };
  }), [orderedKids, allStudents, classes, activeCenterDays, prefs, termStartDate]);

  return (
    <div className="space-y-6">
      <div className="rounded-3xl bg-gradient-to-l from-emerald-900 to-emerald-800 p-4 md:p-6 text-white shadow-lg">
        <p className="text-xs text-amber-200">بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ</p>
        <h2 className="mt-1 text-xl font-black text-amber-300">مرحباً {currentUser?.name || 'ولي الأمر'}</h2>
        <p className="mt-1 text-sm text-emerald-100">
          هنا تجد تنبيهات الحضور والنقاط لأبنائك، ويمكنك تسجيل صلواتهم من جواز السفر.
        </p>
      </div>

      {announcements.length > 0 && (
        <section aria-labelledby="parent-announcements-heading" className="rounded-3xl border border-amber-200 bg-amber-50/70 p-4 md:p-6">
          <div className="flex items-center gap-2">
            <Bell className="h-5 w-5 text-amber-700" />
            <h3 id="parent-announcements-heading" className="font-black text-amber-950">تعاميم الإدارة</h3>
          </div>
          <div className="mt-3 space-y-3">
            {announcements.map(item => (
              <article key={item.id} className="rounded-2xl border border-amber-200 bg-white p-4">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="font-black text-slate-900">{item.title}</h4>
                  <span className="shrink-0 text-xs font-bold text-amber-700">
                    {item.priority === 'urgent' ? 'عاجل' : item.priority === 'important' ? 'هام' : 'عادي'}
                  </span>
                </div>
                <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-600">{item.content}</p>
              </article>
            ))}
          </div>
        </section>
      )}

      {cards.length === 0 && (
        <div className="rounded-3xl border border-slate-200 bg-white p-6 md:p-10 text-center text-slate-500">
          لا يوجد طلاب معتمدون مرتبطون بحسابك حالياً. يرجى التواصل مع إدارة المركز.
        </div>
      )}

      {cards.map(({ kid, klass, stats, rank, classSize, alerts }) => (
        <section key={kid.id} className="space-y-4 rounded-3xl border border-slate-200/80 bg-white p-4 md:p-6 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-lg font-black text-slate-900">{kid.name}</h3>
              <p className="text-xs text-slate-500">{klass?.name || 'شُعبة غير محددة'} · حضور اليوم ({today}): {ATTENDANCE_LABELS[attendanceFor(kid, today)] || 'لم يُسجَّل بعد'}</p>
            </div>
            <button
              type="button"
              onClick={() => onOpenPassport(kid.id)}
              className="min-h-11 rounded-2xl bg-emerald-800 px-4 text-xs font-black text-white hover:bg-emerald-900"
            >
              فتح جواز السفر وتسجيل الصلاة
            </button>
          </div>

          <div className="space-y-2">
            {alerts.length === 0 ? (
              <div className="flex items-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
                <CheckCircle2 className="h-5 w-5 shrink-0" />
                <span>لا توجد تنبيهات. الحضور والنقاط على ما يرام.</span>
              </div>
            ) : alerts.map(alert => (
              <div
                key={alert.id}
                className={`flex items-start gap-3 rounded-2xl border px-4 py-3 text-sm ${
                  alert.level === 'danger'
                    ? 'border-rose-200 bg-rose-50 text-rose-900'
                    : 'border-amber-200 bg-amber-50 text-amber-900'
                }`}
              >
                <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
                <div>
                  <p className="font-black">{alert.title}</p>
                  <p className="mt-0.5 leading-6">{alert.message}</p>
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-2xl bg-slate-50 p-3 text-center">
              <p className="text-[11px] text-slate-500">مجموع النقاط</p>
              <p className="font-mono text-xl font-black text-emerald-900">{stats.totalPoints}</p>
            </div>
            <div className="rounded-2xl bg-slate-50 p-3 text-center">
              <p className="text-[11px] text-slate-500">الترتيب في الشعبة</p>
              <p className="font-mono text-xl font-black text-emerald-900">{rank > 0 ? `${rank} من ${classSize}` : '-'}</p>
            </div>
            <div className="rounded-2xl bg-slate-50 p-3 text-center">
              <p className="text-[11px] text-slate-500">صلاة الجماعة</p>
              <p className="font-mono text-xl font-black text-emerald-900">{stats.mosqueRate}%</p>
            </div>
            <div className="rounded-2xl bg-slate-50 p-3 text-center">
              <p className="text-[11px] text-slate-500">الأجزاء المحفوظة</p>
              <p className="font-mono text-xl font-black text-emerald-900">{kid.juzMemorized}</p>
            </div>
          </div>
        </section>
      ))}
    </div>
  );
}

// ==========================================
// Component: ParentClassStatsView (class statistics for parents)
// ==========================================
function ParentClassStatsView({ kids, allStudents, classes, activeCenterDays }) {
  const today = getTodayArabicDay();
  const { termStartDate } = useTerm();
  const kidIds = useMemo(() => new Set(kids.map(kid => String(kid.id))), [kids]);

  const classCards = useMemo(() => {
    const classIds = [...new Set(kids.map(kid => String(kid.classId)))];
    return classIds.map(classId => {
      const klass = classes.find(item => String(item.id) === classId);
      const students = allStudents.filter(student => (
        String(student.classId) === classId
        && (student.parentRowType === 'classmate_metric'
          || (student.parentRowType !== 'class_summary' && student.status === 'approved'))
      ));
      const ranked = students
        .map(student => student.parentRowType === 'classmate_metric'
          ? { student, totalPoints: student.totalPoints, mosqueRate: student.mosqueRate }
          : {
              student,
              ...computeStudentStats(student, activeCenterDays, termStartDate),
              ...(student.parentRowType === 'child'
                ? { totalPoints: student.parentTotalPoints, mosqueRate: student.parentMosqueRate }
                : {})
            })
        .sort((a, b) => (b.totalPoints - a.totalPoints)
          || (b.mosqueRate - a.mosqueRate)
          || (b.student.juzMemorized - a.student.juzMemorized));
      const count = ranked.length;
      const summary = allStudents.find(student => (
        student.parentRowType === 'class_summary' && String(student.classId) === classId
      ));
      const attendance = summary?.attendance || { present: 0, late: 0, excused: 0, absent: 0 };
      return {
        classId,
        klass,
        ranked,
        count,
        averagePoints: count ? Math.round(ranked.reduce((sum, item) => sum + item.totalPoints, 0) / count) : 0,
        averageMosque: count ? Math.round(ranked.reduce((sum, item) => sum + item.mosqueRate, 0) / count) : 0,
        topPoints: count ? ranked[0].totalPoints : 0,
        attendance
      };
    });
  }, [kids, allStudents, classes, activeCenterDays, today, termStartDate]);

  if (classCards.length === 0) {
    return (
      <div className="rounded-3xl border border-slate-200 bg-white p-6 md:p-10 text-center text-slate-500">
        لا توجد بيانات إحصائية لعرضها حالياً.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {classCards.map(card => (
        <section key={card.classId} className="space-y-5 rounded-3xl border border-slate-200/80 bg-white p-4 md:p-6 shadow-xs">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-black text-slate-900">
              <BarChart3 className="h-5 w-5 text-emerald-800" />
              <span>إحصاء الشعبة: {card.klass?.name || 'غير محددة'}</span>
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              تظهر أسماء الأبناء فقط، ويُعرض بقية الطلاب بالترتيب حفاظاً على خصوصيتهم.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-2xl bg-slate-50 p-3 text-center">
              <p className="text-[11px] text-slate-500">عدد الطلاب</p>
              <p className="font-mono text-xl font-black text-emerald-900">{card.count}</p>
            </div>
            <div className="rounded-2xl bg-slate-50 p-3 text-center">
              <p className="text-[11px] text-slate-500">متوسط النقاط</p>
              <p className="font-mono text-xl font-black text-emerald-900">{card.averagePoints}</p>
            </div>
            <div className="rounded-2xl bg-slate-50 p-3 text-center">
              <p className="text-[11px] text-slate-500">متوسط صلاة الجماعة</p>
              <p className="font-mono text-xl font-black text-emerald-900">{card.averageMosque}%</p>
            </div>
            <div className="rounded-2xl bg-slate-50 p-3 text-center">
              <p className="text-[11px] text-slate-500">أعلى نقاط</p>
              <p className="font-mono text-xl font-black text-emerald-900">{card.topPoints}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-black text-slate-700">حضور اليوم ({today}):</span>
            <span className="rounded-full bg-emerald-50 px-3 py-1 font-bold text-emerald-800">حاضر {card.attendance.present}</span>
            <span className="rounded-full bg-amber-50 px-3 py-1 font-bold text-amber-800">متأخر {card.attendance.late}</span>
            <span className="rounded-full bg-sky-50 px-3 py-1 font-bold text-sky-800">بعذر {card.attendance.excused}</span>
            <span className="rounded-full bg-rose-50 px-3 py-1 font-bold text-rose-800">غائب {card.attendance.absent}</span>
          </div>

          <div className="w-full overflow-x-auto rounded-2xl border border-slate-200">
            <table data-stack data-stack-title="1" className="w-full text-center text-xs rt-grid">
              <thead className="bg-slate-50 font-black text-slate-700">
                <tr>
                  <th className="px-3 py-3">الترتيب</th>
                  <th className="px-3 py-3 text-right">الطالب</th>
                  <th className="px-3 py-3">النقاط</th>
                  <th className="px-3 py-3">صلاة الجماعة</th>
                  <th className="px-3 py-3">الأجزاء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {card.ranked.map((item, index) => {
                  const isMine = Boolean(item.student.id) && kidIds.has(String(item.student.id));
                  return (
                    <tr key={`${card.classId}-${index}`} className={isMine ? 'bg-amber-50 font-black text-emerald-950' : 'text-slate-700'}>
                      <td className="px-3 py-3 font-mono">{index + 1}</td>
                      <td className="px-3 py-3 text-right">
                        {isMine ? item.student.name : `طالب ${index + 1}`}
                        {isMine && <span className="mr-2 rounded-md bg-amber-200 px-1.5 py-0.5 text-[10px]">ابنك</span>}
                      </td>
                      <td className="px-3 py-3 font-mono">{item.totalPoints}</td>
                      <td className="px-3 py-3 font-mono">{item.mosqueRate}%</td>
                      <td className="px-3 py-3 font-mono">{item.student.juzMemorized}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </div>
  );
}

// ==========================================
// Component: ParentsManagementView (general supervisor creates parent accounts)
// ==========================================
function ParentsManagementView({ parents, students, classes, onCreateParent, onToggleParent }) {
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState([]);
  const [formError, setFormError] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  const approvedStudents = useMemo(() => (
    students.filter(student => student.status === 'approved')
  ), [students]);

  const filteredStudents = useMemo(() => {
    const term = search.trim();
    return approvedStudents.filter(student => !term || student.name.includes(term));
  }, [approvedStudents, search]);

  const studentName = (id) => students.find(student => String(student.id) === String(id))?.name || 'طالب محذوف';
  const className = (classId) => classes.find(item => String(item.id) === String(classId))?.name || '';

  const toggleStudent = (id) => {
    setSelectedIds(previous => previous.includes(id) ? previous.filter(item => item !== id) : [...previous, id]);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setFormError('');
    if (!name.trim()) return setFormError('اسم ولي الأمر مطلوب.');
    if (!/^[A-Za-z0-9._-]+$/.test(username.trim())) return setFormError('اسم المستخدم: أحرف إنجليزية وأرقام فقط.');
    if (password.length < 8) return setFormError('كلمة المرور يجب أن تكون 8 أحرف على الأقل.');
    if (selectedIds.length === 0) return setFormError('اختر ابناً واحداً على الأقل.');

    setIsSaving(true);
    const ok = await onCreateParent({
      name: name.trim(),
      username: username.trim(),
      password,
      studentIds: selectedIds
    });
    setIsSaving(false);
    if (ok) {
      setName('');
      setUsername('');
      setPassword('');
      setSelectedIds([]);
      setSearch('');
    }
  };

  return (
    <div className="space-y-6">
      <form onSubmit={handleSubmit} className="space-y-4 rounded-3xl border border-slate-200/80 bg-white p-4 md:p-6 shadow-xs">
        <h2 className="flex items-center gap-2 text-lg font-black text-slate-900">
          <Users className="h-5 w-5 text-emerald-800" />
          <span>إنشاء حساب ولي أمر</span>
        </h2>

        <div className="grid gap-3 sm:grid-cols-3">
          <input value={name} onChange={e => setName(e.target.value)} placeholder="اسم ولي الأمر" className="min-h-11 rounded-2xl border border-slate-200 px-4 text-sm outline-none focus:border-emerald-600" />
          <input value={username} onChange={e => setUsername(e.target.value.trim())} placeholder="اسم المستخدم" dir="ltr" className="min-h-11 rounded-2xl border border-slate-200 px-4 text-left text-sm outline-none focus:border-emerald-600" />
          <input value={password} onChange={e => setPassword(e.target.value)} type="password" placeholder="كلمة المرور (8 أحرف على الأقل)" dir="ltr" className="min-h-11 rounded-2xl border border-slate-200 px-4 text-left text-sm outline-none focus:border-emerald-600" />
        </div>

        <div className="space-y-2">
          <p className="text-xs font-black text-slate-700">الأبناء المرتبطون بالحساب ({selectedIds.length})</p>
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="ابحث باسم الطالب" className="min-h-11 w-full rounded-2xl border border-slate-200 px-4 text-sm outline-none focus:border-emerald-600" />
          <div className="max-h-56 space-y-1 overflow-y-auto rounded-2xl border border-slate-200 p-2">
            {filteredStudents.length === 0 && <p className="p-3 text-center text-xs text-slate-400">لا يوجد طلاب مطابقون.</p>}
            {filteredStudents.map(student => (
              <label key={student.id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-3 text-sm hover:bg-slate-50">
                <input type="checkbox" checked={selectedIds.includes(student.id)} onChange={() => toggleStudent(student.id)} className="h-4 w-4" />
                <span className="font-bold text-slate-800">{student.name}</span>
                <span className="text-[11px] text-slate-400">{className(student.classId)}</span>
              </label>
            ))}
          </div>
        </div>

        {formError && (
          <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{formError}</div>
        )}

        <button type="submit" disabled={isSaving} className="min-h-11 rounded-2xl bg-emerald-800 px-5 text-sm font-black text-white hover:bg-emerald-900 disabled:opacity-60">
          {isSaving ? 'جارٍ الحفظ...' : 'إنشاء الحساب'}
        </button>
      </form>

      <div className="space-y-3 rounded-3xl border border-slate-200/80 bg-white p-4 md:p-6 shadow-xs">
        <h3 className="text-sm font-black text-slate-900">حسابات أولياء الأمور ({parents.length})</h3>
        {parents.length === 0 && <p className="text-xs text-slate-400">لم يتم إنشاء أي حساب بعد.</p>}
        {parents.map(parent => (
          <div key={parent.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-100 bg-slate-50 p-4">
            <div>
              <p className="text-sm font-black text-slate-900">{parent.name || parent.username}</p>
              <p className="font-mono text-[11px] text-slate-500" dir="ltr">{parent.username}</p>
              <p className="mt-1 text-xs text-slate-600">
                الأبناء: {(parent.student_ids || []).map(studentName).join('، ') || 'لا يوجد'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onToggleParent(parent.id, !parent.is_active)}
              className={`min-h-11 rounded-xl px-4 text-xs font-bold ${
                parent.is_active ? 'bg-rose-50 text-rose-700 hover:bg-rose-100' : 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
              }`}
            >
              {parent.is_active ? 'إيقاف الحساب' : 'تفعيل الحساب'}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

// ==========================================
// View As (role preview) for the general supervisor
// ==========================================
const PREVIEW_BLOCKED_MESSAGE = 'التعديل معطّل في وضع المعاينة';

// Turns a preview selection into the user object the rest of the app should behave as.
// Uses only data that is already loaded (supervisors, parents, students, classes).
function resolvePreview(config, { supervisors, parents, students, classes }) {
  if (!config) return null;

  if (config.mode === 'role') {
    if (![ROLES.CENTER_MANAGER, ROLES.GENERAL_SUPERVISOR].includes(config.role)) return null;
    return {
      roleLabel: ROLE_LABELS[config.role],
      accountLabel: '(عرض عام للدور)',
      user: {
        id: `preview-role-${config.role}`,
        name: ROLE_LABELS[config.role],
        username: '',
        role: config.role,
        roleTitle: ROLE_LABELS[config.role],
        assignedClassId: null,
        supervisorId: null,
        studentIds: []
      }
    };
  }

  if (config.mode === 'supervisor') {
    const supervisor = supervisors.find(item => (
      String(item.id) === String(config.targetId) && item.role === ROLES.CLASS_SUPERVISOR
    ));
    if (!supervisor) return null;
    const klass = classes.find(item => String(item.id) === String(supervisor.assignedClassId));
    return {
      roleLabel: 'مشرف عادي',
      accountLabel: `${supervisor.name}${klass ? ` (${klass.name})` : ''}`,
      user: {
        id: `preview-${supervisor.id}`,
        name: supervisor.name,
        username: '',
        role: ROLES.CLASS_SUPERVISOR,
        roleTitle: supervisor.roleTitle || 'مشرف شُعبة',
        assignedClassId: supervisor.assignedClassId || null,
        supervisorId: supervisor.id,
        studentIds: []
      }
    };
  }

  if (config.mode === 'parent') {
    if (config.kind === 'student') {
      const student = students.find(item => (
        String(item.id) === String(config.targetId) && item.status === 'approved'
      ));
      if (!student) return null;
      return {
        roleLabel: 'ولي أمر',
        accountLabel: `الطالب ${student.name}`,
        user: {
          id: `preview-student-${student.id}`,
          name: `ولي أمر ${student.name}`,
          username: '',
          role: ROLES.PARENT,
          roleTitle: 'ولي أمر',
          assignedClassId: null,
          supervisorId: null,
          studentIds: [student.id]
        }
      };
    }
    const parent = parents.find(item => String(item.id) === String(config.targetId));
    if (!parent) return null;
    return {
      roleLabel: 'ولي أمر',
      accountLabel: parent.name || parent.username,
      user: {
        id: `preview-${parent.id}`,
        name: parent.name || parent.username,
        username: parent.username || '',
        role: ROLES.PARENT,
        roleTitle: 'ولي أمر',
        assignedClassId: null,
        supervisorId: null,
        studentIds: parent.student_ids || []
      }
    };
  }

  return null;
}

function PreviewSwitcher({ previewConfig, supervisors, classes, parents, students, onChange }) {
  const [emptyHint, setEmptyHint] = useState('');
  const classSupervisors = supervisors.filter(item => item.role === ROLES.CLASS_SUPERVISOR);
  const approvedStudents = students.filter(item => item.status === 'approved');
  const mode = previewConfig?.mode === 'role' ? previewConfig.role : (previewConfig?.mode || 'general');
  const selectClass = 'min-h-11 md:min-h-9 min-w-0 max-w-full rounded-xl border border-emerald-700 px-3 text-xs font-bold outline-none focus:border-amber-400';
  const targetSelectClass = `${selectClass} w-full md:w-auto`;

  const className = (classId) => classes.find(item => String(item.id) === String(classId))?.name || 'بدون شُعبة';

  const handleModeChange = (nextMode) => {
    setEmptyHint('');
    if (nextMode === 'general') {
      onChange(null);
      return;
    }
    if (nextMode === ROLES.CENTER_MANAGER || nextMode === ROLES.GENERAL_SUPERVISOR) {
      onChange({ mode: 'role', role: nextMode });
      return;
    }
    if (nextMode === 'supervisor') {
      if (classSupervisors.length === 0) {
        setEmptyHint('لا يوجد مشرفو شُعب لمعاينتهم.');
        return;
      }
      onChange({ mode: 'supervisor', targetId: classSupervisors[0].id });
      return;
    }
    if (parents.length > 0) {
      onChange({ mode: 'parent', kind: 'account', targetId: parents[0].id });
    } else if (approvedStudents.length > 0) {
      onChange({ mode: 'parent', kind: 'student', targetId: approvedStudents[0].id });
    } else {
      setEmptyHint('لا توجد حسابات أولياء أمور ولا طلاب معتمدون للمعاينة.');
    }
  };

  const handleParentTargetChange = (value) => {
    const separator = value.indexOf(':');
    onChange({ mode: 'parent', kind: value.slice(0, separator), targetId: value.slice(separator + 1) });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="flex items-center gap-1.5 text-xs font-black text-amber-300">
        <Eye className="h-4 w-4" />
        <span>معاينة الواجهة:</span>
      </span>

      <select
        aria-label="نوع المعاينة"
        value={mode}
        onChange={event => handleModeChange(event.target.value)}
        className={selectClass}
      >
        <option value="general">مدير النظام (عرضي العادي)</option>
        <option value={ROLES.CENTER_MANAGER}>مسؤول المركز</option>
        <option value={ROLES.GENERAL_SUPERVISOR}>المشرف العام</option>
        <option value="supervisor">مشرف عادي</option>
        <option value="parent">ولي أمر</option>
      </select>

      {mode === 'supervisor' && (
        <select
          aria-label="اختيار المشرف"
          value={previewConfig.targetId}
          onChange={event => onChange({ mode: 'supervisor', targetId: event.target.value })}
          className={targetSelectClass}
        >
          {classSupervisors.map(item => (
            <option key={item.id} value={item.id}>
              {item.name} — {className(item.assignedClassId)}
            </option>
          ))}
        </select>
      )}

      {mode === 'parent' && (
        <select
          aria-label="اختيار ولي الأمر أو الطالب"
          value={`${previewConfig.kind}:${previewConfig.targetId}`}
          onChange={event => handleParentTargetChange(event.target.value)}
          className={targetSelectClass}
        >
          {parents.length > 0 && (
            <optgroup label="حسابات أولياء الأمور">
              {parents.map(item => (
                <option key={item.id} value={`account:${item.id}`}>
                  {item.name || item.username}
                </option>
              ))}
            </optgroup>
          )}
          {approvedStudents.length > 0 && (
            <optgroup label="أو معاينة كولي أمر طالب">
              {approvedStudents.map(item => (
                <option key={item.id} value={`student:${item.id}`}>
                  {item.name} — {className(item.classId)}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      )}

      {emptyHint && <span className="text-xs font-bold text-amber-200">{emptyHint}</span>}
    </div>
  );
}

function scopeStudentForRole(
  student,
  currentUser,
  isGeneralSupervisor: boolean
) {
  if (isGeneralSupervisor) return student;
  if (currentUser?.role === ROLES.PARENT) {
    const ownIds = (currentUser.studentIds || []).map(String);
    return student.parentRowType === 'child'
      && student.isOwnChild === true
      && ownIds.includes(String(student.id))
      && student.status === 'approved'
      ? { ...student }
      : null;
  }
  if (String(student.classId) !== String(currentUser?.assignedClassId)) return null;
  if (!['approved', 'pending_approval'].includes(student.status)) return null;

  return { ...student };
}

function createInitialRubric() {
  return ALL_WEEK_DAYS.map(day => createDefaultRubricRecord(day));
}

function createDefaultRubricRecord(day) {
  return {
    day,
    attendance: 0,
    recitation: 0,
    prayerFollowup: 0,
    lesson: 0,
    excellence: 0,
    notes: ''
  };
}

function CenterDaysControl({ activeCenterDays, onToggle }) {
  const { termStartDate, onChangeTermStart } = useTerm();
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
      <span className="text-xs font-bold text-slate-700">تحديد أيام الدوام الرسمي للمركز:</span>
      {ALL_WEEK_DAYS.map(day => {
        const isActive = activeCenterDays.includes(day);
        return (
          <button
            key={day}
            type="button"
            onClick={() => onToggle(day)}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
              isActive
                ? 'bg-emerald-800 text-white shadow-xs'
                : 'bg-slate-100 text-slate-500 hover:bg-slate-200'
            }`}
            aria-pressed={isActive}
          >
            {day}
          </button>
        );
      })}
      {onChangeTermStart && (
        <label className="flex w-full flex-wrap items-center gap-2 text-xs font-bold text-slate-700">
          <span>بداية الفصل (أول سبت/أسبوع في الجواز):</span>
          <input type="date" value={termStartDate || ''} onChange={e => onChangeTermStart(e.target.value)} className="rounded-xl border border-slate-200 bg-white px-2 py-1" />
          {!termStartDate && <span className="font-normal text-amber-700">لم يُحدَّد: يُعتبر الأسبوع الحالي هو الأسبوع الأول.</span>}
        </label>
      )}
    </div>
  );
}

function createInitialPassport(sectionCount = 3) {
  const passport = {
    sections: [
      {
        id: 'sec_1',
        title: 'القسم الأول (جزء عم)',
        pages: [
          {
            pageNumber: 1,
            type: 'prayer_tracking',
            prayerData: ALL_WEEK_DAYS.map(day => normalizePrayerRow(null, day))
          },
          {
            pageNumber: 2,
            type: 'supervisor_rubric',
            title: 'تقييم الأسبوع الأول',
            records: createInitialRubric()
          },
          {
            pageNumber: 3,
            type: 'supervisor_rubric',
            title: 'تقييم الأسبوع الثاني',
            records: createInitialRubric()
          }
        ]
      },
      {
        id: 'sec_2',
        title: 'القسم الثاني (جزء تبارك)',
        pages: [
          {
            pageNumber: 4,
            type: 'prayer_tracking',
            prayerData: ALL_WEEK_DAYS.map(day => normalizePrayerRow(null, day))
          },
          {
            pageNumber: 5,
            type: 'supervisor_rubric',
            title: 'تقييم الأسبوع الأول',
            records: createInitialRubric()
          },
          {
            pageNumber: 6,
            type: 'supervisor_rubric',
            title: 'تقييم الأسبوع الثاني',
            records: createInitialRubric()
          }
        ]
      },
      {
        id: 'sec_3',
        title: 'القسم الثالث (جزء قد سمع)',
        pages: [
          {
            pageNumber: 7,
            type: 'prayer_tracking',
            prayerData: ALL_WEEK_DAYS.map(day => normalizePrayerRow(null, day))
          },
          {
            pageNumber: 8,
            type: 'supervisor_rubric',
            title: 'تقييم الأسبوع الأول',
            records: createInitialRubric()
          },
          {
            pageNumber: 9,
            type: 'supervisor_rubric',
            title: 'تقييم الأسبوع الثاني',
            records: createInitialRubric()
          }
        ]
      }
    ]
  };
  const targetCount = Math.max(1, Number(sectionCount) || 3);
  while (passport.sections.length < targetCount) {
    const index = passport.sections.length;
    const previous = passport.sections[index - 1];
    passport.sections.push({
      ...JSON.parse(JSON.stringify(previous)),
      id: `sec_${index + 1}`,
      title: `القسم ${index + 1}`,
      pages: previous.pages.map((page, pageIndex) => ({
        ...JSON.parse(JSON.stringify(page)),
        pageNumber: index * 3 + pageIndex + 1
      }))
    });
  }
  passport.sections = passport.sections.slice(0, targetCount);
  return passport;
}

// ==========================================
// Component: ClassesManagementView
// ==========================================
function ClassesManagementView({ classes, students, currentUser, onAddClass, onUpdateClass, onEditStudent, onDeleteStudent, onDeleteClass, isGeneralSupervisor }) {
  const { canViewPayments } = useAccess();
  const [isOpen, setIsOpen] = useState(false);
  const [editingClass, setEditingClass] = useState(null);
  const visibleClasses = useMemo(
    () => isGeneralSupervisor
      ? classes
      : classes.filter(cls => String(cls.id) === String(currentUser?.assignedClassId)),
    [classes, currentUser?.assignedClassId, isGeneralSupervisor]
  );
  const [selectedClassForView, setSelectedClassForView] = useState(
    isGeneralSupervisor ? classes[0]?.id || null : currentUser?.assignedClassId || null
  );

  useEffect(() => {
    setSelectedClassForView(isGeneralSupervisor ? visibleClasses[0]?.id || null : currentUser?.assignedClassId || null);
  }, [visibleClasses, currentUser?.assignedClassId, isGeneralSupervisor]);

  const [form, setForm] = useState({ name: '', room: '', capacity: 15, level: 'تأسيسي', curriculumJuz: '', sectionsCount: 3 });
  const [editForm, setEditForm] = useState({ name: '', room: '', capacity: 15, level: 'تأسيسي', curriculumJuz: '', sectionsCount: 3 });

  const activeClassStudents = useMemo(() => {
    return students.filter(s => s.classId === selectedClassForView && s.status === 'approved');
  }, [students, selectedClassForView]);

  const handleOpenEdit = (c, e) => {
    e.stopPropagation();
    setEditingClass(c);
    setEditForm({ name: c.name, room: c.room, capacity: c.capacity, level: c.level, curriculumJuz: c.curriculumJuz, sectionsCount: c.sectionsCount });
  };

  const handleSaveEdit = (e) => {
    e.preventDefault();
    if (!editingClass) return;
    onUpdateClass({ ...editingClass, ...editForm, capacity: Number(editForm.capacity), sectionsCount: Number(editForm.sectionsCount) });
    setEditingClass(null);
  };

  const handleSubmitNew = (e) => {
    e.preventDefault();
    onAddClass({ ...form, capacity: Number(form.capacity), sectionsCount: Number(form.sectionsCount) });
    setForm({ name: '', room: '', capacity: 15, level: 'تأسيسي', curriculumJuz: '', sectionsCount: 3 });
    setIsOpen(false);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-4 md:p-6 rounded-3xl border border-slate-200/80 shadow-xs">
        <div>
          <h2 className="text-lg font-black text-slate-900 flex items-center gap-2">
            <Layers className="w-5 h-5 text-emerald-800" />
            <span>إدارة الشُعب والحلقات القرآنية</span>
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            استعراض الشُعب، طاقتها الاستيعابية، وتوزيع الطلاب عليها مع إمكانية تعديلها.
          </p>
        </div>

        {isGeneralSupervisor && (
          <button
            type="button"
            onClick={() => setIsOpen(true)}
            className="px-4 py-2 rounded-2xl bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-xs flex items-center gap-1.5 transition-all shadow-sm"
          >
            <Plus className="w-4 h-4" />
            <span>إنشاء شُعبة جديدة</span>
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {visibleClasses.map((cls) => {
          const classStudents = students.filter(s => s.classId === cls.id && s.status === 'approved');
          const isSelected = selectedClassForView === cls.id;
          const isFull = classStudents.length >= cls.capacity;

          return (
            <div
              key={cls.id}
              onClick={() => setSelectedClassForView(cls.id)}
              className={`p-4 md:p-6 rounded-3xl border cursor-pointer transition-all ${
                isSelected
                  ? 'bg-emerald-50/50 border-emerald-500 ring-2 ring-emerald-500/20 shadow-md'
                  : 'bg-white border-slate-200 hover:border-emerald-300 hover:shadow-xs'
              }`}
            >
              <div className="flex items-start justify-between">
                <div>
                  <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700">
                    {cls.level}
                  </span>
                  <h3 className="text-base font-black text-slate-900 mt-2">{cls.name}</h3>
                  <p className="text-xs text-slate-500 font-mono mt-0.5">{cls.room}</p>
                </div>

                {isGeneralSupervisor && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={(e) => handleOpenEdit(cls, e)}
                      className="p-1.5 rounded-xl text-slate-400 hover:text-emerald-800 hover:bg-slate-100 transition-colors"
                      title="تعديل بيانات الشعبة"
                    >
                      <Edit2 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteClass(cls);
                      }}
                      className="p-1.5 rounded-xl text-slate-400 hover:text-rose-700 hover:bg-rose-50 transition-colors"
                      title="نقل الشعبة إلى سلة المهملات"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>

              <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs">
                <span className="text-slate-500">الطاقة الاستيعابية:</span>
                <span className={`font-bold font-mono ${isFull ? 'text-rose-600' : 'text-slate-700'}`}>
                  {classStudents.length} / {cls.capacity} طالب
                </span>
              </div>
              <p className="text-[11px] text-emerald-800 font-bold mt-2">المنهج: {cls.curriculumJuz || 'غير محدد'} · الأقسام: {cls.sectionsCount}</p>
            </div>
          );
        })}
      </div>

      {selectedClassForView && (
        <div className="bg-white rounded-3xl border border-slate-200 overflow-hidden shadow-xs">
          <div className="p-4 border-b border-slate-100 bg-slate-50/50 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-emerald-800" />
              <h3 className="text-sm font-black text-slate-900">
                طلاب: {classes.find(c => c.id === selectedClassForView)?.name} ({activeClassStudents.length})
              </h3>
            </div>
          </div>

          <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch">
            <table data-stack data-stack-title="1" data-stack-wide={canViewPayments ? '5' : '4'} className="w-full text-right text-xs rt-grid">
              <thead className="bg-slate-100/80 text-slate-600 font-bold">
                <tr>
                  <th className="py-2.5 px-3">#</th>
                  <th className="py-2.5 px-3">اسم الطالب</th>
                  <th className="py-2.5 px-3 text-center">أجزاء الحفظ</th>
                  <th className="py-2.5 px-3 text-center">رقم ولي الأمر</th>
                  {canViewPayments && <th className="py-2.5 px-3 text-center">حالة الرسوم</th>}
                  {isGeneralSupervisor && <th className="py-2.5 px-3 text-center">الإجراء</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {activeClassStudents.map((st, idx) => (
                  <tr key={st.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-2.5 px-3 font-mono text-slate-400">{idx + 1}</td>
                    <td className="py-2.5 px-3 font-bold text-slate-900">{st.name}</td>
                    <td className="py-2.5 px-3 text-center font-bold text-emerald-800">{st.juzMemorized} أجزاء</td>
                    <td className="py-2.5 px-3 text-center font-mono text-slate-700">{st.guardianPhone}</td>
                    {canViewPayments && <td className="py-2.5 px-3 text-center">
                      {st.tuitionPaid ? (
                        <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-900 text-[10px] font-bold">
                          مسدد (15 د.أ) ✓
                        </span>
                      ) : (
                        <span className="px-2.5 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[10px] font-bold">
                          غير مسدد
                        </span>
                      )}
                    </td>}
                    {isGeneralSupervisor && <td className="py-2.5 px-3 text-center">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onEditStudent(st)}
                          className="px-2 py-1 rounded-xl bg-slate-100 hover:bg-emerald-50 text-slate-700 hover:text-emerald-800 border border-slate-200 transition-all text-[11px] font-bold inline-flex items-center gap-1"
                        >
                          <Edit2 className="w-3 h-3" />
                          <span>تعديل</span>
                        </button>
                        {isGeneralSupervisor && (
                          <button
                            type="button"
                            onClick={() => onDeleteStudent(st)}
                            className="p-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 transition-all"
                            title="حذف الطالب وإرساله لسلة المهملات"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>}
                  </tr>
                ))}
                {activeClassStudents.length === 0 && (
                  <tr>
                    <td colSpan={4 + (isGeneralSupervisor ? 1 : 0) + (canViewPayments ? 1 : 0)} className="py-8 text-center text-slate-400">
                      لا يوجد طلاب مقيدين في هذه الشُعبة حالياً.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {editingClass && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-3xl max-w-md w-full p-4 md:p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b pb-3 border-slate-100">
              <h3 className="font-black text-slate-900 text-sm">تعديل بيانات الشُعبة</h3>
              <button type="button" onClick={() => setEditingClass(null)} className="p-1 text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveEdit} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-600 font-bold mb-1">اسم الشُعبة</label>
                <input
                  type="text"
                  required
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  className="w-full px-3 py-2 border rounded-xl"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-600 font-bold mb-1">القاعة / الرقم</label>
                  <input
                    type="text"
                    required
                    value={editForm.room}
                    onChange={(e) => setEditForm({ ...editForm, room: e.target.value })}
                    className="w-full px-3 py-2 border rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 font-bold mb-1">السعة القصوى</label>
                  <input
                    type="number"
                    min="1"
                    max="50"
                    required
                    value={editForm.capacity}
                    onChange={(e) => setEditForm({ ...editForm, capacity: Number(e.target.value) })}
                    className="w-full px-3 py-2 border rounded-xl"
                  />
                </div>
              </div>
              <div>
                <label className="block text-slate-600 font-bold mb-1">المستوى التعليمي</label>
                <select
                  value={editForm.level}
                  onChange={(e) => setEditForm({ ...editForm, level: e.target.value })}
                  className="w-full px-3 py-2 border rounded-xl bg-white"
                >
                  <option value="تأسيسي">تأسيسي</option>
                  <option value="متوسط">متوسط</option>
                  <option value="متقدم">متقدم</option>
                  <option value="إجازة وسند">إجازة وسند</option>
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingClass(null)}
                  className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 font-bold"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-emerald-800 text-white hover:bg-emerald-900 font-bold"
                >
                  حفظ التعديلات
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {isOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-3xl max-w-md w-full p-4 md:p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b pb-3 border-slate-100">
              <h3 className="font-black text-slate-900 text-sm">إنشاء حلقة / شُعبة جديدة</h3>
              <button type="button" onClick={() => setIsOpen(false)} className="p-1 text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSubmitNew} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-600 font-bold mb-1">اسم الشُعبة</label>
                <input
                  type="text"
                  required
                  placeholder="مثال: شعبة الإمام الكسائي"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="w-full px-3 py-2 border rounded-xl"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-600 font-bold mb-1">القاعة / الرقم</label>
                  <input
                    type="text"
                    required
                    placeholder="قاعة 104"
                    value={form.room}
                    onChange={(e) => setForm({ ...form, room: e.target.value })}
                    className="w-full px-3 py-2 border rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 font-bold mb-1">السعة (عدد الطلاب)</label>
                  <input
                    type="number"
                    min="1"
                    max="50"
                    required
                    value={form.capacity}
                    onChange={(e) => setForm({ ...form, capacity: Number(e.target.value) })}
                    className="w-full px-3 py-2 border rounded-xl"
                  />
                </div>
              </div>
              <div>
                <label className="block text-slate-600 font-bold mb-1">المستوى</label>
                <select
                  value={form.level}
                  onChange={(e) => setForm({ ...form, level: e.target.value })}
                  className="w-full px-3 py-2 border rounded-xl bg-white"
                >
                  <option value="تأسيسي">تأسيسي</option>
                  <option value="متوسط">متوسط</option>
                  <option value="متقدم">متقدم</option>
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 font-bold"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-emerald-800 text-white hover:bg-emerald-900 font-bold"
                >
                  إنشاء
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

// ==========================================
// Component: SupervisorsManagementView
// ==========================================
function SupervisorsManagementView({
  supervisors,
  classes,
  shifts,
  onAddSupervisor,
  onUpdateSupervisor,
  onDeleteSupervisor,
  onApproveShift,
  onUpdateShift
}) {
  const { assignableRoles, canManageRole, canDeleteSupervisor } = useAccess();
  const [activeSubTab, setActiveSubTab] = useState('list');
  const [isAddSupervisorOpen, setIsAddSupervisorOpen] = useState(false);
  const [editingSupervisor, setEditingSupervisor] = useState(null);
  const [editingShift, setEditingShift] = useState(null);

  const [supForm, setSupForm] = useState({
    name: '',
    username: '',
    password: '',
    showPassword: false,
    role: ROLES.CLASS_SUPERVISOR,
    assignedClassId: classes[0]?.id || '',
    phone: '',
    nationalId: '',
    qualification: '',
    specialty: ''
  });

  const [editSupForm, setEditSupForm] = useState({
    name: '',
    role: ROLES.CLASS_SUPERVISOR,
    assignedClassId: '',
    phone: '',
    nationalId: '',
    qualification: '',
    specialty: ''
  });

  const [shiftEditForm, setShiftEditForm] = useState({
    date: '',
    startTime: '',
    endTime: '',
    approved: true
  });

  const handleOpenEditSupervisor = (sup) => {
    setEditingSupervisor(sup);
    setEditSupForm({
      name: sup.name,
      role: sup.role,
      assignedClassId: sup.assignedClassId || '',
      phone: sup.phone || '',
      nationalId: sup.nationalId || '',
      qualification: sup.qualification || '',
      specialty: sup.specialty || ''
    });
  };

  const handleSaveEditSupervisor = (e) => {
    e.preventDefault();
    if (!editingSupervisor) return;
    onUpdateSupervisor({
      ...editingSupervisor,
      ...editSupForm,
      roleTitle: editSupForm.role === editingSupervisor.role ? editingSupervisor.roleTitle : getDefaultRoleTitle(editSupForm.role)
    });
    setEditingSupervisor(null);
  };

  const handleCreateSupervisor = async (e) => {
    e.preventDefault();
    const created = await onAddSupervisor({
      ...supForm,
      roleTitle: getDefaultRoleTitle(supForm.role),
      hireDate: new Date().toISOString().split('T')[0]
    });
    if (created) {
      setIsAddSupervisorOpen(false);
      setSupForm({
        name: '',
        username: '',
        password: '',
        showPassword: false,
        role: ROLES.CLASS_SUPERVISOR,
        assignedClassId: classes[0]?.id || '',
        phone: '',
        nationalId: '',
        qualification: '',
        specialty: ''
      });
    }
  };

  const handleOpenEditShift = (shift) => {
    setEditingShift(shift);
    setShiftEditForm({
      date: shift.date,
      startTime: shift.startTime,
      endTime: shift.endTime || '',
      approved: shift.approved
    });
  };

  const handleSaveEditShift = (e) => {
    e.preventDefault();
    if (!editingShift) return;
    onUpdateShift({
      ...editingShift,
      date: shiftEditForm.date,
      startTime: shiftEditForm.startTime,
      endTime: shiftEditForm.endTime,
      approved: shiftEditForm.approved
    });
    setEditingShift(null);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-4 md:p-6 rounded-3xl border border-slate-200/80 shadow-xs">
        <div>
          <h2 className="text-lg font-black text-slate-900 flex items-center gap-2">
            <Shield className="w-5 h-5 text-emerald-800" />
            <span>شؤون المشرفين ودوام الكادر التعليمي</span>
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            إدارة بيانات المشرفين ومراجعة سجلات الدوام واعتمادها إدارياً.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex p-1 bg-slate-100 rounded-2xl border border-slate-200">
            <button
              type="button"
              onClick={() => setActiveSubTab('list')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                activeSubTab === 'list' ? 'bg-white text-emerald-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              قائمة الكادر ({supervisors.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveSubTab('shifts')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                activeSubTab === 'shifts' ? 'bg-white text-emerald-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              سجلات الدوام الفعلي ({shifts.length})
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setSupForm(prev => ({
                ...prev,
                assignedClassId: classes[classes.length - 1]?.id || prev.assignedClassId || ''
              }));
              setIsAddSupervisorOpen(true);
            }}
            className="px-3.5 py-1.5 rounded-2xl bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-xs flex items-center gap-1.5 transition-all shadow-sm"
          >
            <UserPlus className="w-4 h-4" />
            <span>إضافة مشرف جديد</span>
          </button>
        </div>
      </div>

      {activeSubTab === 'list' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {supervisors.map((sup) => (
            <div key={sup.id} className="bg-white p-4 md:p-6 rounded-3xl border border-slate-200 shadow-xs space-y-3">
              <div className="flex items-center justify-between">
                <span
                  className={`px-2.5 py-1 rounded-full text-[10px] font-bold ${
                    isManagementRole(sup.role) ? 'bg-amber-100 text-amber-950' : 'bg-emerald-100 text-emerald-900'
                  }`}
                >
                  {sup.roleTitle}
                </span>
                <div className="flex items-center gap-1.5">
                  {canManageRole(sup.role) && (
<button
                    type="button"
                    onClick={() => handleOpenEditSupervisor(sup)}
                    className="p-1 rounded-lg text-slate-400 hover:text-emerald-800 hover:bg-slate-100 transition-colors"
                    title="تعديل بيانات المشرف"
                  >
                    <Edit2 className="w-3.5 h-3.5" />
                  </button>
)}
                  {!canDeleteSupervisor(sup) ? (
                    <span
                      className="p-1 rounded-lg text-slate-300 cursor-not-allowed"
                      title="حساب إداري محمي. غيّر دوره أولاً ثم احذفه."
                      aria-label="حساب إداري محمي. غيّر دوره أولاً ثم احذفه."
                    >
                      <Shield className="w-3.5 h-3.5" />
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onDeleteSupervisor(sup)}
                      className="p-1 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                      title="نقل المشرف لسلة المهملات"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div>
                <h3 className="text-base font-black text-slate-900">{sup.name}</h3>
                <p className="text-xs text-slate-500 font-mono mt-0.5">{sup.phone || 'لا يوجد هاتف'}</p>
              </div>

              <div className="bg-slate-50 p-2.5 rounded-2xl text-[11px] text-slate-600 space-y-1">
                <div>
                  <span className="text-slate-400">التخصص: </span>
                  <span className="font-bold">{sup.specialty || 'توجيه قرآني'}</span>
                </div>
                <div>
                  <span className="text-slate-400">المؤهل: </span>
                  <span>{sup.qualification || 'سند متصل'}</span>
                </div>
                {sup.assignedClassId && (
                  <div>
                    <span className="text-slate-400">الشعبة المسندة: </span>
                    <span className="font-bold text-emerald-800">
                      {classes.find(c => c.id === sup.assignedClassId)?.name}
                    </span>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {activeSubTab === 'shifts' && (
        <div className="bg-white rounded-3xl border border-slate-200 overflow-hidden shadow-xs">
          <div className="p-4 border-b border-slate-100 bg-slate-50/50 flex items-center justify-between">
            <h3 className="text-xs font-black text-slate-900">سجلات الحضور والانصراف للكادر</h3>
          </div>
          <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch">
            <table data-stack data-stack-title="0" data-stack-wide="6" className="w-full text-right text-xs rt-grid">
              <thead className="bg-slate-100/80 text-slate-600 font-bold">
                <tr>
                  <th className="py-2.5 px-3">المشرف</th>
                  <th className="py-2.5 px-3 text-center">التاريخ</th>
                  <th className="py-2.5 px-3 text-center">وقت الحضور</th>
                  <th className="py-2.5 px-3 text-center">وقت الانصراف</th>
                  <th className="py-2.5 px-3 text-center">المدة</th>
                  <th className="py-2.5 px-3 text-center">حالة الاعتماد</th>
                  <th className="py-2.5 px-3 text-center">الإجراء</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shifts.map((sh) => (
                  <tr key={sh.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-2.5 px-3 font-bold text-slate-900">{sh.supervisorName}</td>
                    <td className="py-2.5 px-3 text-center font-mono">{sh.date}</td>
                    <td className="py-2.5 px-3 text-center font-mono text-emerald-800 font-bold">{sh.startTime}</td>
                    <td className="py-2.5 px-3 text-center font-mono text-slate-600">{sh.endTime || 'دوام جارٍ...'}</td>
                    <td className="py-2.5 px-3 text-center font-mono font-bold">{sh.durationMinutes ? `${sh.durationMinutes} دقيقة` : '-'}</td>
                    <td className="py-2.5 px-3 text-center">
                      {sh.approved ? (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 text-[10px] font-bold">
                          معتمد إدارياً ✓
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-950 text-[10px] font-bold">
                          بانتظار الاعتماد
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <div className="flex items-center justify-center gap-1.5">
                        {!sh.approved && (
                          <button
                            type="button"
                            onClick={() => onApproveShift(sh.id)}
                            className="px-2.5 py-1 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[11px] font-bold border border-emerald-300"
                          >
                            اعتماد ✓
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleOpenEditShift(sh)}
                          className="p-1 rounded-lg text-slate-400 hover:text-emerald-800 hover:bg-slate-100"
                          title="تعديل سجل الدوام"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {editingShift && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-3xl max-w-sm w-full p-4 md:p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b pb-3 border-slate-100">
              <h3 className="font-black text-slate-900 text-sm">تعديل سجل الدوام</h3>
              <button type="button" onClick={() => setEditingShift(null)} className="p-1 text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveEditShift} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-600 font-bold mb-1">التاريخ</label>
                <input
                  type="date"
                  required
                  value={shiftEditForm.date}
                  onChange={(e) => setShiftEditForm({ ...shiftEditForm, date: e.target.value })}
                  className="w-full px-3 py-2 border rounded-xl"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-600 font-bold mb-1">وقت الحضور</label>
                  <input
                    type="time"
                    required
                    value={shiftEditForm.startTime}
                    onChange={(e) => setShiftEditForm({ ...shiftEditForm, startTime: e.target.value })}
                    className="w-full px-3 py-2 border rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 font-bold mb-1">وقت الانصراف</label>
                  <input
                    type="time"
                    value={shiftEditForm.endTime}
                    onChange={(e) => setShiftEditForm({ ...shiftEditForm, endTime: e.target.value })}
                    className="w-full px-3 py-2 border rounded-xl"
                  />
                </div>
              </div>
              <label className="flex items-center gap-2 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={shiftEditForm.approved}
                  onChange={(e) => setShiftEditForm({ ...shiftEditForm, approved: e.target.checked })}
                  className="rounded text-emerald-800"
                />
                <span className="font-bold text-slate-700">اعتماد هذا الدوام إدارياً</span>
              </label>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingShift(null)}
                  className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 font-bold"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-emerald-800 text-white hover:bg-emerald-900 font-bold"
                >
                  حفظ السجل
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editingSupervisor && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-3xl max-w-md w-full p-4 md:p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b pb-3 border-slate-100">
              <h3 className="font-black text-slate-900 text-sm">تعديل بيانات المشرف</h3>
              <button type="button" onClick={() => setEditingSupervisor(null)} className="p-1 text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveEditSupervisor} className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-600 font-bold mb-1">الاسم الرباعي</label>
                <input
                  type="text"
                  required
                  value={editSupForm.name}
                  onChange={(e) => setEditSupForm({ ...editSupForm, name: e.target.value })}
                  className="w-full px-3 py-2 border rounded-xl"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-600 font-bold mb-1">رقم الهاتف</label>
                  <input
                    type="tel"
                    required
                    value={editSupForm.phone}
                    onChange={(e) => setEditSupForm({ ...editSupForm, phone: e.target.value })}
                    className="w-full px-3 py-2 border rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 font-bold mb-1">الرقم الوطني</label>
                  <input
                    type="text"
                    value={editSupForm.nationalId}
                    onChange={(e) => setEditSupForm({ ...editSupForm, nationalId: e.target.value })}
                    className="w-full px-3 py-2 border rounded-xl"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-600 font-bold mb-1">الدور الإداري</label>
                  <select
                    value={editSupForm.role}
                    onChange={(e) => setEditSupForm({ ...editSupForm, role: e.target.value })}
                    className="w-full px-3 py-2 border rounded-xl bg-white"
                  >
                    {[...new Set([...assignableRoles, editSupForm.role])].map(roleValue => (
                      <option key={roleValue} value={roleValue}>{ROLE_LABELS[normalizeRole(roleValue)] || roleValue}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-600 font-bold mb-1">الشعبة المسندة</label>
                  <select
                    value={editSupForm.assignedClassId}
                    onChange={(e) => setEditSupForm({ ...editSupForm, assignedClassId: e.target.value })}
                    className="w-full px-3 py-2 border rounded-xl bg-white"
                  >
                    <option value="">(بدون إسناد)</option>
                    {classes.map(c => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-slate-600 font-bold mb-1">المؤهل والتخصص</label>
                <input
                  type="text"
                  value={editSupForm.qualification}
                  onChange={(e) => setEditSupForm({ ...editSupForm, qualification: e.target.value })}
                  className="w-full px-3 py-2 border rounded-xl"
                  placeholder="المؤهل الشرعي"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingSupervisor(null)}
                  className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 font-bold"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-emerald-800 text-white hover:bg-emerald-900 font-bold"
                >
                  حفظ التعديلات
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {isAddSupervisorOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-3xl max-w-md w-full p-4 md:p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b pb-3 border-slate-100">
              <h3 className="font-black text-slate-900 text-sm">إضافة مشرف جديد للكادر</h3>
              <button type="button" onClick={() => setIsAddSupervisorOpen(false)} className="p-1 text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateSupervisor} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-600 font-bold mb-1">اسم المستخدم للدخول</label>
                  <input
                    type="text"
                    required
                    title="استخدم أحرفاً إنجليزية وأرقاماً و . _ - فقط"
                    placeholder="omar.kurd"
                    value={supForm.username}
                    onChange={(e) => setSupForm({
                      ...supForm,
                      username: e.target.value.toLowerCase().replace(/[^a-z0-9_.-]/g, '')
                    })}
                    className="w-full px-3 py-2 border rounded-xl text-left"
                    dir="ltr"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 font-bold mb-1">كلمة المرور للدخول</label>
                  <div className="relative">
                    <input
                      type={supForm.showPassword ? 'text' : 'password'}
                      required
                      minLength="8"
                      value={supForm.password}
                      onChange={(e) => setSupForm({ ...supForm, password: e.target.value })}
                      className="w-full px-3 py-2 pl-10 border rounded-xl text-left"
                      dir="ltr"
                    />
                    <button
                      type="button"
                      onClick={() => setSupForm({ ...supForm, showPassword: !supForm.showPassword })}
                      className="absolute left-0 top-0 min-h-10 min-w-10 text-slate-500"
                      aria-label={supForm.showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                    >
                      {supForm.showPassword
                        ? <EyeOff className="mx-auto w-4 h-4" />
                        : <Eye className="mx-auto w-4 h-4" />}
                    </button>
                  </div>
                </div>
              </div>
              <div>
                <label className="block text-slate-600 font-bold mb-1">الاسم الرباعي</label>
                <input
                  type="text"
                  required
                  placeholder="الاسم الكامل"
                  value={supForm.name}
                  onChange={(e) => setSupForm({ ...supForm, name: e.target.value })}
                  className="w-full px-3 py-2 border rounded-xl"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-600 font-bold mb-1">رقم الهاتف</label>
                  <input
                    type="tel"
                    required
                    placeholder="07xxxxxxxx"
                    value={supForm.phone}
                    onChange={(e) => setSupForm({ ...supForm, phone: e.target.value })}
                    className="w-full px-3 py-2 border rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 font-bold mb-1">الرقم الوطني</label>
                  <input
                    type="text"
                    placeholder="الرقم الوطني"
                    value={supForm.nationalId}
                    onChange={(e) => setSupForm({ ...supForm, nationalId: e.target.value })}
                    className="w-full px-3 py-2 border rounded-xl"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-600 font-bold mb-1">الصفة الإدارية</label>
                  <select
                    value={supForm.role}
                    onChange={(e) => setSupForm({ ...supForm, role: e.target.value })}
                    className="w-full px-3 py-2 border rounded-xl bg-white"
                  >
                    {assignableRoles.map(roleValue => (
                      <option key={roleValue} value={roleValue}>{ROLE_LABELS[roleValue]}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-600 font-bold mb-1">الشعبة المسندة</label>
                  <select
                    value={supForm.assignedClassId}
                    onChange={(e) => setSupForm({ ...supForm, assignedClassId: e.target.value })}
                    className="w-full px-3 py-2 border rounded-xl bg-white"
                  >
                    <option value="">(بدون إسناد)</option>
                    {classes.map(c => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-600 font-bold mb-1">المؤهل الشرعي</label>
                  <input
                    type="text"
                    required
                    placeholder="بكالوريوس شريعة أو إجازة قرآنية"
                    value={supForm.qualification}
                    onChange={(e) => setSupForm({ ...supForm, qualification: e.target.value })}
                    className="w-full px-3 py-2 border rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 font-bold mb-1">التخصص</label>
                  <input
                    type="text"
                    required
                    placeholder="التجويد والتلقين"
                    value={supForm.specialty}
                    onChange={(e) => setSupForm({ ...supForm, specialty: e.target.value })}
                    className="w-full px-3 py-2 border rounded-xl"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsAddSupervisorOpen(false)}
                  className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 font-bold"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-emerald-800 text-white hover:bg-emerald-900 font-bold"
                >
                  إضافة المشرف
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

// ==========================================
// Component: StudentEditModal
// ==========================================
function StudentEditModal({ student, classes, onClose, onSave }) {
  const [name, setName] = useState(student.name);
  const [classId, setClassId] = useState(student.classId);
  const [juzMemorized, setJuzMemorized] = useState(student.juzMemorized);
  const [guardianPhone, setGuardianPhone] = useState(student.guardianPhone);

  const handleSubmit = (e) => {
    e.preventDefault();
    onSave({
      ...student,
      name,
      classId,
      juzMemorized: Number(juzMemorized),
      guardianPhone
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-3xl max-w-md w-full p-4 md:p-6 shadow-2xl border border-slate-200 space-y-4">
        <div className="flex items-center justify-between border-b pb-3 border-slate-100">
          <h3 className="font-black text-slate-900 text-sm">تعديل بيانات الطالب</h3>
          <button type="button" onClick={onClose} className="p-1 text-slate-400 hover:text-slate-600">
            <X className="w-5 h-5" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="space-y-3 text-xs">
          <div>
            <label className="block text-slate-600 font-bold mb-1">اسم الطالب الرباعي</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 border rounded-xl"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-600 font-bold mb-1">الشُعبة</label>
              <select
                value={classId}
                onChange={(e) => setClassId(e.target.value)}
                className="w-full px-3 py-2 border rounded-xl bg-white"
              >
                {classes.map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-slate-600 font-bold mb-1">الأجزاء المحفوظة</label>
              <input
                type="number"
                min="0"
                max="30"
                required
                value={juzMemorized}
                onChange={(e) => setJuzMemorized(e.target.value)}
                className="w-full px-3 py-2 border rounded-xl"
              />
            </div>
          </div>
          <div>
            <label className="block text-slate-600 font-bold mb-1">هاتف ولي الأمر</label>
            <input
              type="tel"
              required
              value={guardianPhone}
              onChange={(e) => setGuardianPhone(e.target.value)}
              className="w-full px-3 py-2 border rounded-xl"
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 font-bold"
            >
              إلغاء
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-emerald-800 text-white hover:bg-emerald-900 font-bold"
            >
              حفظ التعديلات
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ==========================================
// Component: StudentEnrollModal
// ==========================================
function StudentEnrollModal({ classes, currentUser, onClose, onEnroll }) {
  const isGeneral = isManagementRole(currentUser?.role);
  const defaultClass = isGeneral ? classes[0]?.id : (currentUser?.assignedClassId || classes[0]?.id);

  const [name, setName] = useState('');
  const [classId, setClassId] = useState(defaultClass);
  const [juzMemorized, setJuzMemorized] = useState(1);
  const [guardianPhone, setGuardianPhone] = useState('');
  const [formError, setFormError] = useState('');

  useEffect(() => {
    if (!isGeneral) {
      setClassId(currentUser?.assignedClassId || '');
    }
  }, [isGeneral, currentUser?.assignedClassId]);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!isGeneral && !currentUser?.assignedClassId) {
      setFormError('لم يتم إسناد شُعبة لحسابك بعد، يرجى مراجعة المشرف العام');
      return;
    }
    setFormError('');
    onEnroll({
      name,
      classId: isGeneral ? classId : currentUser.assignedClassId,
      juzMemorized: Number(juzMemorized),
      guardianPhone
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-3xl max-w-md w-full p-4 md:p-6 shadow-2xl border border-slate-200 space-y-4">
        <div className="flex items-center justify-between border-b pb-3 border-slate-100">
          <h3 className="font-black text-slate-900 text-sm">تسجيل طالب جديد</h3>
          <button type="button" onClick={onClose} className="p-1 text-slate-400 hover:text-slate-600">
            <X className="w-5 h-5" />
          </button>
        </div>

        {!isGeneral && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3 text-xs text-amber-900">
            <p className="font-bold">تنبيه لمشرف الشُعبة:</p>
            <p className="text-[11px] mt-0.5">
              سيتم إدراج الطالب بحالة "بانتظار اعتماد المشرف العام"، ولن يُنشأ له دفتر جواز سفر حتى يتم اعتماده رسمياً.
            </p>
          </div>
        )}
        {formError && (
          <div className="bg-rose-50 border border-rose-200 rounded-2xl p-3 text-xs text-rose-800 font-bold">
            {formError}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3 text-xs">
          <div>
            <label className="block text-slate-600 font-bold mb-1">اسم الطالب الرباعي</label>
            <input
              type="text"
              required
              placeholder="مثال: عبد الله أحمد حسن"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 border rounded-xl"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-600 font-bold mb-1">الشُعبة</label>
              <select
                disabled={!isGeneral}
                value={classId}
                onChange={(e) => setClassId(e.target.value)}
                className="w-full px-3 py-2 border rounded-xl bg-white disabled:bg-slate-100"
              >
                {classes.map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-slate-600 font-bold mb-1">الأجزاء المحفوظة</label>
              <input
                type="number"
                min="0"
                max="30"
                required
                value={juzMemorized}
                onChange={(e) => setJuzMemorized(e.target.value)}
                className="w-full px-3 py-2 border rounded-xl"
              />
            </div>
          </div>
          <div>
            <label className="block text-slate-600 font-bold mb-1">رقم هاتف ولي الأمر</label>
            <input
              type="tel"
              required
              placeholder="07xxxxxxxx"
              value={guardianPhone}
              onChange={(e) => setGuardianPhone(e.target.value)}
              className="w-full px-3 py-2 border rounded-xl"
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 font-bold"
            >
              إلغاء
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-emerald-800 text-white hover:bg-emerald-900 font-bold"
            >
              تسجيل الطالب
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ==========================================
// Component: StudentPassportView (Fixed Indexing & Rubric Update)
// ==========================================
function StudentPassportView({
  students,
  classes,
  currentUser,
  activeStudentId,
  onSelectStudent,
  onUpdatePassport,
  isGeneralSupervisor,
  isParent = false,
  activeCenterDays,
  onToggleCenterDay
}) {
  const { canViewPayments } = useAccess();
  const { termStartDate } = useTerm();
  const termAnchor = useMemo(() => getTermAnchor(termStartDate), [termStartDate]);
  const todayISO = toISODate();
  const todayWeek = weekIndexOf(new Date(), termAnchor);
  // Multi-class filter state
  const userSettings = useUserSettings();
  const [selectedClassIds, setSelectedClassIds] = useState(
    isParent ? ['all']
      : isGeneralSupervisor ? getDefaultClassFilter(userSettings.defaultClassId, classes)
        : (currentUser?.assignedClassId ? [currentUser.assignedClassId] : [])
  );

  // Sync class filter if role or the personal default section changes
  useEffect(() => {
    if (isParent) {
      setSelectedClassIds(['all']);
    } else if (isGeneralSupervisor) {
      setSelectedClassIds(getDefaultClassFilter(userSettings.defaultClassId, classes));
    } else {
      setSelectedClassIds(currentUser?.assignedClassId ? [currentUser.assignedClassId] : []);
    }
  }, [isGeneralSupervisor, currentUser?.assignedClassId, userSettings.defaultClassId]);

  const toggleClassFilter = (classId) => {
    if (classId === 'all') {
      setSelectedClassIds(['all']);
      return;
    }
    let updated = selectedClassIds.filter(id => id !== 'all');
    if (updated.includes(classId)) {
      updated = updated.filter(id => id !== classId);
      if (updated.length === 0) updated = ['all'];
    } else {
      updated.push(classId);
    }
    setSelectedClassIds(updated);
  };

  const eligibleStudents = useMemo(() => {
    const ownStudentIds = new Set((currentUser?.studentIds || []).map(String));
    const visibleStudents = students.filter(s => (
      ['approved', 'pending_approval'].includes(s.status)
      && (!isParent || (
        s.parentRowType === 'child'
        && s.isOwnChild === true
        && ownStudentIds.has(String(s.id))
      ))
    ));
    if (selectedClassIds.includes('all')) {
      return isGeneralSupervisor || isParent
        ? visibleStudents
        : visibleStudents.filter(s => String(s.classId) === String(currentUser?.assignedClassId));
    }
    return visibleStudents.filter(s => selectedClassIds.some(id => String(id) === String(s.classId)));
  }, [students, selectedClassIds, isGeneralSupervisor, currentUser]);

  const activeStudent = useMemo(() => {
    const approvedStudents = eligibleStudents.filter(s => s.status === 'approved' && s.passport);
    const found = approvedStudents.find(s => String(s.id) === String(activeStudentId));
    return found || approvedStudents[0] || null;
  }, [eligibleStudents, activeStudentId]);

  const [activeGlobalPageIndex, setActiveGlobalPageIndex] = useState(0);

  useEffect(() => {
    setActiveGlobalPageIndex(0);
  }, [activeStudent?.id]);

  // Accurate flatten mapping containing both sectionIndex and pageIndexInSec
  const flatPages = useMemo(() => {
    if (!activeStudent?.passport?.sections) return [];
    const list = [];
    activeStudent.passport.sections.forEach((sec, secIdx) => {
      sec.pages.forEach((p, pIdx) => {
        list.push({
          sectionIndex: secIdx,
          pageIndexInSec: pIdx,
          sectionTitle: sec.title,
          pageNumber: (secIdx * 3) + (pIdx + 1),
          type: p.type,
          pageData: p
        });
      });
    });
    return list;
  }, [activeStudent]);

  const currentPage = flatPages[activeGlobalPageIndex] || flatPages[0];
  const currentPageWeek = useMemo(() => {
    if (!currentPage || !activeStudent) return 0;
    if (currentPage.type !== 'supervisor_rubric') return prayerPageWeek(currentPage.sectionIndex, todayWeek);
    const rubricPages = activeStudent.passport.sections[currentPage.sectionIndex].pages.filter(p => p.type === 'supervisor_rubric');
    return currentPage.sectionIndex * 2 + Math.max(0, rubricPages.indexOf(currentPage.pageData));
  }, [currentPage, activeStudent, todayWeek]);
  const displayedRubricRecords = useMemo(() => {
    if (currentPage?.type !== 'supervisor_rubric') return [];
    const recordsByDay = new Map((currentPage.pageData.records || []).map(record => [record.day, record]));
    return activeCenterDays.map(day => {
      const date = sheetDate(termAnchor, currentPageWeek, day);
      return { ...(recordsByDay.get(day) || createDefaultRubricRecord(day)), date, isFuture: date > todayISO };
    });
  }, [currentPage, activeCenterDays, termAnchor, currentPageWeek, todayISO]);

  // parent's prayer count for a rubric day / supervisor's prayer score for a prayer-sheet day (the two-way link)
  const parentPrayerCountFor = (day) => {
    if (!activeStudent || currentPage?.type !== 'supervisor_rubric') return null;
    const prayerPage = (activeStudent.passport.sections[currentPage.sectionIndex]?.pages || []).find(p => p.type === 'prayer_tracking');
    if (!prayerPage || prayerPageWeek(currentPage.sectionIndex, todayWeek) !== currentPageWeek) return null;
    const row = (prayerPage.prayerData || []).find(r => r.day === day);
    return row ? PRAYERS_LIST.filter(p => [1, 2].includes(Number(row[p.key]))).length : null;
  };
  const supervisorPrayerScoreFor = (day) => {
    if (!activeStudent || currentPage?.type !== 'prayer_tracking') return null;
    const target = locateRubricPage(activeStudent.passport, termAnchor, sheetDate(termAnchor, currentPageWeek, day));
    const record = target?.page?.records?.find(r => r.day === day);
    return record && Number(record.prayerFollowup) > 0 ? Number(record.prayerFollowup) : null;
  };

  const handleNextPage = () => {
    if (activeGlobalPageIndex < flatPages.length - 1) {
      setActiveGlobalPageIndex(prev => prev + 1);
    }
  };

  const handlePrevPage = () => {
    if (activeGlobalPageIndex > 0) {
      setActiveGlobalPageIndex(prev => prev - 1);
    }
  };

  const handlePrayerChange = (dayIdx, prayerKey, val) => {
    if (!activeStudent || !currentPage) return;
    const newPassport = JSON.parse(JSON.stringify(activeStudent.passport));
    const page = newPassport.sections[currentPage.sectionIndex]?.pages[currentPage.pageIndexInSec];
    if (page?.prayerData) {
      page.prayerData[dayIdx][prayerKey] = val;
      onUpdatePassport(activeStudent.id, newPassport);
    }
  };

  const handlePrayerCheckboxChange = (dayIdx, fieldKey, val) => {
    if (!activeStudent || !currentPage) return;
    const newPassport = JSON.parse(JSON.stringify(activeStudent.passport));
    const page = newPassport.sections[currentPage.sectionIndex]?.pages[currentPage.pageIndexInSec];
    if (page?.prayerData) {
      page.prayerData[dayIdx][fieldKey] = val;
      onUpdatePassport(activeStudent.id, newPassport);
    }
  };

  const handleRubricChange = (day, fieldKey, val) => {
    if (!activeStudent || !currentPage || isParent) return;
    const newPassport = JSON.parse(JSON.stringify(activeStudent.passport));
    const page = newPassport.sections[currentPage.sectionIndex]?.pages[currentPage.pageIndexInSec];
    if (page?.records) {
      let record = page.records.find(item => item.day === day);
      if (!record) {
        record = createDefaultRubricRecord(day);
        page.records.push(record);
      }
      record[fieldKey] = fieldKey in RUBRIC_LIMITS
        ? clampRubricValue(fieldKey, val)
        : String(val).slice(0, 500);
      if (fieldKey === 'prayerFollowup') { record.prayerManual = true; record.prayerAuto = false; } // supervisor's value now wins over auto/parent
      onUpdatePassport(activeStudent.id, newPassport);
    }
  };

  const handleSetFullRubric = (day) => {
    if (!activeStudent || !currentPage || isParent) return;
    const newPassport = JSON.parse(JSON.stringify(activeStudent.passport));
    const page = newPassport.sections[currentPage.sectionIndex]?.pages[currentPage.pageIndexInSec];
    if (page?.records) {
      let record = page.records.find(item => item.day === day);
      if (!record) {
        record = createDefaultRubricRecord(day);
        page.records.push(record);
      }
      record.attendance = 10;
      record.recitation = 20;
      record.prayerFollowup = 10;
      record.lesson = 10;
      record.excellence = 10;
      record.prayerManual = true;
      onUpdatePassport(activeStudent.id, newPassport);
    }
  };

  const handleToggleNegligent = (day) => {
    if (!activeStudent || !currentPage || isParent) return;
    const newPassport = JSON.parse(JSON.stringify(activeStudent.passport));
    const page = newPassport.sections[currentPage.sectionIndex]?.pages[currentPage.pageIndexInSec];
    if (!page?.records) return;
    const record = getOrCreateRubricRecord(page, day);
    record.negligent = !record.negligent;
    onUpdatePassport(activeStudent.id, newPassport);
  };

  // Calculate passport page statistics
  const currentTotalRubricScore = useMemo(() => {
    if (currentPage?.type !== 'supervisor_rubric') return 0;
    return displayedRubricRecords.filter(rec => !rec.isFuture).reduce((acc, curr) => {
      return acc + (Number(curr.attendance) || 0) +
        (Number(curr.recitation) || 0) +
        (Number(curr.prayerFollowup) || 0) +
        (Number(curr.lesson) || 0) +
        (Number(curr.excellence) || 0);
    }, 0);
  }, [currentPage, displayedRubricRecords]);

  const activeStudentClass = useMemo(() => {
    return classes.find(c => c.id === activeStudent?.classId);
  }, [classes, activeStudent]);

  const updatePassportSection = (sectionIndex, changes) => {
    if (!activeStudent) return;
    const newPassport = JSON.parse(JSON.stringify(activeStudent.passport));
    newPassport.sections[sectionIndex] = { ...newPassport.sections[sectionIndex], ...changes };
    onUpdatePassport(activeStudent.id, newPassport);
  };

  const handleSectionCountChange = (delta) => {
    if (!isGeneralSupervisor || !activeStudent) return;
    const newPassport = JSON.parse(JSON.stringify(activeStudent.passport));
    if (delta > 0) {
      const index = newPassport.sections.length;
      newPassport.sections.push({
        id: `sec_${Date.now()}`,
        title: `القسم ${index + 1}${activeStudentClass?.curriculumJuz ? ` (${activeStudentClass.curriculumJuz})` : ''}`,
        pages: [
          { pageNumber: index * 3 + 1, type: 'prayer_tracking', prayerData: ALL_WEEK_DAYS.map(day => normalizePrayerRow(null, day)) },
          { pageNumber: index * 3 + 2, type: 'supervisor_rubric', title: 'تقييم الأسبوع الأول', records: createInitialRubric() },
          { pageNumber: index * 3 + 3, type: 'supervisor_rubric', title: 'تقييم الأسبوع الثاني', records: createInitialRubric() }
        ]
      });
    } else if (newPassport.sections.length > 1) {
      newPassport.sections.pop();
      setActiveGlobalPageIndex(Math.min(activeGlobalPageIndex, newPassport.sections.length * 3 - 1));
    }
    onUpdatePassport(activeStudent.id, newPassport);
  };

  return (
    <div className="space-y-6">
      {/* Class Selector & Multiple Filter Bar */}
      <div className="bg-white/95 backdrop-blur-md p-4 md:p-6 rounded-3xl border border-emerald-900/10 shadow-sm space-y-3.5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-emerald-900 text-amber-300 flex items-center justify-center shadow-xs">
              <Compass className="w-4 h-4" />
            </div>
            <div>
              <span className="text-xs font-black text-slate-800 block">
                {isParent ? 'جوازات سفر أبنائي' : 'تصفية الشُعب القرآنية لعرض جوازات السفر'}
              </span>
              <span className="text-[10px] text-slate-400">{isParent ? 'اختر ابنك لعرض دفتره وتسجيل صلواته' : 'انقر لتحديد شُعبة أو عدة شُعب لعرض دفاتر طلابها'}</span>
            </div>
          </div>
          <span className="text-xs text-emerald-900 font-bold bg-emerald-50 px-3 py-1 rounded-full border border-emerald-200/60 font-mono">
            {eligibleStudents.length} طلاب مؤهلين
          </span>
        </div>

        {/* Multi-Select Pills for Classes */}
        <div className={`flex flex-wrap items-center gap-2 ${isParent ? 'hidden' : ''}`}>
          {isGeneralSupervisor && (
            <button
              type="button"
              onClick={() => toggleClassFilter('all')}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all ${
                selectedClassIds.includes('all')
                  ? 'bg-emerald-900 text-amber-300 shadow-md ring-2 ring-emerald-800/40'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              كل الشُعب ({classes.length})
            </button>
          )}

          {classes.map((cls) => {
            const isAssigned = isGeneralSupervisor || cls.id === currentUser?.assignedClassId;
            if (!isAssigned) return null;
            const isSelected = selectedClassIds.includes(cls.id) || (selectedClassIds.includes('all') && isGeneralSupervisor);
            const count = students.filter(s => s.classId === cls.id && s.status === 'approved').length;

            return (
              <button
                key={cls.id}
                type="button"
                onClick={() => isGeneralSupervisor && toggleClassFilter(cls.id)}
                disabled={!isGeneralSupervisor}
                className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-2 ${
                  isSelected && !selectedClassIds.includes('all')
                    ? 'bg-emerald-900 text-amber-300 shadow-md ring-2 ring-amber-400/30'
                    : selectedClassIds.includes('all')
                    ? 'bg-emerald-50 text-emerald-900 border border-emerald-200 hover:bg-emerald-100/70'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <span>{cls.name}</span>
                <span className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold ${
                  isSelected && !selectedClassIds.includes('all') ? 'bg-emerald-950 text-amber-300' : 'bg-slate-200/90 text-slate-700'
                }`}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Student Selection Chips (Quick Multi-Switch) */}
        {eligibleStudents.length > 0 && (
          <div className={`pt-2.5 ${isParent ? '' : 'border-t border-slate-100'}`}>
            <span className="text-[11px] text-slate-500 font-bold block mb-2">{isParent ? 'اختر ابنك:' : 'اختر طالباً لتصفح جوازه:'}</span>
            <div className="flex flex-wrap items-center gap-2 max-h-48 overflow-y-auto p-1">
              {eligibleStudents.map((st) => {
                const isActive = activeStudent?.id === st.id;
                const studentClass = classes.find(c => c.id === st.classId);
                return (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => onSelectStudent(st.id)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-2 ${
                      isActive
                        ? 'bg-amber-100 text-emerald-950 ring-2 ring-amber-400 font-black'
                        : 'bg-slate-100 text-slate-700 hover:bg-emerald-50 hover:text-emerald-900'
                    }`}
                  >
                    <span>{st.name}</span>
                    {st.status === 'pending_approval' && (
                      <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800">
                        بانتظار اعتماد المشرف العام
                      </span>
                    )}
                    <span className="text-[10px] opacity-75 font-normal font-mono">({studentClass?.name.replace('شعبة الإمام ', '')})</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {!activeStudent ? (
        <div className="bg-white p-8 md:p-16 rounded-3xl border border-slate-200 text-center text-slate-400">
          لا يوجد طلاب معتمدين مسجلين في الشُعب المحددة حالياً.
        </div>
      ) : (
        /* Real Book Passport Container */
        <div className="relative rounded-3xl overflow-hidden bg-gradient-to-b from-[#0d2a1d] via-[#092016] to-[#04120c] p-3 sm:p-7 shadow-2xl border-4 border-amber-500/30">
          {/* Islamic Decorative Corners */}
          <div className="absolute top-2 right-2 text-amber-400/20 pointer-events-none select-none text-2xl">❖</div>
          <div className="absolute top-2 left-2 text-amber-400/20 pointer-events-none select-none text-2xl">❖</div>
          <div className="absolute bottom-2 right-2 text-amber-400/20 pointer-events-none select-none text-2xl">❖</div>
          <div className="absolute bottom-2 left-2 text-amber-400/20 pointer-events-none select-none text-2xl">❖</div>

          {/* Top Passport Header (Leather Book Style) */}
          <div className="relative z-10 bg-gradient-to-r from-emerald-900/90 via-emerald-800/95 to-emerald-900/90 border border-amber-400/40 rounded-2xl p-4 sm:p-5 text-amber-100 shadow-lg mb-6 backdrop-blur-md">
            <div className="flex flex-col md:flex-row items-center justify-between gap-4">
              <div className="flex items-center gap-4 text-right">
                <div className="w-14 h-14 rounded-2xl bg-amber-400 text-emerald-950 flex items-center justify-center font-black shadow-md border-2 border-amber-300">
                  <BookOpen className="w-7 h-7" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] tracking-widest uppercase bg-amber-400/20 text-amber-300 px-2 py-0.5 rounded-full border border-amber-400/30">
                      جواز سفر قرآني رسمي
                    </span>
                    <span className="text-[10px] text-emerald-300 font-mono">رقم القيد: #{activeStudent.id.toUpperCase()}</span>
                  </div>
                  <h2 className="text-xl sm:text-2xl font-black text-amber-200 mt-1">{activeStudent.name}</h2>
                  <p className="text-xs text-emerald-200 flex items-center gap-2 mt-0.5">
                    <span>{activeStudentClass?.name}</span>
                    <span>•</span>
                    <span className="font-mono">{activeStudentClass?.room}</span>
                  </p>
                </div>
              </div>

              {/* Passport Official Badge Details */}
              <div className="flex flex-wrap items-center gap-2 sm:gap-3 bg-emerald-950/60 p-2.5 rounded-xl border border-amber-400/25">
                <div className="text-center px-3 py-1 bg-emerald-900/80 rounded-lg border border-emerald-700/50">
                  <span className="text-[10px] text-emerald-300 block">المحفوظ</span>
                  <span className="text-sm font-black font-mono text-amber-300">{activeStudent.juzMemorized} أجزاء</span>
                </div>
                {canViewPayments && (
                <div className="text-center px-3 py-1 bg-emerald-900/80 rounded-lg border border-emerald-700/50">
                  <span className="text-[10px] text-emerald-300 block">حالة الاشتراك</span>
                  <span className={`text-[11px] font-bold ${activeStudent.tuitionPaid ? 'text-emerald-300' : 'text-rose-300'}`}>
                    {activeStudent.tuitionPaid ? 'مسدد ✓' : 'غير مسدد'}
                  </span>
                </div>
                )}
                <div className="text-center px-3 py-1 bg-emerald-900/80 rounded-lg border border-emerald-700/50">
                  <span className="text-[10px] text-emerald-300 block">ولي الأمر</span>
                  <span className="text-[11px] font-mono text-slate-200">{activeStudent.guardianPhone}</span>
                </div>
                <div className="hidden sm:flex items-center justify-center p-2 text-amber-400" title="الختم الرقمي المعتمد">
                  <Stamp className="w-6 h-6 opacity-80" />
                </div>
              </div>
            </div>
          </div>

          {/* Booklet Navigation Controls Bar */}
          <div className="relative z-10 bg-emerald-950/90 border border-emerald-800/80 p-3 rounded-2xl flex flex-wrap items-center justify-between gap-3 shadow-lg mb-6 backdrop-blur-md">
            <button
              type="button"
              onClick={handlePrevPage}
              disabled={activeGlobalPageIndex === 0}
              className="order-1 flex-1 justify-center md:order-none md:flex-none px-4 py-2 rounded-xl text-xs font-bold bg-emerald-900/90 hover:bg-amber-400 hover:text-emerald-950 text-emerald-100 disabled:opacity-30 disabled:hover:bg-emerald-900 disabled:hover:text-emerald-100 disabled:cursor-not-allowed flex items-center gap-1.5 transition-all shadow-sm"
            >
              <ChevronRight className="w-4 h-4" />
              <span>الصفحة السابقة</span>
            </button>

            {/* Sections Booklet Tabs (Pages 1-3, 4-6, 7-9) */}
            <div className="order-3 w-full md:order-none md:w-auto flex flex-wrap items-center justify-center gap-2">
              {isGeneralSupervisor && (
                <div className="flex gap-1">
                  <button type="button" onClick={() => handleSectionCountChange(1)} className="px-2 py-1 rounded-xl bg-amber-400 text-emerald-950 text-[10px] font-black">+ إضافة قسم جديد</button>
                  <button type="button" onClick={() => handleSectionCountChange(-1)} disabled={activeStudent.passport.sections.length <= 1} className="px-2 py-1 rounded-xl bg-rose-100 text-rose-800 text-[10px] font-black disabled:opacity-40">- تقليص آخر قسم</button>
                </div>
              )}
              {activeStudent.passport?.sections.map((sec, secIdx) => {
                const startPage = secIdx * 3 + 1;
                const isCurrentSection = Math.floor(activeGlobalPageIndex / 3) === secIdx;

                return (
                  <div
                    key={sec.id}
                    className={`flex items-center gap-1.5 p-1 rounded-xl border transition-all ${
                      isCurrentSection
                        ? 'bg-emerald-900/90 border-amber-400/50 shadow-sm'
                        : 'bg-emerald-950/60 border-emerald-800/40 opacity-75 hover:opacity-100'
                    }`}
                  >
                    <span className="text-[10px] text-amber-300 font-bold px-1.5 hidden sm:inline">{sec.title}:</span>
                    {[0, 1, 2].map((offset) => {
                      const pNum = startPage + offset;
                      const idx = (secIdx * 3) + offset;
                      const isActive = activeGlobalPageIndex === idx;
                      return (
                        <button
                          key={pNum}
                          type="button"
                          onClick={() => setActiveGlobalPageIndex(idx)}
                          className={`w-9 h-9 md:w-7 md:h-7 rounded-lg text-xs font-bold font-mono transition-all flex items-center justify-center ${
                            isActive
                              ? 'bg-amber-400 text-emerald-950 font-black shadow-md ring-2 ring-amber-300/50 scale-105'
                              : 'bg-emerald-900/70 text-emerald-200 hover:bg-emerald-800 hover:text-white'
                          }`}
                        >
                          {pNum}
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              onClick={handleNextPage}
              disabled={activeGlobalPageIndex >= flatPages.length - 1}
              className="order-2 flex-1 justify-center md:order-none md:flex-none px-4 py-2 rounded-xl text-xs font-bold bg-emerald-900/90 hover:bg-amber-400 hover:text-emerald-950 text-emerald-100 disabled:opacity-30 disabled:hover:bg-emerald-900 disabled:hover:text-emerald-100 disabled:cursor-not-allowed flex items-center gap-1.5 transition-all shadow-sm"
            >
              <span>الصفحة التالية</span>
              <ChevronLeft className="w-4 h-4" />
            </button>
          </div>

          {/* Current Page Content Paper (Realistic Parchment / Islamic Page Theme) */}
          {currentPage && (
            <div className="relative z-10 bg-[#fdfbf7] rounded-3xl border-2 border-amber-300/70 shadow-2xl overflow-hidden text-slate-800">
              {/* Paper Watermark / Header Motif */}
              <div className="bg-gradient-to-r from-amber-50 via-emerald-50/50 to-amber-50 px-4 md:px-6 py-4 border-b border-amber-200/80 flex flex-wrap items-center justify-between gap-3">
                <div className="flex w-full flex-wrap items-center gap-3">
                  <div className="w-8 h-8 rounded-xl bg-emerald-900 text-amber-300 flex items-center justify-center font-black text-xs font-mono shadow-sm">
                    {currentPage.pageNumber}
                  </div>
                  <div className="min-w-0 flex-1 basis-40">
                    <h3 className="text-sm font-black text-emerald-950 flex flex-wrap items-center gap-x-2">
                      {isGeneralSupervisor ? (
                        <input
                          value={activeStudent.passport.sections[currentPage.sectionIndex]?.title || ''}
                          onChange={e => updatePassportSection(currentPage.sectionIndex, { title: e.target.value })}
                          className="bg-transparent border-b border-emerald-300/50 outline-none font-black w-40"
                        />
                      ) : <span>{activeStudentClass?.curriculumJuz || currentPage.sectionTitle}</span>}
                      <span className="text-amber-600 font-normal">•</span>
                      <span className="text-emerald-800">
                        {currentPage.type === 'prayer_tracking' ? 'سجل متابعة الصلاة والأذكار الأسبوعي' : currentPage.pageData.title}
                      </span>
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      {currentPage.type === 'prayer_tracking'
                        ? 'متابعة أداء الصلوات في المسجد أو في وقتها مع السنن اليومية'
                        : 'معايير التقييم اليومي المعتمدة من المشرف (المجموع: 60 نقطة)'}
                    </p>
                  </div>
                  <div className="flex w-full md:w-auto flex-col items-start md:items-end gap-1 text-[10px] font-bold text-emerald-900">
                    <div className="flex w-full md:w-auto flex-wrap items-center gap-1.5">
                      <span>البداية</span>
                      <input type="date" disabled={isParent} value={activeStudent.passport.sections[currentPage.sectionIndex]?.startDate || ''} onChange={e => {
                        const startDate = e.target.value;
                        const end = new Date(`${startDate}T00:00:00`);
                        end.setDate(end.getDate() + 7);
                        updatePassportSection(currentPage.sectionIndex, { startDate, endDate: end.toISOString().split('T')[0] });
                      }} className="min-w-0 flex-1 md:flex-none px-1 py-1 rounded-lg border border-amber-200 bg-white" />
                      <span>النهاية</span>
                      <input type="date" disabled={isParent} value={activeStudent.passport.sections[currentPage.sectionIndex]?.endDate || ''} onChange={e => updatePassportSection(currentPage.sectionIndex, { endDate: e.target.value })} className="min-w-0 flex-1 md:flex-none px-1 py-1 rounded-lg border border-amber-200 bg-white" />
                    </div>
                    <span>{formatSectionPeriod(activeStudent.passport.sections[currentPage.sectionIndex]?.startDate, activeStudent.passport.sections[currentPage.sectionIndex]?.endDate)}</span>
                  </div>
                </div>

                {currentPage.type === 'supervisor_rubric' && (
                  <div className="flex items-center gap-2 bg-emerald-900 text-amber-200 px-3.5 py-1.5 rounded-xl text-xs font-bold border border-amber-400/40 shadow-xs">
                    <Trophy className="w-4 h-4 text-amber-400" />
                    <span>مجموع نقاط الصفحة:</span>
                    <span className="font-mono text-sm text-white font-black">{currentTotalRubricScore} / {activeCenterDays.length * 60}</span>
                  </div>
                )}
              </div>

              {/* Inside Page Content */}
              <div className="p-5 sm:p-6">
                {/* Page 1, 4, 7: Prayer Tracking */}
                {currentPage.type === 'prayer_tracking' && (
                  <div className="space-y-4">
                    {/* Guidance / Legend Bar */}
                    <div className="text-xs bg-amber-50/90 p-3.5 rounded-2xl border border-amber-200 flex flex-wrap items-center justify-between gap-3 text-amber-950 shadow-xs">
                      <div className="flex items-center gap-2">
                        <Sparkles className="w-4 h-4 text-amber-600 shrink-0" />
                        <span className="font-black text-amber-900">دليل خيارات تسجيل الصلاة:</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="inline-flex items-center gap-1.5 bg-emerald-100 text-emerald-900 border border-emerald-200 font-bold px-2.5 py-1.5 rounded-xl">
                          <span className="w-5 h-5 rounded-full bg-white/80 flex items-center justify-center text-[10px]">①</span>
                          <span>المسجد (جماعة)</span>
                        </span>
                        <span className="inline-flex items-center gap-1.5 bg-sky-100 text-sky-900 border border-sky-200 font-bold px-2.5 py-1.5 rounded-xl">
                          <span className="w-5 h-5 rounded-full bg-white/80 flex items-center justify-center text-[10px]">②</span>
                          <span>على وقتها بالبيت</span>
                        </span>
                        <span className="inline-flex items-center gap-1.5 bg-rose-100 text-rose-900 border border-rose-200 font-bold px-2.5 py-1.5 rounded-xl">
                          <span className="w-5 h-5 rounded-full bg-white/80 flex items-center justify-center text-[10px]">③</span>
                          <span>فائتة / قضاء</span>
                        </span>
                      </div>
                    </div>

                    <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch rounded-2xl border border-amber-200/80 shadow-xs">
                      <table data-stack data-stack-title="0" className="w-full text-center text-xs rt-prayer">
                        <thead className="bg-[#f5ede0] text-emerald-950 font-black border-b border-amber-200">
                          <tr>
                            <th className="py-3 px-3 text-right">اليوم</th>
                            {PRAYERS_LIST.map(p => (
                              <th key={p.key} className="py-3 px-2 min-w-[105px]">{p.label}</th>
                            ))}
                            <th className="py-3 px-2 min-w-[90px]">السنن (10-12)</th>
                            <th className="py-3 px-2 min-w-[90px]">الأذكار</th>
                            <th className="py-3 px-2 min-w-[110px]">الصلاة على النبي ﷺ</th>
                            <th className="py-3 px-2 min-w-[110px]">توقيع ولي الأمر</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-amber-100/90 bg-white">
                          {currentPage.pageData.prayerData.map((row, dIdx) => (
                            <tr key={row.day} className="hover:bg-amber-50/50 transition-colors">
                              <td className="py-3.5 px-3 text-right font-black text-emerald-950 text-sm whitespace-nowrap">
                                {row.day}
                                {supervisorPrayerScoreFor(row.day) !== null && <span className="block text-[10px] font-normal text-emerald-800">تقييم المشرف: {supervisorPrayerScoreFor(row.day)}/10</span>}
                              </td>
                              {PRAYERS_LIST.map(p => {
                                const val = row[p.key] || 0;
                                return (
                                  <td key={p.key} className="py-2.5 px-1.5">
                                    <div className="inline-flex items-center bg-slate-100 p-1 rounded-2xl border border-slate-200/90 shadow-2xs gap-0.5">
                                      <button
                                        type="button"
                                        onClick={() => handlePrayerChange(dIdx, p.key, 1)}
                                        className={`px-2 py-1 rounded-xl font-bold transition-all flex items-center gap-1 text-[11px] ${
                                          val === 1
                                            ? 'bg-emerald-100 text-emerald-900 ring-2 ring-emerald-500 font-black'
                                            : 'text-slate-600 hover:text-emerald-700 hover:bg-slate-200/70'
                                        }`}
                                        title="في المسجد جماعة"
                                      >
                                        <span>مسجد</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handlePrayerChange(dIdx, p.key, 2)}
                                        className={`px-2 py-1 rounded-xl font-bold transition-all flex items-center gap-1 text-[11px] ${
                                          val === 2
                                            ? 'bg-sky-100 text-sky-900 ring-2 ring-sky-500 font-black'
                                            : 'text-slate-600 hover:text-blue-700 hover:bg-slate-200/70'
                                        }`}
                                        title="على وقتها في البيت"
                                      >
                                        <span>وقتها</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handlePrayerChange(dIdx, p.key, 3)}
                                        className={`w-6 h-6 rounded-xl font-bold transition-all flex items-center justify-center text-[11px] ${
                                          val === 3
                                            ? 'bg-rose-100 text-rose-900 ring-2 ring-rose-400 font-black'
                                            : 'text-slate-400 hover:text-rose-700 hover:bg-rose-50'
                                        }`}
                                        title="فائتة أو قضاء"
                                      >
                                        <span>✕</span>
                                      </button>
                                    </div>
                                  </td>
                                );
                              })}
                              {/* Sunnah Toggle Button */}
                              <td className="py-2.5 px-2">
                                <button
                                  type="button"
                                  onClick={() => handlePrayerCheckboxChange(dIdx, 'sunnah', !row.sunnah)}
                                  className={`w-full py-1.5 px-2 rounded-xl text-[11px] font-bold border transition-all flex items-center justify-center gap-1 shadow-2xs ${
                                    row.sunnah
                                      ? 'bg-emerald-100 text-emerald-900 border-emerald-300 ring-1 ring-emerald-400/50'
                                      : 'bg-slate-50 text-slate-400 border-slate-200 hover:bg-slate-100'
                                  }`}
                                >
                                  <Sun className={`w-3.5 h-3.5 ${row.sunnah ? 'text-amber-500 fill-amber-500' : 'text-slate-400'}`} />
                                  <span>{row.sunnah ? 'أُدّيت ✓' : 'لم تؤدَّ'}</span>
                                </button>
                              </td>
                              {/* Adhkar Toggle Button */}
                              <td className="py-2.5 px-2">
                                <button
                                  type="button"
                                  onClick={() => handlePrayerCheckboxChange(dIdx, 'adhkar', !row.adhkar)}
                                  className={`w-full py-1.5 px-2 rounded-xl text-[11px] font-bold border transition-all flex items-center justify-center gap-1 shadow-2xs ${
                                    row.adhkar
                                      ? 'bg-teal-100 text-teal-900 border-teal-300 ring-1 ring-teal-400/50'
                                      : 'bg-slate-50 text-slate-400 border-slate-200 hover:bg-slate-100'
                                  }`}
                                >
                                  <BookmarkCheck className={`w-3.5 h-3.5 ${row.adhkar ? 'text-teal-600' : 'text-slate-400'}`} />
                                  <span>{row.adhkar ? 'مواظب ✓' : 'متروكة'}</span>
                                </button>
                              </td>
                              {/* Salawat Toggle Button */}
                              <td className="py-2.5 px-2">
                                <button
                                  type="button"
                                  onClick={() => handlePrayerCheckboxChange(dIdx, 'salawat', !row.salawat)}
                                  className={`w-full py-1.5 px-2 rounded-xl text-[11px] font-bold border transition-all flex items-center justify-center gap-1 shadow-2xs ${
                                    row.salawat
                                      ? 'bg-amber-100 text-amber-950 border-amber-300 ring-1 ring-amber-400/50'
                                      : 'bg-slate-50 text-slate-400 border-slate-200 hover:bg-slate-100'
                                  }`}
                                >
                                  <HeartHandshake className={`w-3.5 h-3.5 ${row.salawat ? 'text-amber-600' : 'text-slate-400'}`} />
                                  <span>{row.salawat ? '200 صلاة ✓' : 'لم تُنجز'}</span>
                                </button>
                              </td>
                              {/* Guardian Signature Toggle Button */}
                              <td className="py-2.5 px-2">
                                <button
                                  type="button"
                                  onClick={() => handlePrayerCheckboxChange(dIdx, 'guardianSignature', !row.guardianSignature)}
                                  className={`w-full py-1.5 px-2 rounded-xl text-[11px] font-bold border transition-all flex items-center justify-center gap-1 shadow-2xs ${
                                    row.guardianSignature
                                      ? 'bg-purple-100 text-purple-950 border-purple-300 ring-1 ring-purple-400/50'
                                      : 'bg-slate-50 text-slate-400 border-dashed border-slate-300 hover:bg-purple-50 hover:text-purple-700'
                                  }`}
                                >
                                  <PenTool className={`w-3.5 h-3.5 ${row.guardianSignature ? 'text-purple-600' : 'text-slate-400'}`} />
                                  <span>{row.guardianSignature ? 'تم التوقيع ✓' : 'بانتظار الولي'}</span>
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Pages 2, 3, 5, 6, 8, 9: Supervisor Evaluation Rubric */}
                {currentPage.type === 'supervisor_rubric' && (
                  <div className={`space-y-4 ${isParent ? 'pointer-events-none select-none' : ''}`}>
                    {isParent && (
                      <div className="rounded-2xl border border-sky-200 bg-sky-50 px-4 py-3 text-xs font-bold text-sky-900">
                        هذه الصفحة تقييم المشرف وهي للعرض فقط. يمكنك تسجيل الصلوات من صفحات متابعة الصلاة.
                      </div>
                    )}
                    {isGeneralSupervisor && (
                      <CenterDaysControl
                        activeCenterDays={activeCenterDays}
                        onToggle={onToggleCenterDay}
                      />
                    )}
                    {(() => {
                      const sections = activeStudent.passport.sections;
                      const weeks = sections.reduce((sum, sec) => sum + sec.pages.filter(p => p.type === 'supervisor_rubric').length, 0);
                      return (
                        <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-2 text-xs font-bold text-amber-900">
                          {sections.length} أقسام × {Math.round(weeks / sections.length)} أسابيع × {activeCenterDays.length} أيام دوام = {weeks * activeCenterDays.length} يوم تقييم
                          {' · '}هذه الصفحة: {displayedRubricRecords[0]?.date} ← {displayedRubricRecords[displayedRubricRecords.length - 1]?.date}
                        </div>
                      );
                    })()}
                    <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch rounded-2xl border border-amber-200/80 shadow-xs">
                      <table data-stack data-stack-title="0" data-stack-wide="7,8" className="w-full text-center text-xs rt-grid rt-cols-3 rt-rubric">
                        <thead className="bg-[#f5ede0] text-emerald-950 font-black border-b border-amber-200">
                          <tr>
                            <th className="py-3 px-3 text-right">اليوم</th>
                            <th className="py-3 px-2">الحضور (10)</th>
                            <th className="py-3 px-2">التسميع (20)</th>
                            <th className="py-3 px-2">الصلاة (10)</th>
                            <th className="py-3 px-2">الدرس (10)</th>
                            <th className="py-3 px-2">التميز (10)</th>
                            <th className="py-3 px-2">المجموع (60)</th>
                            <th className="py-3 px-3 text-right">ملاحظات وتوجيه المشرف</th>
                            <th className="py-3 px-2">اعتماد سريع</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-amber-100/90 bg-white">
                          {displayedRubricRecords.map((rec) => {
                            const dayTotal = (Number(rec.attendance) || 0) +
                              (Number(rec.recitation) || 0) +
                              (Number(rec.prayerFollowup) || 0) +
                              (Number(rec.lesson) || 0) +
                              (Number(rec.excellence) || 0);

                            return (
                              <tr key={rec.day} className={`hover:bg-amber-50/60 transition-colors ${rec.isFuture ? 'opacity-60' : ''}`}>
                                <td className="py-3 px-3 text-right font-black text-emerald-950 text-sm whitespace-nowrap">
                                  {rec.day}
                                  <span className="block text-[10px] font-normal text-slate-500">{rec.date}{rec.isFuture ? ' · لم يحن بعد' : ''}</span>
                                  {parentPrayerCountFor(rec.day) !== null && <span className="block text-[10px] font-normal text-emerald-800">صلوات الولي: {parentPrayerCountFor(rec.day)}/5</span>}
                                  <button type="button" onClick={() => handleToggleNegligent(rec.day)} aria-pressed={Boolean(rec.negligent)}
                                    className={`mt-1 rounded-lg px-2 py-0.5 text-[10px] font-black ${rec.negligent ? 'bg-rose-600 text-white' : 'bg-slate-100 text-slate-500'}`}>
                                    {rec.negligent ? 'مقصر ✓' : 'مقصر؟'}
                                  </button>
                                </td>
                                <td className="py-2.5 px-1">
                                  <input
                                    type="number"
                                    min="0"
                                    max="10"
                                    inputMode="numeric"
                                    pattern="[0-9]*"
                                    value={rec.attendance}
                                    onChange={(e) => handleRubricChange(rec.day, 'attendance', e.target.value)}
                                    className="w-14 px-1.5 py-1.5 text-center font-bold font-mono bg-white text-slate-900 border border-amber-300/80 rounded-xl focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 focus:outline-hidden shadow-2xs"
                                  />
                                </td>
                                <td className="py-2.5 px-1">
                                  <input
                                    type="number"
                                    min="0"
                                    max="20"
                                    inputMode="numeric"
                                    pattern="[0-9]*"
                                    value={rec.recitation}
                                    onChange={(e) => handleRubricChange(rec.day, 'recitation', e.target.value)}
                                    className="w-14 px-1.5 py-1.5 text-center font-bold font-mono bg-white text-slate-900 border border-amber-300/80 rounded-xl focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 focus:outline-hidden shadow-2xs"
                                  />
                                </td>
                                <td className="py-2.5 px-1">
                                  <input
                                    type="number"
                                    min="0"
                                    max="10"
                                    inputMode="numeric"
                                    pattern="[0-9]*"
                                    value={rec.prayerFollowup}
                                    onChange={(e) => handleRubricChange(rec.day, 'prayerFollowup', e.target.value)}
                                    className="w-14 px-1.5 py-1.5 text-center font-bold font-mono bg-white text-slate-900 border border-amber-300/80 rounded-xl focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 focus:outline-hidden shadow-2xs"
                                  />
                                </td>
                                <td className="py-2.5 px-1">
                                  <input
                                    type="number"
                                    min="0"
                                    max="10"
                                    inputMode="numeric"
                                    pattern="[0-9]*"
                                    value={rec.lesson}
                                    onChange={(e) => handleRubricChange(rec.day, 'lesson', e.target.value)}
                                    className="w-14 px-1.5 py-1.5 text-center font-bold font-mono bg-white text-slate-900 border border-amber-300/80 rounded-xl focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 focus:outline-hidden shadow-2xs"
                                  />
                                </td>
                                <td className="py-2.5 px-1">
                                  <input
                                    type="number"
                                    min="0"
                                    max="10"
                                    inputMode="numeric"
                                    pattern="[0-9]*"
                                    value={rec.excellence}
                                    onChange={(e) => handleRubricChange(rec.day, 'excellence', e.target.value)}
                                    className="w-14 px-1.5 py-1.5 text-center font-bold font-mono bg-white text-slate-900 border border-amber-300/80 rounded-xl focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 focus:outline-hidden shadow-2xs"
                                  />
                                </td>
                                <td className="py-2.5 px-2">
                                  <span className={`inline-block px-2.5 py-1 rounded-xl font-black font-mono text-sm shadow-2xs ${
                                    dayTotal >= 55
                                      ? 'bg-emerald-100 text-emerald-900 border border-emerald-300 ring-1 ring-emerald-400/40'
                                      : dayTotal >= 40
                                      ? 'bg-amber-100 text-amber-950 border border-amber-300'
                                      : 'bg-rose-100 text-rose-900'
                                  }`}>
                                    {dayTotal}
                                  </span>
                                </td>
                                <td className="py-2.5 px-2 text-right">
                                  <input
                                    type="text"
                                    value={rec.notes || ''}
                                    onChange={(e) => handleRubricChange(rec.day, 'notes', e.target.value)}
                                    placeholder="ملاحظة أو توجيه المشرف..."
                                    className="w-full px-3 py-1.5 text-xs font-medium bg-white text-slate-900 placeholder:text-slate-400 border border-amber-300/80 rounded-xl focus:border-emerald-600 focus:ring-2 focus:ring-emerald-500/20 focus:outline-hidden shadow-2xs"
                                  />
                                </td>
                                <td className="py-2.5 px-2">
                                  <button
                                    type="button"
                                    onClick={() => handleSetFullRubric(rec.day)}
                                    className="px-2.5 py-1.5 rounded-xl bg-emerald-800 hover:bg-emerald-900 text-amber-300 text-[11px] font-bold shadow-xs transition-all flex items-center justify-center gap-1 mx-auto hover:scale-105 active:scale-95"
                                    title="منح الدرجة الكاملة 60"
                                  >
                                    <CheckCheck className="w-3.5 h-3.5" />
                                    <span>كاملة 60</span>
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Rubric Criteria Notes at the Bottom */}
                    <div className="bg-amber-50/70 border border-amber-200/90 rounded-2xl p-4 text-xs text-slate-700 space-y-2 shadow-2xs">
                      <div className="flex items-center gap-2 text-emerald-950 font-black">
                        <Bookmark className="w-4 h-4 text-emerald-800" />
                        <span>ملاحظات وإرشادات توزيع درجات التقييم اليومي (المجموع اليومي: 60 نقطة):</span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2 text-[11px] pt-1">
                        <div className="bg-white p-2.5 rounded-xl border border-amber-200/60 shadow-2xs">
                          <span className="font-bold text-emerald-900 block">1. الحضور والانضباط:</span>
                          <span className="text-slate-500 font-mono">10 درجات</span>
                          <p className="text-[10px] text-slate-400 mt-0.5">الحضور المبكر والالتزام بالوقت</p>
                        </div>
                        <div className="bg-emerald-50/70 p-2.5 rounded-xl border border-emerald-200/80 shadow-2xs">
                          <span className="font-black text-emerald-950 block">2. التسميع والإتقان:</span>
                          <span className="text-emerald-800 font-mono font-bold">20 درجة</span>
                          <p className="text-[10px] text-emerald-700/80 mt-0.5">جودة الحفظ وأحكام التجويد</p>
                        </div>
                        <div className="bg-white p-2.5 rounded-xl border border-amber-200/60 shadow-2xs">
                          <span className="font-bold text-emerald-900 block">3. متابعة الصلاة:</span>
                          <span className="text-slate-500 font-mono">10 درجات</span>
                          <p className="text-[10px] text-slate-400 mt-0.5">الصلوات الموثقة في الدفتر</p>
                        </div>
                        <div className="bg-white p-2.5 rounded-xl border border-amber-200/60 shadow-2xs">
                          <span className="font-bold text-emerald-900 block">4. الدرس والتفسير:</span>
                          <span className="text-slate-500 font-mono">10 درجات</span>
                          <p className="text-[10px] text-slate-400 mt-0.5">المشاركة والتفاعل التربوي</p>
                        </div>
                        <div className="bg-white p-2.5 rounded-xl border border-amber-200/60 shadow-2xs">
                          <span className="font-bold text-emerald-900 block">5. التميز والأدب:</span>
                          <span className="text-slate-500 font-mono">10 درجات</span>
                          <p className="text-[10px] text-slate-400 mt-0.5">حسن الخلق والهمة القرآنية</p>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Bottom Passport Certificate & Stamp Footer */}
              <div className="bg-[#f5ede0] border-t border-amber-200 px-6 py-3 flex flex-wrap items-center justify-between text-xs text-slate-600">
                <div className="flex items-center gap-2">
                  <Stamp className="w-4 h-4 text-emerald-800" />
                  <span className="font-bold text-emerald-950">توثيق مركز ريحان القرآني</span>
                  <span className="text-slate-400">•</span>
                  <span>الختم والتوقيع إلكتروني معتمد</span>
                </div>
                <div className="flex items-center gap-3 font-mono text-[11px] text-slate-500">
                  <span>الصفحة {currentPage.pageNumber} من 9</span>
                  <span>•</span>
                  <span>تاريخ التوليد: 2026/11</span>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ==========================================
// Component: PassportAnalyticsView (With Multi-Class Filters)
// ==========================================
function PassportAnalyticsView({ students, classes, currentUser, isGeneralSupervisor, activeCenterDays }) {
  const userSettings = useUserSettings();
  const [selectedClassIds, setSelectedClassIds] = useState(
    isGeneralSupervisor ? getDefaultClassFilter(userSettings.defaultClassId, classes)
      : (currentUser?.assignedClassId ? [currentUser.assignedClassId] : [])
  );

  useEffect(() => {
    if (isGeneralSupervisor) {
      setSelectedClassIds(getDefaultClassFilter(userSettings.defaultClassId, classes));
    } else {
      setSelectedClassIds(currentUser?.assignedClassId ? [currentUser.assignedClassId] : []);
    }
  }, [isGeneralSupervisor, currentUser?.assignedClassId, userSettings.defaultClassId]);

  const toggleClassFilter = (classId) => {
    if (classId === 'all') {
      setSelectedClassIds(['all']);
      return;
    }
    let updated = selectedClassIds.filter(id => id !== 'all');
    if (updated.includes(classId)) {
      updated = updated.filter(id => id !== classId);
      if (updated.length === 0) updated = ['all'];
    } else {
      updated.push(classId);
    }
    setSelectedClassIds(updated);
  };

  const visibleStudents = useMemo(() => {
    const scopedStudents = students.filter(s => ['approved', 'pending_approval'].includes(s.status));
    if (selectedClassIds.includes('all')) {
      return isGeneralSupervisor
        ? scopedStudents
        : scopedStudents.filter(s => String(s.classId) === String(currentUser?.assignedClassId));
    }
    return scopedStudents.filter(s => selectedClassIds.some(id => String(id) === String(s.classId)));
  }, [students, selectedClassIds, isGeneralSupervisor, currentUser]);

  const [selectedStudentId, setSelectedStudentId] = useState(visibleStudents[0]?.id || null);

  useEffect(() => {
    if (visibleStudents.length > 0 && !visibleStudents.some(s => s.id === selectedStudentId)) {
      setSelectedStudentId(visibleStudents[0].id);
    }
  }, [visibleStudents, selectedStudentId]);

  const { termStartDate } = useTerm();
  const studentStatsList = useMemo(() => visibleStudents
    .map(st => ({ ...st, ...computeStudentStats(st, activeCenterDays, termStartDate) }))
    .sort((a, b) =>
      (b.totalPoints - a.totalPoints)
      || (b.mosqueRate - a.mosqueRate)
      || (b.mosqueCount - a.mosqueCount)
      || (b.juzMemorized - a.juzMemorized)
    ), [visibleStudents, activeCenterDays, termStartDate]);

  const activeStudentStats = studentStatsList.find(s => s.id === selectedStudentId) || studentStatsList[0];

  return (
    <div className="space-y-6">
      <div className="bg-white p-4 md:p-6 rounded-3xl border border-slate-200/80 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-black text-slate-900 flex items-center gap-2">
              <BarChart3 className="w-5 h-5 text-emerald-800" />
              <span>لوحة الإحصائيات وترتيب الطلاب</span>
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              {isGeneralSupervisor
                ? 'متابعة أداء الطلاب وترتيبهم، مع إمكانية التصفية واختيار شُعب متعددة.'
                : `إحصائيات وترتيب طلاب شُعبتك (${classes.find(c => c.id === currentUser?.assignedClassId)?.name || ''}).`}
            </p>
          </div>

          {studentStatsList.length > 0 && (
            <select
              value={activeStudentStats?.id || ''}
              onChange={(e) => setSelectedStudentId(e.target.value)}
              className="px-3.5 py-2 rounded-2xl border border-slate-200 text-xs font-bold bg-white text-slate-700"
            >
              {studentStatsList.map(s => (
                <option key={s.id} value={s.id}>{s.name} ({s.totalPoints} نقطة)</option>
              ))}
            </select>
          )}
        </div>

        {/* Multi-Select Pills for Classes in Analytics */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
          <span className="text-xs font-bold text-slate-700 ml-2">الشُعب المعروضة:</span>
          {isGeneralSupervisor && (
            <button
              type="button"
              onClick={() => toggleClassFilter('all')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                selectedClassIds.includes('all')
                  ? 'bg-emerald-800 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              كل الشُعب
            </button>
          )}

          {classes.map((cls) => {
            const isAssigned = isGeneralSupervisor || cls.id === currentUser?.assignedClassId;
            if (!isAssigned) return null;
            const isSelected = selectedClassIds.includes(cls.id) || (selectedClassIds.includes('all') && isGeneralSupervisor);

            return (
              <button
                key={cls.id}
                type="button"
                onClick={() => isGeneralSupervisor && toggleClassFilter(cls.id)}
                disabled={!isGeneralSupervisor}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                  isSelected && !selectedClassIds.includes('all')
                    ? 'bg-emerald-800 text-white shadow-xs ring-2 ring-emerald-600/30'
                    : selectedClassIds.includes('all')
                    ? 'bg-emerald-50 text-emerald-900 border border-emerald-200'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {cls.name}
              </button>
            );
          })}
        </div>
      </div>

      {activeStudentStats && (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div className="bg-white p-4 md:p-6 rounded-3xl border border-slate-200 shadow-xs">
            <span className="text-xs text-slate-400 font-bold">مجموع النقاط</span>
            <div className="text-2xl font-black font-mono text-emerald-800 mt-1">
              {activeStudentStats.totalPoints}
            </div>
            <p className="text-[11px] text-slate-500 mt-1">من تقييمات الحفظ والسلوك</p>
            <p className="text-[11px] text-slate-600 mt-1">
              حلقات {activeStudentStats.rubricPoints} + صلاة {activeStudentStats.prayerPoints}
            </p>
          </div>

          <div className="bg-white p-4 md:p-6 rounded-3xl border border-slate-200 shadow-xs">
            <span className="text-xs text-slate-400 font-bold">صلوات المسجد</span>
            <div className="text-2xl font-black font-mono text-blue-600 mt-1">
              {activeStudentStats.mosqueCount}
            </div>
            <p className="text-[11px] text-slate-500 mt-1">صلاة في جماعة المسجد</p>
          </div>

          <div className="bg-white p-4 md:p-6 rounded-3xl border border-slate-200 shadow-xs">
            <span className="text-xs text-slate-400 font-bold">نسبة صلاة المسجد</span>
            <div className="text-2xl font-black font-mono text-amber-600 mt-1">
              {activeStudentStats.mosqueRate}%
            </div>
            <p className="text-[11px] text-slate-500 mt-1">من إجمالي الصلوات المؤداة</p>
          </div>

          <div className="bg-white p-4 md:p-6 rounded-3xl border border-slate-200 shadow-xs">
            <span className="text-xs text-slate-400 font-bold">الترتيب في القائمة</span>
            <div className="text-2xl font-black font-mono text-purple-600 mt-1">
              #{studentStatsList.findIndex(s => s.id === activeStudentStats.id) + 1}
            </div>
            <p className="text-[11px] text-slate-500 mt-1">من بين {studentStatsList.length} طالباً</p>
          </div>
        </div>
      )}

      <div className="bg-white rounded-3xl border border-slate-200 overflow-hidden shadow-xs">
        <div className="p-4 border-b border-slate-100 bg-slate-50/50 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Trophy className="w-4 h-4 text-amber-500" />
            <h3 className="text-xs font-black text-slate-900">لوحة الشرف وترتيب الطلاب حسب النقاط ({studentStatsList.length})</h3>
          </div>
        </div>

        <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch">
          <table data-stack data-stack-title="1" className="w-full text-right text-xs rt-grid">
            <thead className="bg-slate-100/80 text-slate-600 font-bold">
              <tr>
                <th className="py-2.5 px-3 text-center">الترتيب</th>
                <th className="py-2.5 px-3">اسم الطالب</th>
                <th className="py-2.5 px-3 text-center">الشعبة</th>
                <th className="py-2.5 px-3 text-center">صلوات المسجد</th>
                <th className="py-2.5 px-3 text-center">نسبة المسجد</th>
                <th className="py-2.5 px-3 text-center">مجموع النقاط</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {studentStatsList.map((st, idx) => (
                <tr key={st.id} className="hover:bg-slate-50/70 transition-colors">
                  <td className="py-2.5 px-3 text-center font-bold">
                    {idx === 0 ? '🥇 الأول' : idx === 1 ? '🥈 الثاني' : idx === 2 ? '🥉 الثالث' : `#${idx + 1}`}
                  </td>
                  <td className="py-2.5 px-3 font-bold text-slate-900">{st.name}</td>
                  <td className="py-2.5 px-3 text-center font-bold text-slate-600">
                    {classes.find(c => c.id === st.classId)?.name}
                  </td>
                  <td className="py-2.5 px-3 text-center font-mono text-blue-700 font-bold">{st.mosqueCount}</td>
                  <td className="py-2.5 px-3 text-center font-mono">{st.mosqueRate}%</td>
                  <td className="py-2.5 px-3 text-center font-mono font-black text-emerald-800 text-sm">
                    <span>{st.totalPoints}</span>
                    <span className="block text-[10px] font-normal text-slate-500">
                      حلقات {st.rubricPoints} + صلاة {st.prayerPoints}
                    </span>
                  </td>
                </tr>
              ))}
              {studentStatsList.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-400">
                    لا يوجد طلاب مطابقين للتصفية المحددة.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ==========================================
// Component: AttendanceRegister (With Multi-Class Filters)
// ==========================================
function AttendanceRegister({ students, classes, currentUser, isGeneralSupervisor, onToggleAttendance, activeCenterDays, onToggleCenterDay }) {
  const [selectedDay, setSelectedDay] = useState(activeCenterDays[0]);
  const userSettings = useUserSettings();
  const [selectedClassIds, setSelectedClassIds] = useState(
    isGeneralSupervisor ? getDefaultClassFilter(userSettings.defaultClassId, classes) : [currentUser?.assignedClassId || classes[0]?.id]
  );

  useEffect(() => {
    if (!activeCenterDays.includes(selectedDay)) setSelectedDay(activeCenterDays[0]);
  }, [activeCenterDays, selectedDay]);

  useEffect(() => {
    if (isGeneralSupervisor) {
      setSelectedClassIds(getDefaultClassFilter(userSettings.defaultClassId, classes));
    } else {
      setSelectedClassIds(currentUser?.assignedClassId ? [currentUser.assignedClassId] : []);
    }
  }, [isGeneralSupervisor, currentUser?.assignedClassId, userSettings.defaultClassId]);

  const toggleClassFilter = (classId) => {
    if (classId === 'all') {
      setSelectedClassIds(['all']);
      return;
    }
    let updated = selectedClassIds.filter(id => id !== 'all');
    if (updated.includes(classId)) {
      updated = updated.filter(id => id !== classId);
      if (updated.length === 0) updated = ['all'];
    } else {
      updated.push(classId);
    }
    setSelectedClassIds(updated);
  };

  const filteredStudents = useMemo(() => {
    const approved = students.filter(s => s.status === 'approved');
    if (selectedClassIds.includes('all')) {
      return isGeneralSupervisor
        ? approved
        : approved.filter(s => String(s.classId) === String(currentUser?.assignedClassId));
    }
    return approved.filter(s => selectedClassIds.some(id => String(id) === String(s.classId)));
  }, [students, selectedClassIds, isGeneralSupervisor, currentUser]);

  const attendanceStats = useMemo(() => {
    const counts = { present: 0, absent: 0, excused: 0, late: 0 };
    filteredStudents.forEach((student) => {
      if (currentWeekDate(selectedDay) > toISODate()) return; // future day: not counted
      const status = attendanceFor(student, selectedDay) || 'absent';
      counts[status] = (counts[status] || 0) + 1;
    });
    return {
      ...counts,
      rate: filteredStudents.length
        ? Math.round(((counts.present + counts.late) / filteredStudents.length) * 100)
        : 0
    };
  }, [filteredStudents, selectedDay]);

  const markAll = (status) => {
    filteredStudents.forEach((student) => onToggleAttendance(student.id, selectedDay, status));
  };

  const statusMeta = {
    present: { label: 'حاضر ✓', className: 'bg-emerald-100 text-emerald-900 hover:bg-emerald-200' },
    absent: { label: 'غائب ✗', className: 'bg-rose-100 text-rose-800 hover:bg-rose-200' },
    excused: { label: 'مستأذن بعذر', className: 'bg-amber-100 text-amber-900 hover:bg-amber-200' },
    late: { label: 'متأخر ⏱', className: 'bg-sky-100 text-sky-900 hover:bg-sky-200' }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white p-4 md:p-6 rounded-3xl border border-slate-200 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-black text-slate-900 flex items-center gap-2">
              <Calendar className="w-5 h-5 text-emerald-800" />
              <span>سجل دوام وحضور الطلاب الأسبوعي</span>
            </h2>
            <p className="text-xs text-slate-500 mt-1">تسجيل حضور وغياب الطلاب مع إمكانية التحديد المتعدد للشُعب.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
            <span className="bg-slate-100 text-slate-600 px-3 py-1.5 rounded-2xl">
              عدد الطلاب المعروضين: {filteredStudents.length}
            </span>
            <button type="button" onClick={() => window.print()} className="px-3 py-1.5 rounded-2xl bg-slate-800 text-white hover:bg-slate-700">
              طباعة الكشف
            </button>
          </div>
        </div>

        {isGeneralSupervisor && (
          <CenterDaysControl
            activeCenterDays={activeCenterDays}
            onToggle={onToggleCenterDay}
          />
        )}

        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
          <span className="text-xs font-bold text-slate-700">اليوم المحدد:</span>
          {activeCenterDays.map((day) => (
            <button
              key={day}
              type="button"
              onClick={() => setSelectedDay(day)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold ${selectedDay === day ? 'bg-emerald-800 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
            >
              {day}
            </button>
          ))}
          <button type="button" onClick={() => markAll('present')} className="px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-900 hover:bg-emerald-100 text-xs font-bold">
            تحضير الكل حاضر ✓
          </button>
          <button type="button" onClick={() => markAll('absent')} className="px-3 py-1.5 rounded-xl bg-rose-50 text-rose-800 hover:bg-rose-100 text-xs font-bold">
            تحديد الكل غائب
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 border-t border-slate-100 pt-3 text-center text-xs">
          {[
            ['حاضر', attendanceStats.present, 'text-emerald-800'],
            ['غائب', attendanceStats.absent, 'text-rose-700'],
            ['بعذر', attendanceStats.excused, 'text-amber-800'],
            ['متأخر', attendanceStats.late, 'text-sky-800'],
            ['نسبة الحضور', `${attendanceStats.rate}%`, 'text-slate-800']
          ].map(([label, value, color]) => (
            <div key={label} className="rounded-xl bg-slate-50 p-2">
              <div className={`font-black ${color}`}>{value}</div>
              <div className="text-slate-500 mt-0.5">{label}</div>
            </div>
          ))}
        </div>

        {/* Multi-Select Pills for Classes in Attendance */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
          <span className="text-xs font-bold text-slate-700 ml-2">تصفية الشُعب:</span>
          {isGeneralSupervisor && (
            <button
              type="button"
              onClick={() => toggleClassFilter('all')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                selectedClassIds.includes('all')
                  ? 'bg-emerald-800 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              كل الشُعب
            </button>
          )}

          {classes.map((cls) => {
            const isAssigned = isGeneralSupervisor || cls.id === currentUser?.assignedClassId;
            if (!isAssigned) return null;
            const isSelected = selectedClassIds.includes(cls.id) || (selectedClassIds.includes('all') && isGeneralSupervisor);
            const count = students.filter(s => s.classId === cls.id && s.status === 'approved').length;

            return (
              <button
                key={cls.id}
                type="button"
                onClick={() => isGeneralSupervisor && toggleClassFilter(cls.id)}
                disabled={!isGeneralSupervisor}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 ${
                  isSelected && !selectedClassIds.includes('all')
                    ? 'bg-emerald-800 text-white shadow-xs ring-2 ring-emerald-600/30'
                    : selectedClassIds.includes('all')
                    ? 'bg-emerald-50 text-emerald-900 border border-emerald-200'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <span>{cls.name}</span>
                <span className="text-[10px] font-mono opacity-80">({count})</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="bg-white rounded-3xl border border-slate-200 overflow-hidden shadow-xs">
        <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch">
          <table data-stack data-stack-title="0" data-stack-wide="1" className="w-full text-center text-xs rt-grid rt-cols-3">
            <thead className="bg-slate-100/80 text-slate-600 font-bold">
              <tr>
                <th className="py-2.5 px-3 text-right">اسم الطالب</th>
                <th className="py-2.5 px-3 text-right">الشعبة</th>
                {activeCenterDays.map(d => (
                  <th key={d} className="py-2.5 px-2">{d}<span className="block text-[10px] font-normal text-slate-400">{currentWeekDate(d).slice(5)}</span></th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredStudents.map(st => (
                <tr key={st.id} className="hover:bg-slate-50/70">
                  <td className="py-2.5 px-3 text-right font-bold text-slate-900">{st.name}</td>
                  <td className="py-2.5 px-3 text-right text-slate-600">
                    {classes.find(c => c.id === st.classId)?.name}
                  </td>
                  {activeCenterDays.map(day => {
                    const isFuture = currentWeekDate(day) > toISODate();
                    const status = attendanceFor(st, day) || 'absent';
                    const meta = statusMeta[status] || statusMeta.absent;
                    return (
                      <td key={day} className="py-2.5 px-2">
                        <button
                          type="button"
                          disabled={isFuture}
                          onClick={() => onToggleAttendance(st.id, day)}
                          className={`px-3 py-1 rounded-xl text-xs font-bold transition-all ${isFuture ? 'bg-slate-100 text-slate-400' : meta.className}`}
                        >
                          {isFuture ? '—' : meta.label}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
              {filteredStudents.length === 0 && (
                <tr>
                  <td colSpan={activeCenterDays.length + 2} className="py-8 text-center text-slate-400">
                    لا يوجد طلاب في الشُعب المختارة حالياً.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ==========================================
// Component: TuitionManagementView
// ==========================================
const AUDIT_ACTION_LABELS = {
  CREATE: 'إضافة', UPDATE: 'تعديل', DELETE: 'حذف', ROLE_CHANGE: 'تغيير دور',
  PASSWORD_CHANGE: 'تغيير كلمة المرور', PASSWORD_CHANGE_FAILED: 'محاولة تغيير فاشلة'
};

function AuditLogView({ userId }) {
  const PAGE_SIZE = 50;
  const [filters, setFilters] = useState({ action: '', actor: '', from: '', to: '' });
  const [page, setPage] = useState(0);
  const [refreshKey, setRefreshKey] = useState(0);
  const [rows, setRows] = useState([]);
  const [actors, setActors] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const setFilter = (patch) => { setFilters(prev => ({ ...prev, ...patch })); setPage(0); };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError('');
      try {
        const { data, error: rpcError } = await supabase.rpc('list_audit_logs', {
          p_actor_id: userId,
          p_action_type: filters.action || null,
          p_filter_actor_id: filters.actor || null,
          p_from: filters.from ? parseISODate(filters.from).toISOString() : null,
          p_to: filters.to ? addDays(parseISODate(filters.to), 1).toISOString() : null, // end date inclusive
          p_limit: PAGE_SIZE,
          p_offset: page * PAGE_SIZE
        });
        if (rpcError) throw rpcError;
        const result = Array.isArray(data) ? data[0] : data;
        if (!result?.success) throw new Error(result?.message || 'تعذر تحميل سجل العمليات.');
        if (cancelled) return;
        setRows(result.rows || []);
        setActors(result.actors || []);
        setTotal(Number(result.total) || 0);
      } catch (err) {
        if (!cancelled) setError(err.message || 'تعذر تحميل سجل العمليات.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [userId, filters, page, refreshKey]);

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const field = 'min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm';
  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-3xl border border-slate-200 bg-white p-4 md:p-6 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-black text-slate-900">سجل العمليات</h2>
          <button type="button" onClick={() => setRefreshKey(k => k + 1)} className="rounded-xl bg-slate-100 px-3 text-xs font-bold text-slate-700 hover:bg-slate-200">تحديث</button>
        </div>
        <p className="text-xs text-slate-500">للقراءة فقط. يظهر لمدير النظام ومسؤول المركز.</p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
          <select value={filters.action} onChange={e => setFilter({ action: e.target.value })} className={field}>
            <option value="">كل أنواع العمليات</option>
            {Object.entries(AUDIT_ACTION_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <select value={filters.actor} onChange={e => setFilter({ actor: e.target.value })} className={field}>
            <option value="">كل المستخدمين</option>
            {actors.map(actor => <option key={actor.id} value={actor.id}>{actor.name}</option>)}
          </select>
          <label className="block text-xs text-slate-600">من تاريخ<input type="date" value={filters.from} onChange={e => setFilter({ from: e.target.value })} className={field} /></label>
          <label className="block text-xs text-slate-600">إلى تاريخ<input type="date" value={filters.to} onChange={e => setFilter({ to: e.target.value })} className={field} /></label>
        </div>
      </div>

      {error && <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div>}
      <div className="space-y-2">
        {rows.map(row => (
          <article key={row.id} className="rounded-2xl border border-slate-200 bg-white p-3 text-sm shadow-2xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-black ${
                row.action_type === 'DELETE' || row.action_type === 'PASSWORD_CHANGE_FAILED' ? 'bg-rose-100 text-rose-800'
                  : row.action_type === 'CREATE' ? 'bg-emerald-100 text-emerald-800'
                    : row.action_type === 'ROLE_CHANGE' || row.action_type === 'PASSWORD_CHANGE' ? 'bg-purple-100 text-purple-800'
                      : 'bg-sky-100 text-sky-800'}`}>
                {AUDIT_ACTION_LABELS[row.action_type] || row.action_type}
              </span>
              <time className="text-[11px] text-slate-500">{new Date(row.created_at).toLocaleString('ar-JO')}</time>
            </div>
            <p className="mt-1 font-bold text-slate-900">{row.summary_ar}</p>
            <p className="text-[11px] text-slate-500">{row.actor_name} · {ROLE_LABELS[normalizeRole(row.actor_role)] || row.actor_role}</p>
            {(row.old_data || row.new_data) && (
              <details className="mt-1 text-[11px] text-slate-600">
                <summary className="cursor-pointer">التفاصيل</summary>
                <pre dir="ltr" className="mt-1 overflow-x-auto rounded-xl bg-slate-50 p-2">{JSON.stringify({ old: row.old_data, new: row.new_data }, null, 2)}</pre>
              </details>
            )}
          </article>
        ))}
        {!loading && rows.length === 0 && !error && <p className="py-8 text-center text-sm text-slate-400">لا توجد عمليات مطابقة.</p>}
        {loading && <p className="py-4 text-center text-sm text-slate-400">جارٍ التحميل…</p>}
      </div>
      <div className="flex items-center justify-between text-xs font-bold">
        <button type="button" disabled={page === 0} onClick={() => setPage(p => p - 1)} className="rounded-xl bg-slate-100 px-4 py-2 disabled:opacity-40">السابق</button>
        <span className="text-slate-500">صفحة {page + 1} من {pages} · {total} عملية</span>
        <button type="button" disabled={page + 1 >= pages} onClick={() => setPage(p => p + 1)} className="rounded-xl bg-slate-100 px-4 py-2 disabled:opacity-40">التالي</button>
      </div>
    </div>
  );
}

function ChangePasswordCard({ userId }) {
  const empty = { current: '', next: '', confirm: '' };
  const [form, setForm] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const submit = async (event) => {
    event.preventDefault();
    setMessage(null);
    if (form.next.length < 8) return setMessage({ ok: false, text: 'كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل.' });
    if (form.next !== form.confirm) return setMessage({ ok: false, text: 'تأكيد كلمة المرور غير مطابق.' });
    if (form.next === form.current) return setMessage({ ok: false, text: 'كلمة المرور الجديدة يجب أن تختلف عن الحالية.' });
    setBusy(true);
    try {
      const { data, error } = await supabase.rpc('change_own_password', {
        p_user_id: userId, p_old_password: form.current, p_new_password: form.next
      });
      if (error) throw error;
      const result = Array.isArray(data) ? data[0] : data;
      if (!result?.success) throw new Error(result?.message || 'تعذر تغيير كلمة المرور.');
      setForm(empty);
      setMessage({ ok: true, text: 'تم تغيير كلمة المرور بنجاح.' });
    } catch (err) {
      setMessage({ ok: false, text: err.message || 'تعذر تغيير كلمة المرور.' });
    } finally {
      setBusy(false);
    }
  };
  const input = 'min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3';
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-black text-emerald-900">تغيير كلمة المرور</h3>
      <form onSubmit={submit} className="space-y-2 rounded-2xl border border-slate-200 bg-white p-3">
        <input type="password" autoComplete="current-password" required placeholder="كلمة المرور الحالية" value={form.current} onChange={e => setForm({ ...form, current: e.target.value })} className={input} />
        <input type="password" autoComplete="new-password" required minLength={8} maxLength={72} placeholder="كلمة المرور الجديدة (8 أحرف على الأقل)" value={form.next} onChange={e => setForm({ ...form, next: e.target.value })} className={input} />
        <input type="password" autoComplete="new-password" required placeholder="تأكيد كلمة المرور الجديدة" value={form.confirm} onChange={e => setForm({ ...form, confirm: e.target.value })} className={input} />
        {message && <p className={`text-xs font-bold ${message.ok ? 'text-emerald-700' : 'text-rose-700'}`}>{message.text}</p>}
        <button type="submit" disabled={busy} className="min-h-11 w-full rounded-xl bg-emerald-800 text-sm font-black text-white disabled:opacity-50">
          {busy ? 'جارٍ الحفظ…' : 'تغيير كلمة المرور'}
        </button>
      </form>
    </section>
  );
}

function TuitionManagementView({ students, classes, onToggleTuition }) {
  const approvedStudents = useMemo(() => students.filter(s => s.status === 'approved'), [students]);

  const stats = useMemo(() => {
    const totalDue = approvedStudents.length * 15;
    const paidStudents = approvedStudents.filter(s => s.tuitionPaid);
    const totalCollected = paidStudents.length * 15;
    return { totalDue, totalCollected, paidCount: paidStudents.length };
  }, [approvedStudents]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-4 md:p-6 rounded-3xl border border-slate-200 shadow-xs">
        <div>
          <h2 className="text-lg font-black text-slate-900 flex items-center gap-2">
            <DollarSign className="w-5 h-5 text-emerald-800" />
            <span>الرسوم الشهرية وسندات القبض (15 د.أ شهرياً)</span>
          </h2>
          <p className="text-xs text-slate-500 mt-1">خاص بمسؤول المركز ومدير النظام لمتابعة تحصيل الاشتراكات وإصدار الإيصالات.</p>
        </div>
        <div className="flex items-center gap-4 text-xs font-bold font-mono">
          <div className="bg-emerald-50 text-emerald-900 px-3 py-1.5 rounded-2xl border border-emerald-200">
            المحصل: {stats.totalCollected} د.أ ({stats.paidCount} طالب)
          </div>
          <div className="bg-slate-100 text-slate-700 px-3 py-1.5 rounded-2xl">
            المتوقع: {stats.totalDue} د.أ
          </div>
        </div>
      </div>

      <div className="bg-white rounded-3xl border border-slate-200 overflow-hidden shadow-xs">
        <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch">
          <table data-stack data-stack-title="1" data-stack-wide="5" className="w-full text-right text-xs rt-grid">
            <thead className="bg-slate-100 text-slate-700 font-bold">
              <tr>
                <th className="py-2.5 px-3">#</th>
                <th className="py-2.5 px-3">اسم الطالب</th>
                <th className="py-2.5 px-3 text-center">الشعبة</th>
                <th className="py-2.5 px-3 text-center">الرسم الشهري</th>
                <th className="py-2.5 px-3 text-center">حالة السداد</th>
                <th className="py-2.5 px-3 text-center">الإجراء</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {approvedStudents.map((st, idx) => (
                <tr key={st.id} className="hover:bg-slate-50/60">
                  <td className="py-2.5 px-3 font-mono text-slate-400">{idx + 1}</td>
                  <td className="py-2.5 px-3 font-bold text-slate-900">{st.name}</td>
                  <td className="py-2.5 px-3 text-center font-bold text-slate-600">
                    {classes.find(c => c.id === st.classId)?.name}
                  </td>
                  <td className="py-2.5 px-3 text-center font-mono font-bold">15 دينار أردني</td>
                  <td className="py-2.5 px-3 text-center">
                    {st.tuitionPaid ? (
                      <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-900 font-bold text-[10px]">
                        مسدد بالكامل ✓
                      </span>
                    ) : (
                      <span className="px-2.5 py-0.5 rounded-full bg-rose-100 text-rose-800 font-bold text-[10px]">
                        ذمة غير مسددة
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-center">
                    <button
                      type="button"
                      onClick={() => onToggleTuition(st.id)}
                      className={`px-3 py-1 rounded-xl text-xs font-bold transition-all ${
                        st.tuitionPaid
                          ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                          : 'bg-emerald-800 text-white hover:bg-emerald-900'
                      }`}
                    >
                      {st.tuitionPaid ? 'إلغاء التوريد' : 'قبض الرسوم 15 د.أ'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ==========================================
// Component: StaffSelfAttendanceView
// ==========================================
function DashboardView({ students, classes, shifts, announcements, supervisors, currentUser, isGeneralSupervisor, activeCenterDays, setActiveTab, onCreateAnnouncement, onDeleteAnnouncement, onMarkAnnouncementRead, readAnnouncementIds, onSaveWelcomeDua, welcomeDua, onStartShift, onEndShift }) {
  const dates = formatLiveDates();
  const { canViewPayments } = useAccess();
  const today = toISODate();
  const weekday = getTodayArabicDay();
  const approved = students.filter(student => student.status === 'approved');
  const shift = shifts.find(item => String(item.supervisorId) === String(currentUser?.supervisorId) && item.date === today);
  const sessionDay = activeCenterDays.includes(weekday) ? weekday : activeCenterDays[activeCenterDays.length - 1];
  const presentStudents = approved.filter(student => ['present', 'late'].includes(attendanceFor(student, sessionDay)));
  const absentStudents = approved.filter(student => attendanceFor(student, sessionDay) === 'absent');
  const collectedAmount = !canViewPayments ? 0 : approved.reduce((sum, student) => sum + (student.tuitionPaid ? Number(student.tuitionAmount) || 15 : 0), 0);
  const averageMemorized = approved.length
    ? (approved.reduce((sum, student) => sum + (Number(student.juzMemorized) || 0), 0) / approved.length).toFixed(1)
    : '0.0';
  const consecutiveAbsentStudents = approved.map(student => {
    let longest = 0;
    let current = 0;
    activeCenterDays.forEach(day => {
      current = attendanceFor(student, day) === 'absent' ? current + 1 : 0;
      longest = Math.max(longest, current);
    });
    return { ...student, consecutiveAbsences: longest };
  }).filter(student => student.consecutiveAbsences >= 3);
  const quickCards = [
    { id: 'attendance', label: 'سجل حضور وغياب الحلقة', description: 'رصد الحضور بنقرة واحدة، جدول أيام الدوام، والتبديل بين الشُعب.', icon: Calendar },
    { id: 'passport', label: 'جواز سفر الطالب والتقييم', description: 'متابعة الصلوات للأسبوع كاملاً، التسميع اليومي، وتحديد تواريخ الأقسام.', icon: BookOpen },
    canViewPayments
      ? { id: 'tuition', label: 'إدارة الرسوم والاشتراكات', description: 'متابعة التحصيل وإدارة الاشتراكات بالدينار الأردني.', icon: DollarSign }
      : { id: 'analytics', label: 'لوحة الإحصائيات والترتيب', description: 'تحليل أداء الطلاب ومتابعة لوحة الشرف.', icon: BarChart3 }
  ];
  if (isGeneralSupervisor) quickCards.push({ id: 'supervisors', label: 'شؤون الكادر ودوام المشرفين', description: 'إدارة المشرفين ومراجعة سجلات الدوام.', icon: Shield });
  const visible = announcements.filter(item => (isGeneralSupervisor || (item.audience || 'staff') !== 'parents') && (item.target_type === 'all' || (item.target_type === 'personal' && String(item.target_supervisor_id) === String(currentUser?.supervisorId))));
  const [form, setForm] = useState({ title: '', content: '', targetType: 'all', targetSupervisorId: '', priority: 'normal', audience: 'staff' });
  const [isDuaEditing, setIsDuaEditing] = useState(false);
  const [draftDua, setDraftDua] = useState(welcomeDua);
  const submit = async event => {
    event.preventDefault();
    await onCreateAnnouncement(form);
    setForm({ title: '', content: '', targetType: 'all', targetSupervisorId: '', priority: 'normal', audience: 'staff' });
  };
  return (
    <div className="space-y-6">
      <section className="bg-gradient-to-l from-emerald-950 via-emerald-900 to-teal-950 rounded-3xl p-6 sm:p-8 text-white shadow-xl flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-6">
        <div className="space-y-4">
          <span className="inline-flex items-center gap-2 rounded-full bg-amber-400/15 border border-amber-300/30 px-3 py-1 text-xs font-bold text-amber-200"><Sparkles className="w-4 h-4" />{ROLE_LABELS[normalizeRole(currentUser?.role)] || 'مشرف الحلقة'}</span>
          <h2 className="text-2xl sm:text-3xl font-black">أهلاً وسهلاً بك، {currentUser?.name}</h2>
          <p className="max-w-2xl text-sm leading-7 text-emerald-100">مرحباً بك في لوحة القيادة لمركز ريحان القرآني. {canViewPayments ? 'يمكنك متابعة رصد الحضور، إدارة الاشتراكات بالدينار الأردني بدقة، وتعديل وتحديث الشُعب والكادر.' : 'يمكنك متابعة رصد الحضور وتعديل وتحديث الشُعب والكادر.'}</p>
          <div className="text-xs font-bold text-amber-200">{dates.hijri} · {dates.gregorian}</div>
        </div>
        <div className="bg-emerald-950/60 border border-emerald-700/60 rounded-2xl p-4 min-w-[280px] space-y-3">
          <div className="flex items-center justify-between text-sm font-black"><span className="flex items-center gap-2"><Clock className="w-4 h-4 text-amber-300" />إثبات دوام المشرف اليوم</span><span className="text-[11px] text-emerald-200">{today}</span></div>
          {!shift && <button type="button" onClick={onStartShift} className="w-full rounded-xl bg-emerald-500 hover:bg-emerald-400 text-emerald-950 font-black py-3 flex items-center justify-center gap-2"><CheckCircle2 className="w-5 h-5" />بدء الدوام (تسجيل الحضور)</button>}
          {shift && !shift.endTime && <><p className="text-xs text-emerald-100">بدأ الدوام في <strong className="text-white font-mono">{shift.startTime}</strong></p><button type="button" onClick={() => onEndShift(shift.id)} className="w-full rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-black py-3 flex items-center justify-center gap-2"><LogOut className="w-5 h-5" />إنهاء الدوام والانصراف</button></>}
          {shift?.endTime && <div className="rounded-xl bg-emerald-800/80 px-3 py-3 text-center text-sm font-bold text-emerald-100">تم إثبات دوام اليوم بنجاح ✓</div>}
        </div>
      </section>
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          [Users, isGeneralSupervisor ? 'إجمالي طلاب المركز' : 'طلاب الشُعبة', `${approved.length} طالب`, `موزعين على ${isGeneralSupervisor ? classes.length : 1} شُعب`, 'text-emerald-800'],
          [CheckCircle2, 'حضور جلسة اليوم', `${presentStudents.length} طالب`, `جلسة ${sessionDay} (${today.slice(8, 10)}/${today.slice(5, 7)})`, 'text-emerald-600'],
          [XCircle, 'غياب جلسة اليوم', `${absentStudents.length} طالب`, `${absentStudents.length} طلاب في سجل الغياب`, 'text-rose-600'],
          [canViewPayments ? DollarSign : BookOpen, canViewPayments ? 'الاشتراكات المحصلة' : 'متوسط أجزاء الحفظ في الشُعبة', canViewPayments ? `${collectedAmount} د.أ` : `${averageMemorized} جزء`, canViewPayments ? 'الرسم الثابت 15 د.أ شهرياً' : 'متوسط الأجزاء المحفوظة للطلاب', canViewPayments ? 'text-amber-600' : 'text-blue-600']
        ].map(([Icon, label, value, note, color]) => <div key={label} className="bg-white rounded-3xl border border-slate-200 p-4 md:p-6 shadow-xs flex items-start gap-3"><div className={`rounded-2xl bg-slate-50 p-3 ${color}`}><Icon className="w-6 h-6" /></div><div><p className="text-xs text-slate-500 font-bold">{label}</p><strong className="block text-2xl font-black text-slate-900 mt-1">{value}</strong><span className="text-[11px] text-emerald-700 font-bold">{note}</span></div></div>)}
      </section>
      {consecutiveAbsentStudents.length > 0 && <section className="bg-rose-50/90 border border-rose-200 rounded-3xl p-4 md:p-6"><div className="flex flex-wrap items-center justify-between gap-3"><h3 className="text-base font-black text-rose-900 flex items-center gap-2"><AlertCircle className="w-5 h-5" />تنبيه عاجل: طلاب تجاوزوا 3 أيام غياب متصل</h3><span className="rounded-full bg-rose-600 text-white px-3 py-1.5 text-xs font-black">{consecutiveAbsentStudents.length} طلاب بحاجة لمتابعة ولي الأمر</span></div><div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 mt-4">{consecutiveAbsentStudents.map(student => <div key={student.id} className="bg-white rounded-2xl p-3 border border-rose-100 flex items-center justify-between gap-2"><div><p className="font-black text-slate-900 text-sm">{student.name}</p><p className="text-[11px] text-slate-500 mt-1">هاتف: {student.guardianPhone || 'غير مسجل'}</p></div><span className="rounded-full bg-rose-100 text-rose-800 px-2 py-1 text-[11px] font-black">{student.consecutiveAbsences} أيام</span></div>)}</div></section>}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-4">{quickCards.map(card => { const Icon = card.icon; return <button key={card.id} type="button" onClick={() => setActiveTab(card.id)} className="text-right bg-white rounded-3xl border border-slate-200 p-4 md:p-6 shadow-xs hover:-translate-y-0.5 hover:border-emerald-300 transition-all"><Icon className="w-6 h-6 text-emerald-800 mb-4" /><h3 className="font-black text-slate-900">{card.label}</h3><p className="text-xs text-slate-500 leading-6 mt-2">{card.description}</p></button>; })}</section>
      {isGeneralSupervisor && <section className="bg-white rounded-3xl border border-slate-200 p-4 md:p-6 shadow-xs"><div className="flex items-center justify-between gap-3"><div><h3 className="font-black text-slate-900">دعاء الدخول للمركز</h3><p className="text-xs text-slate-500 mt-1">يظهر قبل الدخول إلى المنظومة.</p></div><button type="button" onClick={() => { setDraftDua(welcomeDua); setIsDuaEditing(true); }} className="px-3 py-2 rounded-xl bg-emerald-800 text-white text-xs font-bold">تعديل دعاء الدخول للمركز</button></div><p className="mt-3 text-sm text-emerald-900 leading-7">{welcomeDua}</p></section>}
      <div className="grid lg:grid-cols-3 gap-5">
        {isGeneralSupervisor && <form onSubmit={submit} className="bg-white rounded-3xl border border-slate-200 p-4 md:p-6 space-y-3"><h3 className="font-black">نشر تعميم أو ملاحظة</h3><input required placeholder="العنوان" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} className="w-full px-3 py-2 border rounded-xl" /><textarea required placeholder="المحتوى" value={form.content} onChange={e => setForm({ ...form, content: e.target.value })} className="w-full px-3 py-2 border rounded-xl min-h-24" /><select value={form.targetType} onChange={e => setForm({ ...form, targetType: e.target.value })} className="w-full px-3 py-2 border rounded-xl"><option value="all">تعميم عام لجميع المشرفين</option><option value="personal">ملاحظة خاصة</option></select>{form.targetType === 'all' && <select value={form.audience} onChange={e => setForm({ ...form, audience: e.target.value })} className="w-full px-3 py-2 border rounded-xl"><option value="staff">المشرفين فقط</option><option value="all">الجميع</option><option value="parents">أولياء الأمور</option></select>}{form.targetType === 'personal' && <select required value={form.targetSupervisorId} onChange={e => setForm({ ...form, targetSupervisorId: e.target.value })} className="w-full px-3 py-2 border rounded-xl"><option value="">اختر المشرف</option>{supervisors.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>}<select value={form.priority} onChange={e => setForm({ ...form, priority: e.target.value })} className="w-full px-3 py-2 border rounded-xl"><option value="normal">عادي</option><option value="important">هام</option><option value="urgent">عاجل</option></select><button className="w-full py-2 rounded-xl bg-emerald-800 text-white font-bold">نشر</button></form>}
        <div className={`${isGeneralSupervisor ? 'lg:col-span-2' : 'lg:col-span-3'} bg-white rounded-3xl border border-slate-200 p-4 md:p-6`}><h3 className="font-black mb-4">التعاميم والملاحظات الإدارية</h3><div className="space-y-3">{visible.map(item => <article key={item.id} className={`rounded-2xl border p-4 ${readAnnouncementIds.includes(item.id) ? 'border-slate-100' : 'border-amber-300 bg-amber-50/40'}`}><div className="flex justify-between gap-2"><h4 className="font-black">{item.title}</h4><div className="flex items-center gap-2"><span className="text-xs text-amber-700">{item.priority === 'urgent' ? 'عاجل' : item.priority === 'important' ? 'هام' : 'عادي'}</span>{!readAnnouncementIds.includes(item.id) && <span className="text-[10px] bg-rose-500 text-white rounded-full px-2 py-0.5 font-black">جديد ✨</span>}</div></div>{item.target_type === 'personal' && <span className="inline-block mt-1 text-[10px] bg-purple-100 text-purple-800 px-2 py-0.5 rounded-full">ملاحظة خاصة لك</span>}<p className="text-sm text-slate-600 mt-2 whitespace-pre-wrap">{item.content}</p><div className="flex items-center gap-3 mt-2">{!readAnnouncementIds.includes(item.id) && <button type="button" onClick={() => onMarkAnnouncementRead(item.id)} className="text-xs text-emerald-700 font-bold">تمت القراءة ✓</button>}{isGeneralSupervisor && <button type="button" onClick={() => onDeleteAnnouncement(item.id)} className="text-xs text-rose-700 font-bold">حذف</button>}</div></article>)}{visible.length === 0 && <p className="text-sm text-slate-400">لا توجد تعاميم حالياً.</p>}</div></div>
      </div>
      {isDuaEditing && <div className="fixed inset-0 z-[80] bg-slate-950/60 flex items-center justify-center p-4"><form onSubmit={async event => { event.preventDefault(); await onSaveWelcomeDua(draftDua); setIsDuaEditing(false); }} className="bg-white rounded-3xl p-4 md:p-6 w-full max-w-lg space-y-4"><h3 className="font-black text-slate-900">تعديل دعاء الدخول للمركز</h3><textarea value={draftDua} onChange={event => setDraftDua(event.target.value)} required className="w-full min-h-32 rounded-2xl border border-slate-200 p-3 text-sm leading-7" /><div className="flex justify-end gap-2"><button type="button" onClick={() => setIsDuaEditing(false)} className="px-4 py-2 rounded-xl bg-slate-100 font-bold">إلغاء</button><button type="submit" className="px-4 py-2 rounded-xl bg-emerald-800 text-white font-bold">حفظ الدعاء</button></div></form></div>}
    </div>
  );
}

function StaffSelfAttendanceView({ currentUser, shifts, onStartShift, onEndShift, onSubmitManualShift }) {
  const todayStr = new Date().toISOString().split('T')[0];

  const currentActiveShift = useMemo(() => {
    return shifts.find(sh => String(sh.supervisorId) === String(currentUser?.supervisorId) && !sh.endTime);
  }, [shifts, currentUser]);

  const hasShiftToday = useMemo(() => {
    return shifts.some(sh => String(sh.supervisorId) === String(currentUser?.supervisorId) && sh.date === todayStr);
  }, [shifts, currentUser, todayStr]);

  const [isManualModalOpen, setIsManualModalOpen] = useState(false);
  const [manualError, setManualError] = useState('');
  const [manualForm, setManualForm] = useState({
    date: todayStr,
    startTime: '15:30',
    endTime: '18:30'
  });

  const handleManualSubmit = (e) => {
    e.preventDefault();
    const [startHour, startMinute] = manualForm.startTime.split(':').map(Number);
    const [endHour, endMinute] = manualForm.endTime.split(':').map(Number);
    const duration = (endHour * 60 + endMinute) - (startHour * 60 + startMinute);
    const duplicateDate = shifts.some(
      sh => String(sh.supervisorId) === String(currentUser?.supervisorId) && sh.date === manualForm.date
    );
    if (duplicateDate) {
      setManualError('يوجد سجل دوام لهذا التاريخ مسبقاً.');
      return;
    }

    function DashboardView({ students, classes, shifts, announcements, supervisors, currentUser, isGeneralSupervisor, onCreateAnnouncement, onDeleteAnnouncement }) {
      const dates = formatLiveDates();
      const today = new Date().toISOString().split('T')[0];
      const todayWeekday = new Intl.DateTimeFormat('ar-SA', { weekday: 'long' }).format(new Date());
      const approvedStudents = students.filter(student => student.status === 'approved');
      const attendanceTotal = approvedStudents.length;
      const attendancePresent = approvedStudents.filter(student => ['present', 'late'].includes(student.attendanceRecords?.[todayWeekday])).length;
      const currentShift = shifts.find(shift => String(shift.supervisorId) === String(currentUser?.supervisorId) && shift.date === today);
      const visibleAnnouncements = announcements.filter(item => item.target_type === 'all' || (item.target_type === 'personal' && String(item.target_supervisor_id) === String(currentUser?.supervisorId)));
      const [form, setForm] = useState({ title: '', content: '', targetType: 'all', targetSupervisorId: '', priority: 'normal' });

      const submit = async event => {
        event.preventDefault();
        await onCreateAnnouncement(form);
        setForm({ title: '', content: '', targetType: 'all', targetSupervisorId: '', priority: 'normal' });
      };

      return (
        <div className="space-y-6">
          <div className="bg-white rounded-3xl border border-slate-200 p-4 md:p-6 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div><h2 className="text-xl font-black text-emerald-950">الرئيسية والتعاميم</h2><p className="text-xs text-slate-500 mt-1">مرحباً {currentUser?.name || 'بك'} في لوحة مركز ريحان</p></div>
              <div className="text-left text-xs font-bold text-emerald-900"><div>{dates.hijri}</div><div className="text-slate-500 mt-1">{dates.gregorian}</div></div>
            </div>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              ['إجمالي الطلاب المعتمدين', approvedStudents.length, Users],
              ['عدد الشُعب', classes.length, Layers],
              ['نسبة الحضور اليوم', `${attendanceTotal ? Math.round(attendancePresent / attendanceTotal * 100) : 0}%`, Calendar],
              ['دوام المشرف الحالي', currentShift ? (currentShift.endTime ? 'منتهٍ' : 'جارٍ الآن') : 'غير مسجل', Clock]
            ].map(([label, value, Icon]) => <div key={label} className="bg-white rounded-3xl border border-slate-200 p-4 md:p-6"><Icon className="w-5 h-5 text-emerald-800 mb-3" /><p className="text-xs text-slate-500">{label}</p><strong className="text-2xl font-black text-emerald-950">{value}</strong></div>)}
          </div>
          <div className="grid lg:grid-cols-3 gap-5">
            {isGeneralSupervisor && <form onSubmit={submit} className="bg-white rounded-3xl border border-slate-200 p-4 md:p-6 space-y-3">
              <h3 className="font-black text-slate-900">نشر تعميم أو ملاحظة</h3>
              <input required placeholder="عنوان التعميم" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} className="w-full px-3 py-2 border rounded-xl" />
              <textarea required placeholder="محتوى الرسالة" value={form.content} onChange={e => setForm({ ...form, content: e.target.value })} className="w-full px-3 py-2 border rounded-xl min-h-24" />
              <div className="grid grid-cols-2 gap-2"><select value={form.targetType} onChange={e => setForm({ ...form, targetType: e.target.value })} className="px-2 py-2 border rounded-xl"><option value="all">تعميم عام</option><option value="personal">ملاحظة خاصة</option></select><select disabled={form.targetType !== 'personal'} value={form.targetSupervisorId} onChange={e => setForm({ ...form, targetSupervisorId: e.target.value })} className="px-2 py-2 border rounded-xl"><option value="">اختر المشرف</option>{supervisors.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
              <select value={form.priority} onChange={e => setForm({ ...form, priority: e.target.value })} className="w-full px-3 py-2 border rounded-xl"><option value="normal">عادي</option><option value="important">هام</option><option value="urgent">عاجل</option></select>
              <button className="w-full py-2 rounded-xl bg-emerald-800 text-white font-bold">نشر التعميم</button>
            </form>}
            <div className={`${isGeneralSupervisor ? 'lg:col-span-2' : 'lg:col-span-3'} bg-white rounded-3xl border border-slate-200 p-4 md:p-6`}>
              <h3 className="font-black text-slate-900 mb-4">التعاميم والملاحظات الإدارية</h3>
              <div className="space-y-3">{visibleAnnouncements.map(item => <article key={item.id} className="rounded-2xl border border-slate-100 p-4"><div className="flex justify-between gap-2"><h4 className="font-black">{item.title}</h4><span className="text-[10px] font-bold text-amber-700">{item.priority === 'urgent' ? 'عاجل' : item.priority === 'important' ? 'هام' : 'عادي'}</span></div>{item.target_type === 'personal' && <span className="inline-block mt-1 text-[10px] bg-purple-100 text-purple-800 px-2 py-0.5 rounded-full">ملاحظة خاصة لك</span>}<p className="text-sm text-slate-600 mt-2 whitespace-pre-wrap">{item.content}</p>{isGeneralSupervisor && <button onClick={() => onDeleteAnnouncement(item.id)} className="text-xs text-rose-700 font-bold mt-2">حذف التعميم</button>}</article>)}{announcements.length === 0 && <p className="text-sm text-slate-400">لا توجد تعاميم حالياً.</p>}</div>
            </div>
          </div>
        </div>
      );
    }
    if (duration <= 0) {
      setManualError('يجب أن يكون وقت الانتهاء بعد وقت البدء.');
      return;
    }
    onSubmitManualShift(manualForm);
    setManualError('');
    setIsManualModalOpen(false);
  };

  return (
    <div className="space-y-6">
      <div className="bg-white p-4 md:p-6 rounded-3xl border border-slate-200 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-black text-slate-900 flex items-center gap-2">
            <Clock className="w-5 h-5 text-emerald-800" />
            <span>تسجيل دوامي (بصمة المشرف الذاتية)</span>
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            تسجيل الحضور والانصراف اليومي للمشرف {currentUser?.name || ''}.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setIsManualModalOpen(true)}
          className="px-3.5 py-2 rounded-2xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs flex items-center gap-1.5"
        >
          <FileText className="w-4 h-4" />
          <span>طلب تسجيل دوام يدوي</span>
        </button>
      </div>

      <div className="bg-white rounded-3xl border border-slate-200 p-5 md:p-8 text-center max-w-lg mx-auto space-y-5 shadow-xs">
        <div className="w-16 h-16 rounded-full bg-emerald-50 text-emerald-800 flex items-center justify-center mx-auto">
          <Clock className="w-8 h-8" />
        </div>

        <div>
          <h3 className="text-base font-black text-slate-900">
            {currentActiveShift ? 'أنت في فترة دوام حالياً' : 'ابدأ جلسة دوامك اليومي'}
          </h3>
          <p className="text-xs text-slate-500 mt-1">
            التاريخ: <span className="font-mono font-bold text-slate-700">{todayStr}</span>
          </p>
        </div>

        {currentActiveShift ? (
          <div className="space-y-3">
            <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-3 text-xs text-emerald-950 font-bold">
              بدأ الدوام في تمام الساعة: <span className="font-mono text-sm">{currentActiveShift.startTime}</span>
            </div>
            <button
              type="button"
              onClick={() => onEndShift(currentActiveShift.id)}
              className="w-full py-3 rounded-2xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-sm shadow-md transition-all flex items-center justify-center gap-2"
            >
              <LogOut className="w-4 h-4" />
              <span>إنهاء الدوام والانصراف</span>
            </button>
          </div>
        ) : (
          <div>
            {hasShiftToday ? (
              <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-xs text-amber-900 font-bold">
                لقد قمت بتسجيل دوام لهذا اليوم مسبقاً.
              </div>
            ) : (
              <button
                type="button"
                onClick={onStartShift}
                className="w-full py-3 rounded-2xl bg-emerald-800 hover:bg-emerald-900 text-white font-bold text-sm shadow-md transition-all flex items-center justify-center gap-2"
              >
                <LogIn className="w-4 h-4" />
                <span>بدء الدوام الآن</span>
              </button>
            )}
          </div>
        )}
      </div>

      {isManualModalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-3xl max-w-sm w-full p-4 md:p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b pb-3 border-slate-100">
              <h3 className="font-black text-slate-900 text-sm">طلب تسجيل دوام يدوي</h3>
              <button type="button" onClick={() => setIsManualModalOpen(false)} className="p-1 text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleManualSubmit} className="space-y-3 text-xs">
              <div className="bg-blue-50 border border-blue-200 rounded-xl p-2.5 text-blue-900 text-[11px]">
                سيتم إرسال الطلب للمشرف العام، ولن يُحتسب الدوام حتى يتم اعتماده رسمياً.
              </div>
              {manualError && (
                <div className="bg-rose-50 border border-rose-200 rounded-xl p-2.5 text-rose-800 text-[11px] font-bold">
                  {manualError}
                </div>
              )}
              <div>
                <label className="block text-slate-600 font-bold mb-1">التاريخ</label>
                <input
                  type="date"
                  required
                  value={manualForm.date}
                  onChange={(e) => setManualForm({ ...manualForm, date: e.target.value })}
                  className="w-full px-3 py-2 border rounded-xl"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-slate-600 font-bold mb-1">وقت البدء</label>
                  <input
                    type="time"
                    required
                    value={manualForm.startTime}
                    onChange={(e) => setManualForm({ ...manualForm, startTime: e.target.value })}
                    className="w-full px-3 py-2 border rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 font-bold mb-1">وقت الانتهاء</label>
                  <input
                    type="time"
                    required
                    value={manualForm.endTime}
                    onChange={(e) => setManualForm({ ...manualForm, endTime: e.target.value })}
                    className="w-full px-3 py-2 border rounded-xl"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsManualModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 font-bold"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-emerald-800 text-white hover:bg-emerald-900 font-bold"
                >
                  إرسال الطلب
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function LoginScreen({ onLogin, error, isSubmitting }) {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const handleSubmit = async (event) => {
    event.preventDefault();
    await onLogin(identifier, password);
  };

  return (
    <div dir="rtl" className="min-h-screen bg-emerald-950 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-6">
          <p className="text-amber-300 font-black text-lg tracking-wider mb-2">بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ</p>
          <div className="w-20 h-20 mx-auto rounded-3xl bg-amber-400 text-emerald-950 flex items-center justify-center shadow-2xl">
            <BookOpen className="w-10 h-10" />
          </div>
          <h1 className="mt-5 text-2xl font-black text-amber-300">مركز ريحان القرآني</h1>
          <p className="mt-2 text-sm text-emerald-200">تسجيل الدخول إلى منظومة الإدارة</p>
        </div>

        <form onSubmit={handleSubmit} className="bg-white rounded-3xl p-6 sm:p-8 shadow-2xl space-y-5">
          <div>
            <label htmlFor="login-identifier" className="block text-sm font-bold text-slate-700 mb-2">
              اسم المستخدم أو البريد الإلكتروني
            </label>
            <input
              id="login-identifier"
              type="text"
              autoComplete="username"
              required
              value={identifier}
              onChange={(event) => setIdentifier(event.target.value.trim())}
              placeholder="اسم المستخدم"
              className="w-full min-h-12 rounded-2xl border border-slate-200 px-4 text-left outline-none focus:border-emerald-600 focus:ring-4 focus:ring-emerald-100"
              dir="ltr"
            />
          </div>

          <div>
            <label htmlFor="login-password" className="block text-sm font-bold text-slate-700 mb-2">
              كلمة المرور
            </label>
            <div className="relative">
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className="w-full min-h-12 rounded-2xl border border-slate-200 px-4 pl-12 text-left outline-none focus:border-emerald-600 focus:ring-4 focus:ring-emerald-100"
                dir="ltr"
              />
              <button
                type="button"
                onClick={() => setShowPassword(value => !value)}
                className="absolute left-1 top-1 min-h-10 min-w-10 rounded-xl text-slate-500 hover:bg-slate-100"
                aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
              >
                {showPassword ? <EyeOff className="mx-auto w-5 h-5" /> : <Eye className="mx-auto w-5 h-5" />}
              </button>
            </div>
          </div>

          {error && (
            <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm leading-6 text-rose-800">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-5 h-5 mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full min-h-12 rounded-2xl bg-emerald-800 hover:bg-emerald-900 disabled:opacity-60 text-white font-black flex items-center justify-center gap-2"
          >
            <LogIn className="w-5 h-5" />
            <span>{isSubmitting ? 'جارٍ تسجيل الدخول...' : 'تسجيل الدخول'}</span>
          </button>
        </form>
      </div>
    </div>
  );
}

// ==========================================
// Main Application Component
// ==========================================
export default function App() {
  const [realUser, setCurrentUser] = useState(null);
  const [localSession, setLocalSession] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState('');
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [classes, setClasses] = useState([]);
  const [supervisors, setSupervisors] = useState([]);
  const [students, setStudents] = useState([]);
  const [shifts, setShifts] = useState([]);
  const [announcements, setAnnouncements] = useState([]);
  const [classSchedules, setClassSchedules] = useState([]);
  const [prayerTimes, setPrayerTimes] = useState([]);
  const [parents, setParents] = useState([]);
  const [termStartDate, setTermStartDate] = useState(null);
  const [parentNotifications, setParentNotifications] = useState([]);
  const [parentUnread, setParentUnread] = useState(0);
  const auditTimersRef = useRef({});
  const scheduleAlertTimersRef = useRef({});
  const [welcomeDua, setWelcomeDua] = useState(() => {
    try {
      return window.localStorage.getItem('rehan_welcome_dua') || DEFAULT_WELCOME_DUA;
    } catch (error) {
      console.error('Failed to restore welcome dua:', error);
      return DEFAULT_WELCOME_DUA;
    }
  });
  const [readAnnouncementIds, setReadAnnouncementIds] = useState([]);
  const [toastAnnouncement, setToastAnnouncement] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [actionError, setActionError] = useState('');
  const [actionNotice, setActionNotice] = useState('');

  // Trash Bin
  const [trashItems, setTrashItems] = useState([]);

  const [activeTab, setActiveTab] = useState('dashboard');
  const [activeStudentId, setActiveStudentId] = useState(null);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [activeCenterDays, setActiveCenterDays] = useState(() => {
    try {
      const savedDays = JSON.parse(window.localStorage.getItem('rehan_active_center_days') || 'null');
      return normalizeCenterDays(savedDays) || DEFAULT_CENTER_DAYS;
    } catch (error) {
      console.error('Failed to restore active center days:', error);
      return DEFAULT_CENTER_DAYS;
    }
  });

  // Modals
  const [isEnrollModalOpen, setIsEnrollModalOpen] = useState(false);
  const [editingStudent, setEditingStudent] = useState(null);
  const [confirmDeleteModal, setConfirmDeleteModal] = useState({ isOpen: false, item: null, type: null });
  const [isTrashModalOpen, setIsTrashModalOpen] = useState(false);
  const [previewConfig, setPreviewConfig] = useState(null);

  const canPreview = PREVIEW_ROLES.includes(normalizeRole(realUser?.role));
  const previewState = useMemo(() => (
    canPreview ? resolvePreview(previewConfig, { supervisors, parents, students, classes }) : null
  ), [canPreview, previewConfig, supervisors, parents, students, classes]);
  const isPreviewing = Boolean(previewState);
  const currentUser = previewState?.user || realUser;

  const effectiveRole = normalizeRole(currentUser?.role);
  const realRole = normalizeRole(realUser?.role);
  // Management-level access (every section and student): system admin, center manager, general supervisor.
  const isGeneralSupervisor = isManagementRole(effectiveRole);
  const isParent = effectiveRole === ROLES.PARENT;
  useEffect(() => () => {
    Object.values(auditTimersRef.current).forEach(timer => window.clearTimeout(timer));
    auditTimersRef.current = {};
    Object.values(scheduleAlertTimersRef.current).forEach(timer => window.clearTimeout(timer));
    scheduleAlertTimersRef.current = {};
  }, [realUser?.id]);
  // Money is visible to the two finance roles only.
  const canViewPayments = canRoleViewPayments(effectiveRole);
  const canViewAudit = [ROLES.SYSTEM_ADMIN, ROLES.CENTER_MANAGER].includes(effectiveRole);

  // Returns true (and tells the user) when a write must be blocked because preview mode is on.
  const guardPreview = () => {
    if (!isPreviewing) return false;
    setActionError('');
    setActionNotice(PREVIEW_BLOCKED_MESSAGE);
    return true;
  };

  const handleStartPreview = (config) => {
    setPreviewConfig(config);
    setActiveTab('dashboard');
    setIsEnrollModalOpen(false);
    setEditingStudent(null);
    setIsTrashModalOpen(false);
    setConfirmDeleteModal({ isOpen: false, item: null, type: null });
    setToastAnnouncement(null);
    setActionError('');
    setActionNotice('');
  };
  const handleEndPreview = () => handleStartPreview(null);

  useEffect(() => {
    if (actionNotice !== PREVIEW_BLOCKED_MESSAGE) return undefined;
    const timer = window.setTimeout(() => setActionNotice(''), 2500);
    return () => window.clearTimeout(timer);
  }, [actionNotice]);

  // ----- Access context + per-user settings (إعداداتي) -----
  const accessValue = useMemo(() => {
    const assignable = getAssignableRoles(effectiveRole);
    return {
      role: effectiveRole,
      canViewPayments,
      assignableRoles: assignable,
      canManageRole: (target) => assignable.includes(normalizeRole(target)),
      canDeleteSupervisor: (target) => canRoleDeleteSupervisor(effectiveRole, target)
    };
  }, [effectiveRole, canViewPayments]);

  const [userSettings, setUserSettings] = useState(DEFAULT_USER_SETTINGS);
  const [settingsReady, setSettingsReady] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [scheduleAlerts, setScheduleAlerts] = useState([]);
  const [permissionBarDismissed, setPermissionBarDismissed] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState(() => (
    typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
  ));
  const userSettingsRef = useRef(userSettings);
  userSettingsRef.current = userSettings;
  const landingAppliedRef = useRef(null);

  // Settings belong to the person who logged in (never to a previewed account).
  useEffect(() => {
    const userId = realUser?.id;
    if (!userId) {
      setSettingsReady(false);
      return undefined;
    }
    let cancelled = false;
    setUserSettings(readLocalSettings(userId) || DEFAULT_USER_SETTINGS);
    try {
      setPermissionBarDismissed(window.localStorage.getItem(`rehan_notif_bar_dismissed_${userId}`) === '1');
    } catch {
      setPermissionBarDismissed(false);
    }
    (async () => {
      try {
        const { data, error } = await supabase.rpc('get_user_settings', { p_user_id: userId });
        if (error) throw error;
        if (!cancelled && data && typeof data === 'object' && Object.keys(data).length > 0) {
          const remote = sanitizeSettings(data);
          setUserSettings(remote);
          writeLocalSettings(userId, remote);
        }
      } catch {
        /* server settings not available (migration pending / offline): the local copy is used */
      } finally {
        if (!cancelled) setSettingsReady(true);
      }
    })();
    return () => { cancelled = true; };
  }, [realUser?.id]);

  useEffect(() => {
    document.documentElement.setAttribute('data-density', userSettings.density === 'large' ? 'large' : 'normal');
  }, [userSettings.density]);

  // Browsers only allow sound after a gesture: the first tap or key press unlocks it.
  useEffect(() => {
    const unlock = () => primeAudio();
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  const handleSaveSettings = async (nextSettings) => {
    if (!realUser?.id) return;
    const clean = sanitizeSettings(nextSettings);
    setUserSettings(clean);
    writeLocalSettings(realUser.id, clean);
    try {
      const { data, error } = await supabase.rpc('save_user_settings', { p_user_id: realUser.id, p_settings: clean });
      if (error) throw error;
      const result = Array.isArray(data) ? data[0] : data;
      if (result && result.success === false) throw new Error(result.message || 'تعذر حفظ الإعدادات.');
      setActionError('');
      setActionNotice('تم حفظ إعداداتك.');
    } catch (error) {
      console.error('Failed to sync settings:', error);
      setActionNotice('تم حفظ إعداداتك على هذا الجهاز، وتعذرت مزامنتها مع الخادم.');
    }
  };

  const handleOpenSettings = () => {
    if (isPreviewing) {
      setActionError('');
      setActionNotice('أنهِ وضع المعاينة أولاً لفتح إعداداتك.');
      return;
    }
    setIsMobileMenuOpen(false);
    setIsSettingsOpen(true);
  };

  const handleRequestNotificationPermission = async () => {
    if (typeof Notification === 'undefined') return 'unsupported';
    try {
      const result = await Notification.requestPermission();
      setNotificationPermission(result);
      return result;
    } catch {
      return Notification.permission;
    }
  };

  const handleDismissPermissionBar = () => {
    setPermissionBarDismissed(true);
    try {
      window.localStorage.setItem(`rehan_notif_bar_dismissed_${realUser?.id}`, '1');
    } catch {
      /* ignore */
    }
  };

  // ----- Section schedule reminders -----
  const dismissScheduleAlert = (alertId) => {
    window.clearTimeout(scheduleAlertTimersRef.current[alertId]);
    delete scheduleAlertTimersRef.current[alertId];
    setScheduleAlerts(previous => previous.filter(item => item.id !== alertId));
  };

  const handleScheduleAlert = (event) => {
    const settings = userSettingsRef.current;
    setScheduleAlerts(previous => [...previous.filter(item => item.id !== event.id), event].slice(-4));
    window.clearTimeout(scheduleAlertTimersRef.current[event.id]);
    scheduleAlertTimersRef.current[event.id] = window.setTimeout(() => {
      delete scheduleAlertTimersRef.current[event.id];
      dismissScheduleAlert(event.id);
    }, 30000);
    if (settings.soundEnabled && !event.silent) playChime();
    if (settings.browserNotifications) {
      showSystemNotification(`${event.className}: ${event.title}`, {
        body: event.body,
        tag: event.id,
        silent: event.silent
      });
    }
  };

  // A regular supervisor is reminded about their own section; management about every section
  // (or only their default section when one is chosen in إعداداتي).
  const reminderClassIds = realRole === ROLES.CLASS_SUPERVISOR
    ? (realUser?.assignedClassId ? [realUser.assignedClassId] : [])
    : (userSettings.defaultClassId !== 'all' ? [userSettings.defaultClassId] : null);

  useScheduleReminders({
    enabled: Boolean(realUser?.id) && realRole !== ROLES.PARENT && !isLoading,
    userId: realUser?.id,
    schedules: classSchedules,
    classes,
    classIds: reminderClassIds,
    settings: userSettings,
    onAlert: handleScheduleAlert
  });

  const showPermissionBar = notificationPermission === 'default'
    && userSettings.notificationsEnabled
    && userSettings.browserNotifications
    && !permissionBarDismissed
    && realRole !== ROLES.PARENT
    && !isLoading;

  // Document-level RTL + Arabic language, and iOS safe-area support.
  useEffect(() => {
    document.documentElement.lang = 'ar';
    document.documentElement.dir = 'rtl';
    const viewport = document.querySelector('meta[name="viewport"]');
    const content = viewport?.getAttribute('content') || '';
    if (viewport && !content.includes('viewport-fit')) {
      viewport.setAttribute('content', `${content}, viewport-fit=cover`);
    }
  }, []);

  // Mobile card layout for tables: copy each column heading onto its cells so the
  // CSS in index.css can show "heading: value" when a row is rendered as a card.
  useEffect(() => {
    const root = document.getElementById('root');
    if (!root) return undefined;
    let frame = 0;

    const labelTables = () => {
      frame = 0;
      root.querySelectorAll('table[data-stack]').forEach(table => {
        const headers = Array.from(table.querySelectorAll('thead th')).map(th => (th.textContent || '').trim());
        const titleIndex = table.getAttribute('data-stack-title');
        const wideIndexes = (table.getAttribute('data-stack-wide') || '').split(',').filter(Boolean);
        table.querySelectorAll('tbody > tr').forEach(row => {
          Array.from(row.children).forEach((cell, index) => {
            if (cell.tagName !== 'TD') return;
            if ((cell as HTMLTableCellElement).colSpan > 1) {
              if (!cell.hasAttribute('data-full')) cell.setAttribute('data-full', '');
              return;
            }
            const label = headers[index] || '';
            if (cell.getAttribute('data-label') !== label) cell.setAttribute('data-label', label);
            const isTitle = titleIndex !== null && String(index) === titleIndex;
            if (isTitle !== cell.hasAttribute('data-title')) cell.toggleAttribute('data-title', isTitle);
            const isWide = wideIndexes.includes(String(index));
            if (isWide !== cell.hasAttribute('data-wide')) cell.toggleAttribute('data-wide', isWide);
          });
        });
      });
    };

    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(labelTables);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(root, { childList: true, subtree: true });
    schedule();
    return () => {
      observer.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);
  const liveDates = formatLiveDates();

  useEffect(() => {
    let active = true;
    supabase.from('center_settings').select('welcome_dua').eq('id', 'default').maybeSingle()
      .then(({ data, error }) => {
        if (error) throw error;
        const dua = data?.welcome_dua?.trim();
        if (active && dua) {
          setWelcomeDua(dua);
          window.localStorage.setItem('rehan_welcome_dua', dua);
        }
      })
      .catch(error => console.error('Failed to load welcome dua:', error));
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!currentUser?.id) return;
    try {
      const saved = JSON.parse(window.localStorage.getItem(`rehan_read_msgs_${currentUser.id}`) || '[]');
      setReadAnnouncementIds(Array.isArray(saved) ? saved : []);
    } catch (error) {
      console.error('Failed to restore read announcement state:', error);
      setReadAnnouncementIds([]);
    }
  }, [currentUser?.id]);

  // New announcements (and their pop-up) arrive through the periodic refresh in the live-data effect below.

  const visibleAnnouncements = useMemo(() => isParent ? [] : announcements.filter(item => (
    (isGeneralSupervisor || (item.audience || 'staff') !== 'parents')
    && (item.target_type === 'all' || String(item.target_supervisor_id) === String(currentUser?.supervisorId))
  )), [announcements, currentUser?.supervisorId, isParent, isGeneralSupervisor]);

  const unreadAnnouncements = useMemo(
    () => visibleAnnouncements.filter(item => !readAnnouncementIds.includes(item.id)),
    [visibleAnnouncements, readAnnouncementIds]
  );

  useEffect(() => {
    if (isPreviewing) return;
    const importantUnread = unreadAnnouncements.find(item => (
      item.priority === 'important'
      || item.priority === 'urgent'
      || item.target_type === 'personal'
    ));
    if (importantUnread) setToastAnnouncement(importantUnread);
  }, [unreadAnnouncements.length]);

  const markAnnouncementRead = (id) => {
    if (guardPreview()) return;
    if (!currentUser?.id || readAnnouncementIds.includes(id)) return;
    const next = [...readAnnouncementIds, id];
    setReadAnnouncementIds(next);
    window.localStorage.setItem(`rehan_read_msgs_${currentUser.id}`, JSON.stringify(next));
    setToastAnnouncement(current => current?.id === id ? null : current);
  };

  const saveWelcomeDua = async (dua) => {
    if (guardPreview()) return;
    const normalizedDua = dua.trim();
    if (!normalizedDua || !isGeneralSupervisor) return;
    try {
      const { error } = await supabase.from('center_settings')
        .update({ welcome_dua: normalizedDua })
        .eq('id', 'default');
      if (error) throw error;
      setWelcomeDua(normalizedDua);
      window.localStorage.setItem('rehan_welcome_dua', normalizedDua);
      setActionNotice('تم حفظ دعاء الدخول بنجاح.');
      logAudit('UPDATE', 'center_settings', 'default', 'تعديل دعاء الدخول');
    } catch (error) {
      reportActionError('تعذر حفظ دعاء الدخول:', error);
    }
  };

  useEffect(() => {
    window.localStorage.setItem('rehan_active_center_days', JSON.stringify(activeCenterDays));
  }, [activeCenterDays]);

  const handleToggleCenterDay = (day) => {
    if (guardPreview()) return;
    if (!isGeneralSupervisor || !ALL_WEEK_DAYS.includes(day)) return;
    if (activeCenterDays.includes(day) && activeCenterDays.length === 1) return;
    const nextDays = activeCenterDays.includes(day)
      ? activeCenterDays.filter(activeDay => activeDay !== day)
      : ALL_WEEK_DAYS.filter(weekDay => activeCenterDays.includes(weekDay) || weekDay === day);
    setActiveCenterDays(nextDays);
    void supabase
      .from('center_settings')
      .upsert({ id: 'default', active_days: nextDays }, { onConflict: 'id' })
      .then(({ error }) => {
        if (error) throw error;
        logAudit('UPDATE', 'center_settings', 'default', `تحديد أيام الدوام الرسمي: ${nextDays.join('، ')}`);
      })
      .catch(error => {
        reportActionError('تعذر حفظ أيام دوام المركز في قاعدة البيانات:', error);
      });
  };

  const handleSaveClassSchedule = async (schedule) => {
    if (guardPreview()) return;
    if (!isGeneralSupervisor) return;
    const payload = {
      class_id: schedule.classId,
      schedule_date: schedule.date,
      start_time: schedule.startTime,
      end_time: schedule.endTime,
      tasks: schedule.tasks || []
    };
    try {
      const existing = classSchedules.find(item => String(item.classId) === String(schedule.classId) && item.date === schedule.date);
      const request = existing?.id
        ? supabase.from('class_schedules').update(payload).eq('id', existing.id).select().single()
        : supabase.from('class_schedules').insert(payload).select().single();
      const { data, error } = await request;
      if (error) throw error;
      const mapped = mapScheduleRow(data || { ...payload, id: existing?.id || crypto.randomUUID() });
      setClassSchedules(previous => existing
        ? previous.map(item => item.id === existing.id ? mapped : item)
        : [...previous, mapped]);
      logAudit(existing ? 'UPDATE' : 'CREATE', 'class_schedule', mapped.id, `${existing ? 'تعديل' : 'إضافة'} جدول شُعبة بتاريخ ${schedule.date}`);
      setActionNotice('تم حفظ جدول الشُعبة ومهامها.');
    } catch (error) {
      reportActionError('تعذر حفظ جدول الشُعبة:', error);
    }
  };

  const handleSavePrayerTimes = async (entries) => {
    if (guardPreview()) return;
    if (!isGeneralSupervisor) return;
    try {
      const { data, error } = await supabase.from('prayer_times').upsert(entries, { onConflict: 'prayer_date' }).select();
      if (error) throw error;
      const mapped = (data || entries).map(mapPrayerTimeRow);
      setPrayerTimes(previous => [...previous.filter(item => !mapped.some(next => next.date === item.date)), ...mapped].sort((a, b) => a.date.localeCompare(b.date)));
      setActionNotice('تم حفظ مواقيت الصلاة بنجاح.');
      logAudit('UPDATE', 'prayer_times', null, `حفظ مواقيت الصلاة (${entries.length} يوم)`);
    } catch (error) {
      reportActionError('تعذر حفظ مواقيت الصلاة:', error);
    }
  };

  const reportActionError = (action, error) => {
    const message = error?.message || 'حدث خطأ غير متوقع.';
    const schemaHint = /column .*deleted_at|column .*is_deleted|schema cache/i.test(message)
      ? ' يجب تشغيل migration الخاصة بالأرشفة الآمنة في Supabase SQL Editor.'
      : '';
    console.error(`${action}:`, error);
    setActionError(`${action} ${message}${schemaHint}`);
  };

  // ----- Audit log (سجل العمليات): fire-and-forget; the actor's name/role come from the database -----
  const logAudit = (actionType, entityType, entityId, summaryAr, oldData = null, newData = null) => {
    if (!realUser?.id || isPreviewing) return;
    supabase.rpc('log_audit', {
      p_actor_id: realUser.id, p_action_type: actionType, p_entity_type: entityType,
      p_entity_id: entityId ? String(entityId) : null, p_summary_ar: summaryAr, p_old_data: oldData, p_new_data: newData
    }).then(({ data, error }) => {
      const result = Array.isArray(data) ? data[0] : data;
      if (error || result?.success === false) {
        console.error('Audit log failed:', error || result?.message);
        setActionNotice('تم الحفظ، لكن تعذر تسجيل العملية في سجل العمليات.');
      }
    });
  };
  // repeated edits of the same record within 8 s become one log line (typing in a score field)
  const logAuditCoalesced = (key, ...args) => {
    window.clearTimeout(auditTimersRef.current[key]);
    auditTimersRef.current[key] = window.setTimeout(() => { delete auditTimersRef.current[key]; logAudit(...args); }, 8000);
  };

  // ----- Parent notifications -----
  const notifyParentsOf = async (student, kind, dateISO, shouldNotify, dayName = '') => {
    try {
      const label = kind === 'absent' ? 'غياب' : 'تقصير';
      const { data, error } = shouldNotify
        ? await supabase.rpc('notify_student_parents', {
            p_actor_id: realUser.id, p_student_id: student.id, p_kind: kind, p_notif_date: dateISO,
            p_title: `${label} ${student.name}`,
            p_body: kind === 'absent'
              ? `سُجّل غياب ${student.name} بتاريخ ${dateISO}${dayName ? ` (${dayName})` : ''}. نرجو التواصل مع مشرف الشعبة.`
              : `سجّل المشرف ملاحظة تقصير على ${student.name} بتاريخ ${dateISO}${dayName ? ` (${dayName})` : ''}. نرجو متابعته.`
          })
        : await supabase.rpc('retract_student_notification', {
            p_actor_id: realUser.id, p_student_id: student.id, p_kind: kind, p_notif_date: dateISO
          });
      if (error) throw error;
      const result = Array.isArray(data) ? data[0] : data;
      if (result?.success === false) throw new Error(result.message);
    } catch (error) {
      console.error('Parent notification failed:', error);
      setActionNotice('تم الحفظ، لكن تعذر إرسال إشعار ولي الأمر.');
    }
  };

  const loadParentNotifications = async (isActive = () => true) => {
    if (!isActive()) return;
    if (realRole !== ROLES.PARENT || !realUser?.id) return;
    const { data, error } = await supabase.rpc('list_parent_notifications', { p_user_id: realUser.id, p_limit: 50 });
    if (!isActive()) return;
    const result = Array.isArray(data) ? data[0] : data;
    if (error || !result?.success) { if (error) console.error('Failed to load notifications:', error); return; }
    setParentNotifications(result.rows || []);
    setParentUnread(Number(result.unread) || 0);
  };

  const handleMarkNotificationsRead = async (ids = null) => {
    if (guardPreview() || realRole !== ROLES.PARENT) return;
    const { data, error } = await supabase.rpc('mark_parent_notifications_read', { p_user_id: realUser.id, p_ids: ids });
    const result = Array.isArray(data) ? data[0] : data;
    if (error || !result?.success) { console.error('Failed to mark notifications read:', error || result?.message); return; }
    setParentNotifications(prev => prev.map(item => (!ids || ids.includes(item.id) ? { ...item, is_read: true } : item)));
    setParentUnread(prev => (ids ? Math.max(0, prev - ids.length) : 0));
  };

  const handleChangeTermStart = async (value) => {
    if (guardPreview() || !isGeneralSupervisor) return;
    const next = ISO_RE.test(value || '') ? value : null;
    const previous = termStartDate;
    setTermStartDate(next);
    try {
      const { error } = await supabase.from('center_settings').upsert({ id: 'default', term_start_date: next }, { onConflict: 'id' });
      if (error) throw error;
      logAudit('UPDATE', 'center_settings', 'default', `تحديد بداية الفصل (الأسبوع الأول) بتاريخ ${next || 'غير محدد'}`, { term_start_date: previous }, { term_start_date: next });
    } catch (error) {
      setTermStartDate(previous);
      reportActionError('تعذر حفظ بداية الفصل:', error);
    }
  };

  // Restores the saved session and re-checks it with the server (expired / disabled accounts are rejected).
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const restored = await restoreSession();
        if (!active) return;
        if (restored.status === 'stale') return;
        if (restored.user) {
          setCurrentUser(restored.user);
          setLocalSession(restored.user);
        } else {
          setCurrentUser(null);
          setLocalSession(null);
          if (restored.status === 'invalid' && restored.message) setAuthError(restored.message);
        }
      } catch (error) {
        console.error('Failed to restore login session:', error);
        if (active) setAuthError('تعذر استعادة جلسة الدخول.');
      } finally {
        if (active) setAuthLoading(false);
      }
    })();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    const clearWorkspace = () => {
      setCurrentUser(null);
      setLocalSession(null);
      setPreviewConfig(null);
      setClasses([]);
      setSupervisors([]);
      setStudents([]);
      setShifts([]);
      setAnnouncements([]);
      setClassSchedules([]);
      setPrayerTimes([]);
      setParents([]);
      setTrashItems([]);
      setScheduleAlerts([]);
      setParentNotifications([]);
      setParentUnread(0);
      setActiveStudentId(null);
    };
    const syncStoredSession = async () => {
      try {
        const restored = await restoreSession();
        if (!active || restored.status === 'stale') return;
        if (restored.user) {
          setAuthError('');
          setLocalSession(restored.user);
          setCurrentUser(restored.user);
        } else {
          clearWorkspace();
          setAuthError(restored.message || 'تم تسجيل الخروج من جلسة أخرى.');
        }
      } catch (error) {
        console.error('Failed to sync session from another tab:', error);
      }
    };
    const onStorage = (event) => {
      if (event.key === SESSION_STORAGE_KEY || event.key === null) void syncStoredSession();
    };
    window.addEventListener('storage', onStorage);
    return () => {
      active = false;
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const handleLogin = async (identifier, password) => {
    setIsSigningIn(true);
    setAuthError('');
    const normalizedIdentifier = identifier.trim().toLowerCase();

    try {
      const { data, error } = await supabase.rpc('verify_app_user', {
        p_username: normalizedIdentifier,
        p_password: password
      });
      if (error) throw error;
      const result = Array.isArray(data) ? data[0] : data;
      if (!result?.success) {
        setAuthError(result?.message || 'اسم المستخدم أو كلمة المرور غير صحيحة');
        return;
      }

      const loggedUser = buildSessionUser(result, result.token, normalizedIdentifier);
      if (!loggedUser.token) {
        setAuthError('تعذر إنشاء جلسة الدخول. تأكد من تشغيل ملف 01_session_foundation.sql في قاعدة البيانات.');
        return;
      }
      saveSession(loggedUser);
      setLocalSession(loggedUser);
      setCurrentUser(loggedUser);
    } catch (error) {
      console.error('Supabase app_users login failed:', error);
      setAuthError('تعذر التحقق من بيانات الدخول. حاول مرة أخرى.');
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleLogout = async () => {
    try {
      await endSession();
      setPreviewConfig(null);
      setLocalSession(null);
      setCurrentUser(null);
      setClasses([]);
      setSupervisors([]);
      setStudents([]);
      setShifts([]);
    } catch (error) {
      console.error('Failed to clear local login session:', error);
      setActionError(`تعذر تسجيل الخروج: ${error.message}`);
    }
  };

  useEffect(() => {
    let isMounted = true;

    const fetchInitialData = async () => {
      if (!localSession) return;
      setIsLoading(true);
      setLoadError('');
      const isParentSession = localSession.role === ROLES.PARENT;

      const { data: classesData, error: classesError } = await supabase
        .from('classes')
        .select('*')
        .eq('is_deleted', false);
      if (classesError) throw classesError;

      // parents never read the staff tables (supervisors, shifts) or the whole students table
      let supervisorsData = [];
      if (!isParentSession) {
        const { data, error: supervisorsError } = await supabase
          .from('supervisors')
          .select('*')
          .eq('is_deleted', false)
          .order('created_at', { ascending: true });
        if (supervisorsError) throw supervisorsError;
        supervisorsData = data || [];
      }

      const studentsData = await fetchStudentsFor(localSession);

      let shiftsData = [];
      if (!isParentSession) {
        const { data, error: shiftsError } = await supabase
          .from('supervisor_shifts')
          .select('*')
          .order('shift_date', { ascending: false });
        if (shiftsError) throw shiftsError;
        shiftsData = data || [];
      }

      const announcementsData = await fetchAnnouncementsFor(localSession);

      const { data: schedulesData, error: schedulesError } = await supabase
        .from('class_schedules')
        .select('*')
        .order('schedule_date', { ascending: true });
      if (schedulesError) {
        console.error('Failed to load class schedules:', schedulesError);
      }

      const { data: prayerTimesData, error: prayerTimesError } = await supabase
        .from('prayer_times')
        .select('*')
        .order('prayer_date', { ascending: true });
      if (prayerTimesError) {
        console.error('Failed to load prayer times:', prayerTimesError);
      }

      const { data: centerSettingsData, error: centerSettingsError } = await supabase
        .from('center_settings')
        .select('active_days, term_start_date')
        .eq('id', 'default')
        .maybeSingle();
      if (centerSettingsError) {
        console.error('Failed to load center attendance days from Supabase:', centerSettingsError);
      }
      const loadedCenterDays = normalizeCenterDays(centerSettingsData?.active_days);

      let parentsData = [];
      if (isManagementRole(localSession.role)) {
        const { data: parentsResult, error: parentsError } = await supabase.rpc('list_parents');
        if (parentsError) {
          console.error('Failed to load parent accounts:', parentsError);
        } else {
          parentsData = Array.isArray(parentsResult) ? parentsResult : [];
        }
      }

      const formattedClasses = (classesData || []).map(mapClassRow).filter(classItem => !classItem.isDeleted);
      const allSupervisors = (supervisorsData || []).map(mapSupervisorRow);
      const formattedSupervisors = allSupervisors.filter(supervisor => !supervisor.isDeleted);
      const formattedStudents = (studentsData || []).map(mapStudentRow).map(student => (
        canRoleViewPayments(localSession.role) ? student : { ...student, tuitionPaid: null, tuitionAmount: null }
      ));
      const formattedShifts = (shiftsData || []).map(row => mapShiftRow(row, allSupervisors));

      if (!isParentSession && formattedSupervisors.length === 0) {
        throw new Error('No supervisors were found in the supervisors table.');
      }

      if (!isMounted) return;

      setClasses(formattedClasses);
      setSupervisors(formattedSupervisors);
      setStudents(formattedStudents);
      setShifts(formattedShifts);
      setAnnouncements(announcementsData || []);
      setClassSchedules((schedulesData || []).map(mapScheduleRow));
      setPrayerTimes((prayerTimesData || []).map(mapPrayerTimeRow));
      setParents(parentsData);
      setTermStartDate(centerSettingsData?.term_start_date || null);
      if (loadedCenterDays) {
        setActiveCenterDays(loadedCenterDays);
      }

      const linkedSupervisor = localSession.role === ROLES.PARENT ? null : formattedSupervisors.find(supervisor => (
        (localSession.supervisorId && String(supervisor.id) === String(localSession.supervisorId))
        || (supervisor.userId && String(supervisor.userId) === String(localSession.id))
        || (localSession.name && supervisor.name.trim() === localSession.name.trim())
      ));
      const loadedUser = {
        ...localSession,
        ...(linkedSupervisor
          ? {
              supervisorId: linkedSupervisor.id,
              assignedClassId: linkedSupervisor.assignedClassId || localSession.assignedClassId || null
            }
          : {})
      };
      setCurrentUser(loadedUser);
      const initialStudent = localSession.role === ROLES.PARENT
        ? formattedStudents.find(student => (
            student.parentRowType === 'child'
            && student.isOwnChild === true
            && (localSession.studentIds || []).map(String).includes(String(student.id))
            && student.status === 'approved'
          ))
        : formattedStudents[0];
      if (initialStudent) {
        setActiveStudentId(initialStudent.id);
      }
    };

    fetchInitialData()
      .catch(error => {
        if (!isMounted) return;
        console.error('Failed to load Quran center data from Supabase:', error);
        setLoadError('تعذر تحميل بيانات المركز من قاعدة البيانات. تحقق من الاتصال وإعدادات Supabase ثم حاول مرة أخرى.');
      })
      .finally(() => {
        if (isMounted) setIsLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [reloadKey, localSession]);

  // ----- Realtime: students (attendance + rubrics + passports), announcements, center settings -----
  // The event only says "something changed": the data is re-read through the same role-safe queries
  // (parents use the RPC, so no staff-only row ever arrives through the socket).
  useEffect(() => {
    if (!localSession?.id || isLoading) return undefined;
    const session = localSession;
    const timers = {};
    let active = true;
    let knownAnnouncementIds = new Set((announcements || []).map(item => String(item.id)));
    const refetch = {
      students: async () => {
        const rows = await fetchStudentsFor(session);
        if (!active) return;
        setStudents(rows.map(mapStudentRow).map(student => (
          canRoleViewPayments(session.role) ? student : { ...student, tuitionPaid: null, tuitionAmount: null }
        )));
      },
      announcements: async () => {
        const next = await fetchAnnouncementsFor(session);
        if (!active) return;
        setAnnouncements(next);
        if (session.role !== ROLES.PARENT) {
          const popup = next.find(item => (
            !knownAnnouncementIds.has(String(item.id))
            && (isManagementRole(session.role) || (item.audience || 'staff') !== 'parents')
            && (item.target_type === 'all' || String(item.target_supervisor_id) === String(session.supervisorId))
            && (item.priority === 'important' || item.priority === 'urgent' || item.target_type === 'personal')
          ));
          if (popup) setToastAnnouncement(popup);
        }
        knownAnnouncementIds = new Set(next.map(item => String(item.id)));
      },
      settings: async () => {
        const { data, error } = await supabase.from('center_settings')
          .select('active_days, term_start_date, welcome_dua').eq('id', 'default').maybeSingle();
        if (error) throw error;
        if (!active) return;
        const days = normalizeCenterDays(data?.active_days);
        if (days) setActiveCenterDays(prev => (prev.join('|') === days.join('|') ? prev : days));
        setTermStartDate(data?.term_start_date || null);
        if (data?.welcome_dua?.trim()) setWelcomeDua(data.welcome_dua.trim());
      }
    };
    const schedule = (key) => {
      window.clearTimeout(timers[key]);
      timers[key] = window.setTimeout(async () => {
        if (!active) return;
        const el = document.activeElement; // never replace the list while someone is typing a score
        if (key === 'students' && el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) { schedule(key); return; }
        try { await refetch[key](); } catch (error) { console.error(`Realtime refresh failed (${key}):`, error); }
      }, 1200);
    };
    const channel = supabase.channel(`live-${session.id}`);
    [['students', 'students'], ['announcements', 'announcements'], ['center_settings', 'settings']].forEach(([table, key]) => {
      channel.on('postgres_changes', { event: '*', schema: 'public', table }, () => schedule(key));
    });
    channel.subscribe();
    // Realtime sockets do not carry the session header, so the database may not deliver events to them:
    // refresh every 30 seconds (and when the tab becomes visible again) as the dependable path.
    const refreshAll = () => Object.keys(refetch).forEach(key => schedule(key));
    const poll = window.setInterval(() => { if (document.visibilityState !== 'hidden') refreshAll(); }, 30000);
    const onVisible = () => { if (document.visibilityState === 'visible') refreshAll(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      Object.values(timers).forEach(timer => window.clearTimeout(timer));
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      supabase.removeChannel(channel);
    };
  }, [localSession?.id, localSession?.role, isLoading]);

  // Session watchdog: an expired session or a disabled account signs the user out; a changed role or class is applied.
  useEffect(() => {
    if (!localSession?.id) return undefined;
    let stopped = false;
    const check = async () => {
      if (stopped || document.visibilityState === 'hidden') return;
      const { data, error } = await supabase.rpc('validate_app_session');
      if (stopped || error) return; // network problem: try again on the next tick
      const result = Array.isArray(data) ? data[0] : data;
      if (!result?.success) {
        stopped = true;
        await handleLogout();
        setAuthError(result?.message || 'انتهت الجلسة. يرجى تسجيل الدخول من جديد.');
        return;
      }
      const fresh = buildSessionUser(result, localSession.token, localSession.username || '', localSession.signedInAt || null);
      if (fresh.role !== localSession.role || String(fresh.assignedClassId || '') !== String(localSession.assignedClassId || '')) {
        saveSession(fresh);
        setLocalSession(fresh); // reloads the data for the new role / class
      }
    };
    const timer = window.setInterval(check, 30000);
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [localSession?.id, localSession?.role, localSession?.assignedClassId]);

  // Parent notification feed: poll (parent_notifications has no RLS policies, so Realtime cannot deliver it)
  useEffect(() => {
    if (realRole !== ROLES.PARENT || !realUser?.id) {
      setParentNotifications([]);
      setParentUnread(0);
      return undefined;
    }
    let active = true;
    const load = () => loadParentNotifications(() => active);
    load();
    const timer = window.setInterval(load, 30000);
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [realUser?.id, realRole]);

  const pendingStudents = useMemo(() => {
    return students.filter(s => s.status === 'pending_approval');
  }, [students]);

  const roleScopedStudents = useMemo(() => {
    if (!currentUser) return [];
    return students
      .map(student => scopeStudentForRole(student, currentUser, isGeneralSupervisor))
      .filter(Boolean);
  }, [students, currentUser, isGeneralSupervisor]);

  const handleEnrollStudent = async (formData) => {
    if (guardPreview()) return;
    const isGeneral = isManagementRole(currentUser?.role);
    const enrolledClass = classes.find(classItem => String(classItem.id) === String(formData.classId));
    const passport = isGeneral ? createInitialPassport(enrolledClass?.sectionsCount) : null;
    const studentPayload = {
      name: formData.name,
      class_id: formData.classId,
      status: isGeneral ? 'approved' : 'pending_approval',
      juz_memorized: Number(formData.juzMemorized) || 0,
      guardian_phone: formData.guardianPhone,
      tuition_paid: false,
      tuition_amount: 0,
      attendance_records: {},
      passport_data: passport,
      is_deleted: false
    };

    try {
      const { data, error } = await supabase
        .from('students')
        .insert([studentPayload])
        .select()
        .single();
      if (error) throw error;

      const newStudent = mapStudentRow(data);
      setStudents(prev => [newStudent, ...prev]);
      logAudit('CREATE', 'student', newStudent.id, `تسجيل الطالب «${newStudent.name}» ${isGeneral ? 'واعتماده' : '(بانتظار الاعتماد)'}`);
      if (isGeneral) {
        setActiveStudentId(newStudent.id);
      }
    } catch (error) {
      reportActionError('تعذر تسجيل الطالب:', error);
      return;
    }
  };

  const handleApproveStudent = async (studentId) => {
    if (guardPreview()) return;
    if (!isGeneralSupervisor) return;
    const targetStudent = students.find(st => st.id === studentId);
    if (!targetStudent) return;
    const targetClass = classes.find(classItem => String(classItem.id) === String(targetStudent.classId));
    const passport = targetStudent.passport || createInitialPassport(targetClass?.sectionsCount);

    try {
      const { error } = await supabase
        .from('students')
        .update({ status: 'approved', passport_data: passport })
        .eq('id', studentId);
      if (error) throw error;
      setStudents(prev => prev.map(st => (
        st.id === studentId ? { ...st, status: 'approved', passport } : st
      )));
      logAudit('UPDATE', 'student', studentId, `اعتماد الطالب «${targetStudent.name}»`);
    } catch (error) {
      reportActionError('تعذر اعتماد الطالب:', error);
    }
  };

  const handleUpdateStudent = async (updatedStudent) => {
    if (guardPreview()) return;
    try {
      const before = students.find(s => s.id === updatedStudent.id);
      const studentUpdate = {
        name: updatedStudent.name,
        juz_memorized: Number(updatedStudent.juzMemorized) || 0,
        guardian_phone: updatedStudent.guardianPhone
      };
      if (isGeneralSupervisor) studentUpdate.class_id = updatedStudent.classId;
      const { error } = await supabase
        .from('students')
        .update(studentUpdate)
        .eq('id', updatedStudent.id);
      if (error) throw error;

      setStudents(prev => prev.map(s => (
        s.id === updatedStudent.id
          ? {
              ...s,
              ...updatedStudent,
              classId: isGeneralSupervisor ? updatedStudent.classId : s.classId,
              juzMemorized: Number(updatedStudent.juzMemorized) || 0
            }
          : s
      )));
      logAudit('UPDATE', 'student', updatedStudent.id, `تعديل بيانات الطالب «${updatedStudent.name}»`,
        before ? { name: before.name, classId: before.classId, juzMemorized: before.juzMemorized, guardianPhone: before.guardianPhone } : null,
        {
          name: updatedStudent.name,
          classId: isGeneralSupervisor ? updatedStudent.classId : before?.classId,
          juzMemorized: updatedStudent.juzMemorized,
          guardianPhone: updatedStudent.guardianPhone
        });
    } catch (error) {
      reportActionError('تعذر تعديل بيانات الطالب:', error);
      return;
    }
  };

  const handlePromptDeleteStudent = (student) => {
    if (guardPreview()) return;
    if (!isGeneralSupervisor) return;
    setConfirmDeleteModal({ isOpen: true, item: student, type: 'student' });
  };

  const handlePromptDeleteSupervisor = (supervisor) => {
    if (guardPreview()) return;
    if (!isGeneralSupervisor) return;
    if (!canRoleDeleteSupervisor(effectiveRole, supervisor)) {
      setActionError('محظور: هذا حساب إداري محمي. غيّر دوره أولاً ثم احذفه.');
      return;
    }
    if (supervisors.length <= 1) return;
    setConfirmDeleteModal({ isOpen: true, item: supervisor, type: 'supervisor' });
  };

  const handlePromptDeleteClass = (classItem) => {
    if (guardPreview()) return;
    if (!isGeneralSupervisor) return;
    setConfirmDeleteModal({ isOpen: true, item: classItem, type: 'class' });
  };

  const handleConfirmMoveToTrash = async () => {
    if (guardPreview()) return;
    const { item, type } = confirmDeleteModal;
    if (!item) return;

    try {
      if (type === 'supervisor' && !canRoleDeleteSupervisor(effectiveRole, item)) {
        setActionError('محظور: هذا حساب إداري محمي. غيّر دوره أولاً ثم احذفه.');
        return;
      }
      if (type === 'student') {
        const deletedAt = new Date().toISOString();
        const { error } = await supabase
          .from('students')
          .update({ is_deleted: true, deleted_at: deletedAt })
          .eq('id', item.id);
        if (error) throw error;
        const trashEntry = {
          id: `trash_${item.id}`,
          type,
          deletedAt,
          deletedBy: currentUser?.name || 'المشرف',
          deletedById: currentUser?.id || null,
          data: item
        };
        setTrashItems(prev => [trashEntry, ...prev]);
        setStudents(prev => prev.filter(s => s.id !== item.id));
      } else if (type === 'supervisor') {
        const deletedAt = new Date().toISOString();
        const { error } = await supabase.rpc('set_supervisor_archived', {
          p_supervisor_id: item.id,
          p_is_deleted: true
        });
        if (error) throw error;
        setSupervisors(prev => prev.filter(s => s.id !== item.id));
        setTrashItems(prev => [{
          id: `trash_${item.id}`,
          type,
          deletedAt,
          deletedBy: currentUser?.name || 'المشرف',
          deletedById: currentUser?.id || null,
          data: { ...item, isDeleted: true, deletedAt }
        }, ...prev]);
      } else if (type === 'class') {
        const deletedAt = new Date().toISOString();
        const { error } = await supabase
          .from('classes')
          .update({ is_deleted: true, deleted_at: deletedAt })
          .eq('id', item.id);
        if (error) throw error;
        setClasses(prev => prev.filter(classItem => classItem.id !== item.id));
        setTrashItems(prev => [{
          id: `trash_${item.id}`,
          type,
          deletedAt,
          deletedBy: currentUser?.name || 'المشرف',
          deletedById: currentUser?.id || null,
          data: { ...item, isDeleted: true, deletedAt }
        }, ...prev]);
      }
      logAudit('DELETE', type, item.id, `نقل ${{ student: 'الطالب', supervisor: 'المشرف', class: 'الشعبة' }[type]} «${item.name}» إلى سلة المهملات`);
      setConfirmDeleteModal({ isOpen: false, item: null, type: null });
    } catch (error) {
      reportActionError('تعذر نقل العنصر إلى سلة المهملات:', error);
    }
  };

  const handleRestoreFromTrash = async (trashId) => {
    if (guardPreview()) return;
    const entry = trashItems.find(t => t.id === trashId);
    if (!entry) return;

    try {
      if (entry.type === 'student') {
        const { data, error } = await supabase
          .from('students')
          .update({ is_deleted: false, deleted_at: null })
          .eq('id', entry.data.id)
          .select()
          .single();
        if (error) throw error;
        setStudents(prev => [mapStudentRow(data), ...prev]);
      } else if (entry.type === 'supervisor') {
        const { error } = await supabase.rpc('set_supervisor_archived', {
          p_supervisor_id: entry.data.id,
          p_is_deleted: false
        });
        if (error) throw error;
        setSupervisors(prev => [...prev, { ...entry.data, isDeleted: false, deletedAt: null }]);
      } else if (entry.type === 'class') {
        const { data, error } = await supabase
          .from('classes')
          .update({ is_deleted: false, deleted_at: null })
          .eq('id', entry.data.id)
          .select()
          .single();
        if (error) throw error;
        setClasses(prev => [...prev, mapClassRow(data)]);
      }
      setTrashItems(prev => prev.filter(t => t.id !== trashId));
      logAudit('UPDATE', entry.type, entry.data.id, `استعادة «${entry.data.name}» من سلة المهملات`);
    } catch (error) {
      reportActionError('تعذر استعادة العنصر:', error);
    }
  };

  const handlePermanentDelete = async (trashId) => {
    if (guardPreview()) return;
    const entry = trashItems.find(t => t.id === trashId);
    if (!entry) return;

    try {
      if (entry.type === 'student') {
        const { error } = await supabase.from('students').delete().eq('id', entry.data.id);
        if (error) throw error;
      } else if (entry.type === 'supervisor') {
        const hasLinkedShifts = shifts.some(shift => shift.supervisorId === entry.data.id);
        if (hasLinkedShifts) {
          throw new Error('لا يمكن الحذف النهائي لأن للمشرف سجلات دوام مرتبطة. تمت المحافظة على السجلات.');
        }
        // The RPC removes the supervisor AND their login account (a bare table delete leaves the login behind).
        const { data: deleteResult, error } = await supabase.rpc('permanently_delete_supervisor', {
          p_supervisor_id: entry.data.id
        });
        if (error) throw error;
        const deleteOutcome = Array.isArray(deleteResult) ? deleteResult[0] : deleteResult;
        if (!deleteOutcome?.success) throw new Error(deleteOutcome?.message || 'تعذر حذف المشرف نهائياً.');
      } else if (entry.type === 'class') {
        const { data: linkedStudents, error: linkedStudentsError } = await supabase
          .from('students')
          .select('id')
          .eq('class_id', entry.data.id)
          .limit(1);
        if (linkedStudentsError) throw linkedStudentsError;
        if (linkedStudents?.length) {
          throw new Error('لا يمكن الحذف النهائي للشعبة لأن لديها طلاباً مرتبطين. تمت المحافظة على جميع بياناتهم.');
        }
        const { error } = await supabase
          .from('classes')
          .delete()
          .eq('id', entry.data.id);
        if (error) throw error;
      }
      setTrashItems(prev => prev.filter(t => t.id !== trashId));
      logAudit('DELETE', entry.type, entry.data.id, `حذف «${entry.data.name}» نهائياً`);
      setActionError('');
      setActionNotice(
          entry.type === 'class'
            ? 'تم حذف الشعبة نهائياً.'
            : 'تم حذف العنصر نهائياً.'
      );
    } catch (error) {
      reportActionError('تعذر حذف العنصر نهائياً:', error);
    }
  };

  const handleAddClass = async (classData) => {
    if (guardPreview()) return;
    try {
      const { data, error } = await supabase
        .from('classes')
        .insert([{
          name: classData.name,
          room: classData.room,
          capacity: Number(classData.capacity),
          level: classData.level,
          curriculum_juz: classData.curriculumJuz || null,
          sections_count: Number(classData.sectionsCount) || 3
        }])
        .select()
        .single();
      if (error) throw error;
      setClasses(prev => [...prev, mapClassRow(data)]);
      logAudit('CREATE', 'class', data.id, `إضافة الشُعبة «${data.name}»`);
    } catch (error) {
      reportActionError('تعذر إضافة الشُعبة:', error);
    }
  };

  const handleUpdateClass = async (updatedClass) => {
    if (guardPreview()) return;
    try {
      const { error } = await supabase
        .from('classes')
        .update({
          name: updatedClass.name,
          room: updatedClass.room,
          capacity: Number(updatedClass.capacity),
          level: updatedClass.level,
          curriculum_juz: updatedClass.curriculumJuz || null,
          sections_count: Number(updatedClass.sectionsCount) || 3
        })
        .eq('id', updatedClass.id);
      if (error) throw error;
      setClasses(prev => prev.map(c => (
        c.id === updatedClass.id
          ? { ...c, ...updatedClass, capacity: Number(updatedClass.capacity) }
          : c
      )));
      logAudit('UPDATE', 'class', updatedClass.id, `تعديل بيانات الشُعبة «${updatedClass.name}»`);
    } catch (error) {
      reportActionError('تعذر تعديل بيانات الشُعبة:', error);
    }
  };

  const handleCreateAnnouncement = async (announcement) => {
    if (guardPreview()) return;
    if (!isGeneralSupervisor) return;
    try {
      const { data, error } = await supabase.from('announcements').insert([{
        title: announcement.title,
        content: announcement.content,
        target_type: announcement.targetType,
        target_supervisor_id: announcement.targetType === 'personal' ? announcement.targetSupervisorId : null,
        audience: announcement.targetType === 'personal' ? 'staff' : (['all', 'staff', 'parents'].includes(announcement.audience) ? announcement.audience : 'staff'),
        priority: announcement.priority,
        is_deleted: false
      }]).select().single();
      if (error) throw error;
      setAnnouncements(prev => [data, ...prev]);
      logAudit('CREATE', 'announcement', data.id, `نشر تعميم «${data.title}» (${{ all: 'الجميع', staff: 'المشرفين فقط', parents: 'أولياء الأمور' }[data.audience] || 'المشرفين فقط'})`);
    } catch (error) {
      reportActionError('تعذر نشر التعميم:', error);
    }
  };

  const handleDeleteAnnouncement = async (announcementId) => {
    if (guardPreview()) return;
    if (!isGeneralSupervisor) return;
    try {
      const { error } = await supabase.from('announcements').update({ is_deleted: true }).eq('id', announcementId);
      if (error) throw error;
      setAnnouncements(prev => prev.filter(item => item.id !== announcementId));
      logAudit('DELETE', 'announcement', announcementId, 'حذف تعميم');
    } catch (error) {
      reportActionError('تعذر حذف التعميم:', error);
    }
  };

  const handleAddSupervisor = async (supData) => {
    if (guardPreview()) return false;
    if (!getAssignableRoles(effectiveRole).includes(normalizeRole(supData.role))) {
      setActionNotice('');
      setActionError('لا تملك صلاحية إنشاء حساب بهذا الدور.');
      return false;
    }
    try {
      const { data, error } = await supabase.rpc('register_new_supervisor', {
        p_name: supData.name,
        p_username: supData.username.trim(),
        p_password: supData.password,
        p_role: supData.role,
        p_role_title: getDefaultRoleTitle(supData.role),
        p_class_id: supData.assignedClassId || null,
        p_phone: supData.phone || null,
        p_national_id: supData.nationalId || null,
        p_qualification: supData.qualification || null,
        p_specialty: supData.specialty || null
      });
      if (error) throw error;
      const result = Array.isArray(data) ? data[0] : data;
      if (result && result.success === false) {
        setActionNotice('');
        setActionError(result.message || 'تعذر إضافة المشرف.');
        return false;
      }
      if (!result?.success) {
        throw new Error(result?.message || 'تعذر إضافة المشرف.');
      }
      const newSupervisor = mapSupervisorRow(result.supervisor || result);
      setSupervisors(prev => [...prev, newSupervisor]);
      logAudit('CREATE', 'supervisor', newSupervisor.id, `إنشاء حساب «${supData.name}» بدور ${ROLE_LABELS[normalizeRole(supData.role)]}`);
      setActionError('');
      setActionNotice('تمت إضافة المشرف وحساب الدخول بنجاح.');
      return true;
    } catch (error) {
      reportActionError('تعذر إضافة المشرف:', error);
      return false;
    }
  };

  const handleUpdateSupervisor = async (updatedSup) => {
    if (guardPreview()) return;
    const previousSup = supervisors.find(item => item.id === updatedSup.id);
    const assignable = getAssignableRoles(effectiveRole);
    const isSelf = previousSup && String(previousSup.id) === String(currentUser?.supervisorId);
    const roleChanged = Boolean(previousSup) && normalizeRole(previousSup.role) !== normalizeRole(updatedSup.role);
    const allowed = Boolean(previousSup) && (isSelf
      ? !roleChanged
      : assignable.includes(normalizeRole(previousSup.role)) && assignable.includes(normalizeRole(updatedSup.role)));
    if (!allowed) {
      setActionNotice('');
      setActionError('لا تملك صلاحية تعديل هذا الحساب أو تغيير دوره.');
      return;
    }
    try {
      // One server call updates the supervisor, the login account and (when changed) the role together,
      // and re-checks the permission rules on the server.
      const { data: updateResult, error } = await supabase.rpc('update_supervisor_profile', {
        p_supervisor_id: updatedSup.id,
        p_name: updatedSup.name,
        p_role: normalizeRole(updatedSup.role),
        p_role_title: updatedSup.roleTitle,
        p_assigned_class_id: updatedSup.assignedClassId || null,
        p_phone: updatedSup.phone || null,
        p_national_id: updatedSup.nationalId || null,
        p_qualification: updatedSup.qualification || null,
        p_specialty: updatedSup.specialty || null
      });
      if (error) throw error;
      const updateOutcome = Array.isArray(updateResult) ? updateResult[0] : updateResult;
      if (!updateOutcome?.success) throw new Error(updateOutcome?.message || 'تعذر تعديل المشرف.');
      setSupervisors(prev => prev.map(s => (s.id === updatedSup.id ? updatedSup : s)));
      logAudit('UPDATE', 'supervisor', updatedSup.id, `تعديل بيانات المشرف «${updatedSup.name}»`);
      if (roleChanged) {
          logAudit('ROLE_CHANGE', 'supervisor', updatedSup.id,
            `تغيير دور «${updatedSup.name}» من ${ROLE_LABELS[normalizeRole(previousSup.role)]} إلى ${ROLE_LABELS[normalizeRole(updatedSup.role)]}`,
            { role: normalizeRole(previousSup.role) }, { role: normalizeRole(updatedSup.role) });
      }
    } catch (error) {
      reportActionError('تعذر تعديل المشرف:', error);
    }
  };

  const handleUpdatePassport = async (studentId, newPassport) => {
    if (guardPreview()) return;
    const targetStudent = students.find(st => String(st.id) === String(studentId));
    const isOwnChild = isParent
      && targetStudent?.parentRowType === 'child'
      && targetStudent.isOwnChild === true
      && (currentUser?.studentIds || []).map(String).includes(String(studentId));
    const canUpdate = targetStudent
      && targetStudent.status === 'approved'
      && (
        isParent
          ? isOwnChild
          : isGeneralSupervisor || String(targetStudent.classId) === String(currentUser?.assignedClassId)
      );
    if (!canUpdate) return;
    const passportToSave = JSON.parse(JSON.stringify(
      isOwnChild ? mergeParentPrayerEdits(targetStudent.passport, newPassport) : newPassport
    ));

    const anchor = getTermAnchor(termStartDate);
    const todayISO = toISODate();
    const flagChanges = []; // "مقصر" toggled on/off for a day that has already started

    if (!isOwnChild) {
      (passportToSave.sections || []).forEach((section, sectionIndex) => {
        const oldPages = targetStudent.passport?.sections?.[sectionIndex]?.pages || [];
        let rubricOrdinal = 0;
        (section.pages || []).forEach((page, pageIndex) => {
          const oldPage = oldPages[pageIndex];
          if (page.type === 'supervisor_rubric') {
            const week = sectionIndex * 2 + rubricOrdinal;
            rubricOrdinal += 1;
            (page.records || []).forEach(record => {
              const before = (oldPage?.records || []).find(item => item.day === record.day);
              if (Boolean(before?.negligent) === Boolean(record.negligent)) return;
              const date = sheetDate(anchor, week, record.day);
              if (date <= todayISO && activeCenterDays.includes(record.day)) {
                flagChanges.push({ date, day: record.day, on: Boolean(record.negligent) });
              }
            });
          }
        });
      });
    }

    try {
      const { error } = isOwnChild
        ? await supabase.rpc('save_parent_student_prayers', {
            p_student_id: studentId,
            p_prayers: (passportToSave.sections || []).flatMap((section, sectionIndex) => (
              (section.pages || []).flatMap((page, pageIndex) => (
                page.type === 'prayer_tracking'
                  ? [{ sectionIndex, pageIndex, prayerData: page.prayerData || [] }]
                  : []
              ))
            ))
          })
        : await supabase
            .from('students')
            .update({ passport_data: passportToSave })
            .eq('id', studentId);
      if (error) throw error;
      setStudents(prev => prev.map(st => (
        String(st.id) === String(studentId) ? { ...st, passport: passportToSave } : st
      )));
      logAuditCoalesced(`passport:${studentId}`, 'UPDATE', 'passport', studentId,
        `${isOwnChild ? 'تسجيل ولي الأمر لصلوات' : 'تعديل جواز'} الطالب «${targetStudent.name}»`);
      for (const change of flagChanges) {
        await notifyParentsOf(targetStudent, 'negligent', change.date, change.on, change.day);
      }
    } catch (error) {
      reportActionError('تعذر حفظ جواز الطالب:', error);
    }
  };

  const handleToggleAttendance = async (studentId, day, requestedStatus) => {
    if (guardPreview()) return;
    const attendanceStatuses = ['present', 'absent', 'excused', 'late'];
    const targetStudent = students.find(st => st.id === studentId);
    if (!targetStudent
      || targetStudent.status !== 'approved'
      || (!isGeneralSupervisor && targetStudent.classId !== currentUser?.assignedClassId)) {
      return;
    }

    const dateISO = currentWeekDate(day);
    if (dateISO > toISODate() || !activeCenterDays.includes(day)) {
      setActionNotice('لا يمكن تسجيل الحضور ليوم لم يحن بعد أو ليس من أيام الدوام الرسمي.');
      return;
    }

    const previousRecorded = targetStudent.attendanceRecords?.[dateISO]; // undefined = never marked
    const currentStatus = previousRecorded || 'absent';
    const nextStatus = attendanceStatuses.includes(requestedStatus)
      ? requestedStatus
      : attendanceStatuses[(attendanceStatuses.indexOf(currentStatus) + 1) % attendanceStatuses.length];
    const attendanceRecords = { ...targetStudent.attendanceRecords, [dateISO]: nextStatus };

    // Present => the sheet's "الصلاة" score defaults to 10 (still editable). Never overrides a
    // supervisor's manual score or a score computed from the parent's entries.
    let passport = targetStudent.passport;
    let passportChanged = false;
    if (passport?.sections) {
      const draft = JSON.parse(JSON.stringify(passport));
      const target = locateRubricPage(draft, getTermAnchor(termStartDate), dateISO);
      if (target) {
        const record = getOrCreateRubricRecord(target.page, target.day);
        if (nextStatus === 'present' && !record.prayerManual && !record.prayerFromParent && Number(record.prayerFollowup) === 0) {
          record.prayerFollowup = 10;
          record.prayerAuto = true;
          passportChanged = true;
        } else if (nextStatus !== 'present' && record.prayerAuto && !record.prayerManual) {
          record.prayerFollowup = 0;
          record.prayerAuto = false;
          passportChanged = true;
        }
        if (passportChanged) passport = draft;
      }
    }

    try {
      const { error } = await supabase
        .from('students')
        .update(passportChanged ? { attendance_records: attendanceRecords, passport_data: passport } : { attendance_records: attendanceRecords })
        .eq('id', studentId);
      if (error) throw error;
      setStudents(prev => prev.map(st => (
        st.id === studentId ? { ...st, attendanceRecords, passport } : st
      )));
      logAuditCoalesced(`att:${studentId}:${dateISO}`, 'UPDATE', 'attendance', studentId,
        `تسجيل ${ATTENDANCE_LABELS[nextStatus]} للطالب «${targetStudent.name}» يوم ${day} (${dateISO})`,
        { status: previousRecorded || null }, { status: nextStatus });
      if (nextStatus === 'absent' && previousRecorded !== 'absent') {
        await notifyParentsOf(targetStudent, 'absent', dateISO, true, day);
      } else if (nextStatus !== 'absent' && previousRecorded === 'absent') {
        await notifyParentsOf(targetStudent, 'absent', dateISO, false);
      }
    } catch (error) {
      reportActionError('تعذر حفظ حضور الطالب:', error);
    }
  };

  const handleToggleTuition = async (studentId) => {
    if (guardPreview()) return;
    if (!canViewPayments) return;
    const targetStudent = students.find(st => st.id === studentId);
    if (!targetStudent) return;
    const nextPaidStatus = !targetStudent.tuitionPaid;

    try {
      const { error } = await supabase
        .from('students')
        .update({
          tuition_paid: nextPaidStatus,
          tuition_amount: nextPaidStatus ? 15 : 0
        })
        .eq('id', studentId);
      if (error) throw error;
      setStudents(prev => prev.map(st => (
        st.id === studentId
          ? { ...st, tuitionPaid: nextPaidStatus, tuitionAmount: nextPaidStatus ? 15 : 0 }
          : st
      )));
      logAudit('UPDATE', 'tuition', studentId, `${nextPaidStatus ? 'تسجيل سداد' : 'إلغاء سداد'} رسوم الطالب «${targetStudent.name}»`);
    } catch (error) {
      reportActionError('تعذر تحديث الرسوم:', error);
    }
  };

  const handleStartShift = async () => {
    if (guardPreview()) return;
    if (!currentUser?.supervisorId) {
      setActionError('تعذر بدء الدوام: لا يوجد مشرف مرتبط بحساب الدخول.');
      return;
    }
    const now = new Date();
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const dateStr = now.toISOString().split('T')[0];

    const supervisorId = currentUser?.supervisorId;
    if (!supervisorId) {
      setActionError('تعذر بدء الدوام: تعذر تحديد حساب المشرف المرتبط. سجّل الخروج ثم الدخول مرة أخرى.');
      return;
    }
    const alreadyRecordedToday = shifts.some(sh => String(sh.supervisorId) === String(supervisorId) && sh.date === dateStr);
    if (alreadyRecordedToday) return;

    try {
      const { data, error } = await supabase
        .from('supervisor_shifts')
        .insert([{
          supervisor_id: supervisorId,
          shift_date: dateStr,
          start_time: timeStr,
          end_time: null,
          duration_minutes: null,
          approved: isGeneralSupervisor
        }])
        .select()
        .single();
      if (error) throw error;
      setShifts(prev => [mapShiftRow(data, supervisors), ...prev]);
      logAudit('CREATE', 'shift', data.id, `تسجيل دوام ${data.shift_date}`);
    } catch (error) {
      reportActionError('تعذر بدء جلسة الدوام:', error);
    }
  };

  const handleEndShift = async (shiftId) => {
    if (guardPreview()) return;
    const activeShift = shifts.find(sh => sh.id === shiftId);
    if (!activeShift) return;
    if (!isGeneralSupervisor && (
      !currentUser?.supervisorId
      || String(activeShift.supervisorId) !== String(currentUser.supervisorId)
      || activeShift.approved
    )) return;
    const now = new Date();
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const [sH, sM] = activeShift.startTime.split(':').map(Number);
    const duration = Math.max(0, (now.getHours() * 60 + now.getMinutes()) - (sH * 60 + sM));

    try {
      const update = {
        end_time: timeStr,
        duration_minutes: duration,
        ...(!isGeneralSupervisor ? { approved: false } : {})
      };
      let request = supabase
        .from('supervisor_shifts')
        .update(update)
        .eq('id', shiftId);
      if (!isGeneralSupervisor) {
        request = request
          .eq('supervisor_id', currentUser.supervisorId)
          .eq('approved', false);
      }
      const { data, error } = await request.select('id').maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('لم يتم العثور على سجل دوام غير معتمد تابع لحسابك.');
      setShifts(prev => prev.map(sh => (
        sh.id === shiftId ? { ...sh, endTime: timeStr, durationMinutes: duration } : sh
      )));
      logAudit('UPDATE', 'shift', shiftId, 'إنهاء جلسة دوام');
    } catch (error) {
      reportActionError('تعذر إنهاء جلسة الدوام:', error);
    }
  };

  const handleSubmitManualShift = async (manualData) => {
    if (guardPreview()) return;
    const [sH, sM] = manualData.startTime.split(':').map(Number);
    const [eH, eM] = manualData.endTime.split(':').map(Number);
    const duration = (eH * 60 + eM) - (sH * 60 + sM);

    const supervisorId = currentUser?.supervisorId;
    if (!supervisorId) {
      reportActionError('تعذر إرسال طلب الدوام اليدوي:', new Error('تعذر تحديد حساب المشرف المرتبط. سجّل الخروج ثم الدخول مرة أخرى.'));
      return;
    }
    const alreadyRecordedDate = shifts.some(sh => String(sh.supervisorId) === String(supervisorId) && sh.date === manualData.date);
    if (alreadyRecordedDate || duration <= 0) return;

    try {
      const { data, error } = await supabase
        .from('supervisor_shifts')
        .insert([{
          supervisor_id: supervisorId,
          shift_date: manualData.date,
          start_time: manualData.startTime,
          end_time: manualData.endTime,
          duration_minutes: duration,
          approved: false
        }])
        .select()
        .single();
      if (error) throw error;
      setShifts(prev => [mapShiftRow(data, supervisors), ...prev]);
      logAudit('CREATE', 'shift', data.id, `طلب دوام يدوي ${manualData.date}`);
    } catch (error) {
      reportActionError('تعذر إرسال طلب الدوام اليدوي:', error);
    }
  };

  const handleApproveShift = async (shiftId) => {
    if (guardPreview()) return;
    if (!isGeneralSupervisor) return;
    try {
      const { error } = await supabase
        .from('supervisor_shifts')
        .update({ approved: true })
        .eq('id', shiftId);
      if (error) throw error;
      setShifts(prev => prev.map(sh => (sh.id === shiftId ? { ...sh, approved: true } : sh)));
      logAudit('UPDATE', 'shift', shiftId, 'اعتماد سجل دوام');
    } catch (error) {
      reportActionError('تعذر اعتماد سجل الدوام:', error);
    }
  };

  const handleUpdateShift = async (updatedShift) => {
    if (guardPreview()) return;
    if (!isGeneralSupervisor) return;
    try {
      const { error } = await supabase
        .from('supervisor_shifts')
        .update({
          shift_date: updatedShift.date,
          start_time: updatedShift.startTime,
          end_time: updatedShift.endTime || null,
          approved: updatedShift.approved
        })
        .eq('id', updatedShift.id);
      if (error) throw error;
      setShifts(prev => prev.map(sh => (sh.id === updatedShift.id ? updatedShift : sh)));
      logAudit('UPDATE', 'shift', updatedShift.id, `تعديل سجل دوام ${updatedShift.date}`);
    } catch (error) {
      reportActionError('تعذر تعديل سجل الدوام:', error);
    }
  };

  const handleCreateParent = async (parentData) => {
    if (guardPreview()) return false;
    if (!isGeneralSupervisor) return false;
    try {
      const { data, error } = await supabase.rpc('register_parent_account', {
        p_name: parentData.name,
        p_username: parentData.username,
        p_password: parentData.password,
        p_student_ids: parentData.studentIds
      });
      if (error) throw error;
      const result = Array.isArray(data) ? data[0] : data;
      if (!result?.success) {
        setActionNotice('');
        setActionError(result?.message || 'تعذر إنشاء حساب ولي الأمر.');
        return false;
      }
      setParents(prev => [...prev, result.parent]);
      logAudit('CREATE', 'parent', result.parent?.id, `إنشاء حساب ولي أمر «${parentData.name}»`);
      setActionError('');
      setActionNotice('تم إنشاء حساب ولي الأمر بنجاح.');
      return true;
    } catch (error) {
      reportActionError('تعذر إنشاء حساب ولي الأمر:', error);
      return false;
    }
  };

  const handleToggleParent = async (parentId, isActive) => {
    if (guardPreview()) return;
    if (!isGeneralSupervisor) return;
    try {
      const { data, error } = await supabase.rpc('set_parent_active', {
        p_user_id: parentId,
        p_is_active: isActive
      });
      if (error) throw error;
      const result = Array.isArray(data) ? data[0] : data;
      if (!result?.success) throw new Error(result?.message || 'تعذر تحديث الحساب.');
      setParents(prev => prev.map(item => item.id === parentId ? { ...item, is_active: isActive } : item));
      logAudit('UPDATE', 'parent', parentId, `${isActive ? 'تفعيل' : 'إيقاف'} حساب ولي أمر`);
    } catch (error) {
      reportActionError('تعذر تحديث حساب ولي الأمر:', error);
    }
  };

  const navItems = useMemo(() => {
    if (isParent) {
      return [
        { id: 'dashboard', label: 'الرئيسية والتنبيهات', mobileLabel: 'الرئيسية', icon: BookOpen },
        { id: 'passport', label: 'جواز سفر ابني وتسجيل الصلاة', icon: BookOpen },
        { id: 'analytics', label: 'إحصاء الشعبة', icon: Award }
      ];
    }
    const items = [
      { id: 'dashboard', label: 'الرئيسية والتعاميم', mobileLabel: 'الرئيسية', icon: BookOpen },
      { id: 'passport', label: 'جواز سفر الطالب', icon: BookOpen },
      { id: 'analytics', label: 'الإحصائيات والترتيب', icon: Award },
      { id: 'attendance', label: 'حضور وغياب الطلاب', icon: Calendar },
      { id: 'azkari', label: 'جدول الشعب', icon: Clock },
      { id: 'quran_prayer', label: 'الأذكار والصلاة', icon: Compass },
      { id: 'self_attendance', label: 'تسجيل دوامي (البصمة)', icon: Clock }
    ];

    items.push({ id: 'classes', label: isGeneralSupervisor ? 'إدارة الشُعب' : 'بيانات شُعبتي وطلابي', icon: Layers });

    if (canViewAudit) items.push({ id: 'audit', label: 'سجل العمليات', icon: Shield });

    if (isGeneralSupervisor) {
      items.push({ id: 'supervisors', label: 'شؤون المشرفين والدوام', icon: Shield });
      items.push({ id: 'parents', label: 'حسابات أولياء الأمور', icon: Users });
      if (canViewPayments) items.push({ id: 'tuition', label: 'الدفع والأمور المالية', icon: DollarSign });
      items.push({ id: 'trash', label: 'سلة المهملات والمحذوفات', icon: Trash2 });
    }

    return items;
  }, [isGeneralSupervisor, isParent, canViewPayments, canViewAudit]);

  // Tabs pinned to the phone's bottom bar; everything else lives in the "المزيد" menu.
  const bottomNavItems = ['dashboard', 'passport', 'analytics', 'self_attendance']
    .map(tabId => navItems.find(tab => tab.id === tabId))
    .filter(Boolean);

  useEffect(() => {
    if (isParent && !PARENT_TABS.includes(activeTab)) setActiveTab('dashboard');
  }, [isParent, activeTab]);

  useEffect(() => {
    if (activeTab === 'tuition' && !canViewPayments) setActiveTab('dashboard');
  }, [activeTab, canViewPayments]);

  useEffect(() => {
    if (activeTab === 'audit' && !canViewAudit) setActiveTab('dashboard');
  }, [activeTab, canViewAudit]);

  // Apply the personal landing tab (and a parent's default child) once after each login.
  useEffect(() => {
    if (!realUser?.id) {
      landingAppliedRef.current = null;
      return;
    }
    if (isLoading || !settingsReady || isPreviewing || landingAppliedRef.current === realUser.id) return;
    landingAppliedRef.current = realUser.id;
    const wanted = userSettings.defaultTab;
    if (wanted && wanted !== 'dashboard' && navItems.some(item => item.id === wanted)) setActiveTab(wanted);
    if (realRole === ROLES.PARENT && userSettings.defaultChildId
      && (realUser.studentIds || []).map(String).includes(String(userSettings.defaultChildId))) {
      setActiveStudentId(userSettings.defaultChildId);
    }
  }, [realUser?.id, isLoading, settingsReady, isPreviewing, navItems, userSettings.defaultTab, userSettings.defaultChildId]);

  if (authLoading) {
    return (
      <div dir="rtl" className="min-h-screen bg-gradient-to-br from-emerald-950 via-emerald-900 to-teal-950 flex items-center justify-center p-4 animate-fadeIn">
        <div className="w-full max-w-lg text-center text-white">
          <p className="text-amber-300 text-xl sm:text-2xl font-black tracking-wide">بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ</p>
          <div className="mt-6 mx-auto w-20 h-20 rounded-3xl bg-amber-400 text-emerald-950 flex items-center justify-center shadow-2xl animate-pulse">
            <BookOpen className="w-10 h-10" />
          </div>
          <p className="mt-6 px-4 text-emerald-100 text-base leading-8">{welcomeDua}</p>
          <p className="mt-8 text-sm font-bold text-emerald-100 animate-pulse">جاري تحميل بيانات مركز ريحان...</p>
        </div>
      </div>
    );
  }

  if (!localSession) {
    return (
      <LoginScreen
        onLogin={handleLogin}
        error={authError}
        isSubmitting={isSigningIn}
      />
    );
  }

  if (!currentUser) {
    return (
      <LoginScreen
        onLogin={handleLogin}
        error={authError || 'تعذر تحميل بيانات المشرف. سجّل الدخول مرة أخرى.'}
        isSubmitting={isSigningIn}
      />
    );
  }

  if (isLoading) {
    return (
      <div dir="rtl" className="min-h-screen bg-[#F4F6F8] flex items-center justify-center p-4 animate-fadeIn">
        <div className="bg-white rounded-3xl border border-slate-200 shadow-xl p-5 md:p-8 max-w-sm w-full mx-auto text-center space-y-4">
          <p className="text-emerald-900 text-lg font-black tracking-wide">بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ</p>
          <div className="w-14 h-14 mx-auto rounded-2xl bg-emerald-900 text-amber-300 flex items-center justify-center shadow-md">
            <BookOpen className="w-7 h-7" />
          </div>
          <p className="px-2 text-sm leading-7 text-slate-700">{welcomeDua}</p>
          <p className="text-sm font-black text-slate-900 animate-pulse">جاري تحميل بيانات مركز ريحان...</p>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
            <div className="h-full w-2/3 rounded-full bg-emerald-700 animate-pulse" />
          </div>
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div dir="rtl" className="min-h-screen bg-slate-50 flex items-center justify-center p-4 md:p-6">
        <div className="bg-white rounded-3xl border border-rose-200 shadow-sm p-5 md:p-8 text-center space-y-4 max-w-md">
          <AlertCircle className="w-10 h-10 mx-auto text-rose-600" />
          <h1 className="text-base font-black text-slate-900">تعذر تحميل بيانات المركز</h1>
          <p className="text-xs leading-6 text-slate-600">{loadError}</p>
          <button
            type="button"
            onClick={() => setReloadKey(value => value + 1)}
            className="min-h-11 px-5 rounded-xl bg-emerald-800 text-white text-xs font-bold hover:bg-emerald-900"
          >
            إعادة المحاولة
          </button>
        </div>
      </div>
    );
  }

  return (
    <AccessContext.Provider value={accessValue}>
    <UserSettingsContext.Provider value={userSettings}>
    <TermContext.Provider value={{ termStartDate, onChangeTermStart: isGeneralSupervisor ? handleChangeTermStart : null }}>
    <div
      dir="rtl"
      className="min-h-screen bg-[#F4F6F8] text-slate-800 font-sans leading-relaxed overflow-x-clip pb-24 md:pb-12 [&_input]:bg-white [&_input]:text-slate-900 [&_select]:bg-white [&_select]:text-slate-900"
      style={{ colorScheme: 'light' }}
    >
      {actionNotice && (
        <div className={`fixed ${isPreviewing ? 'top-28' : 'top-4'} left-4 right-4 md:left-auto md:right-4 md:max-w-md z-[70] rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 shadow-lg`}>
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
            <p className="flex-1 leading-6">{actionNotice}</p>
            <button type="button" onClick={() => setActionNotice('')} className="min-h-11 min-w-11 rounded-xl hover:bg-emerald-100" aria-label="إغلاق التنبيه">
              <X className="mx-auto h-4 w-4" />
            </button>
          </div>
        </div>
      )}
      {actionError && (
        <div className={`fixed ${isPreviewing ? 'top-28' : 'top-4'} left-4 right-4 md:left-auto md:right-4 md:max-w-md z-[70] rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 shadow-lg`}>
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
            <p className="flex-1 leading-6">{actionError}</p>
            <button
              type="button"
              onClick={() => setActionError('')}
              className="min-h-11 min-w-11 rounded-xl text-rose-700 hover:bg-rose-100"
              aria-label="إغلاق التنبيه"
            >
              <X className="mx-auto h-4 w-4" />
            </button>
          </div>
        </div>
      )}
      <div className="sticky top-0 z-40">
        {isPreviewing && (
          <div role="status" className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-amber-600 bg-amber-400 px-4 py-2 text-emerald-950 shadow-md">
            <div className="flex flex-wrap items-center gap-2 text-sm font-black">
              <Eye className="h-5 w-5 shrink-0" />
              <span>وضع المعاينة: تشاهد الشاشة الآن كـ {previewState.roleLabel} {previewState.accountLabel}</span>
              <span className="rounded-full bg-emerald-950/10 px-2 py-0.5 text-xs font-bold">للقراءة فقط</span>
            </div>
            <button
              type="button"
              onClick={handleEndPreview}
              className="flex min-h-11 items-center gap-1.5 rounded-xl bg-emerald-950 px-4 text-xs font-black text-amber-300 hover:bg-emerald-900 md:min-h-9"
            >
              <X className="h-4 w-4" />
              <span>إنهاء المعاينة</span>
            </button>
          </div>
        )}
      <header className="bg-emerald-950 text-white shadow-lg">
        <div className="w-full px-3 py-2 md:px-4 md:py-3 flex items-center justify-between gap-2 md:flex-wrap md:gap-3">
          <button
            type="button"
            onClick={() => setActiveTab('dashboard')}
            className="flex min-w-0 flex-1 items-center gap-2.5 md:flex-none md:gap-3 text-right cursor-pointer"
            aria-label="الانتقال إلى الصفحة الرئيسية"
          >
            <div className="w-10 h-10 shrink-0 rounded-2xl bg-amber-400 text-emerald-950 flex items-center justify-center font-black shadow-md">
              <BookOpen className="w-6 h-6" />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-base font-black text-amber-300">مركز ريحان القرآني</h1>
              <p className="hidden md:block text-[11px] text-emerald-300">منظومة الإدارة وجواز سفر الطالب التفاعلي</p>
              <p className="hidden md:block text-[10px] text-amber-200 mt-1">{liveDates.hijri} · {liveDates.gregorian}</p>
              <p className="md:hidden truncate text-[11px] text-amber-200">{liveDates.hijri}</p>
            </div>
          </button>

          <div className="flex shrink-0 items-center gap-2">
            <button type="button" onClick={handleOpenSettings} className="hidden md:block min-h-11 min-w-11 rounded-xl bg-emerald-900 text-emerald-100 hover:bg-emerald-800" aria-label="إعداداتي" title="إعداداتي">
              <Settings className="mx-auto w-5 h-5" />
            </button>
            <button type="button" onClick={() => { setActiveTab('dashboard'); setToastAnnouncement(null); }} className="relative min-h-11 min-w-11 rounded-xl bg-emerald-900 text-emerald-100 hover:bg-emerald-800" aria-label="الإشعارات">
              <Bell className="mx-auto w-5 h-5" />
              {unreadAnnouncements.length > 0 && <span className="absolute -top-1 -left-1 min-w-5 h-5 px-1 rounded-full animate-pulse bg-rose-500 text-white text-[10px] font-black flex items-center justify-center">{unreadAnnouncements.length}</span>}
            </button>
            <div className="hidden sm:block min-w-0 max-w-[9rem] md:max-w-none bg-emerald-900/80 px-2.5 py-1.5 md:px-3 md:py-2 rounded-2xl border border-emerald-800">
              <p className="truncate text-[11px] md:text-xs font-bold text-amber-300">
                {realUser?.roleTitle || getDefaultRoleTitle(realUser?.role)}
              </p>
              <p className="truncate text-[11px] md:text-[10px] text-emerald-200">{realUser?.name || realUser?.full_name || 'المشرف'}</p>
            </div>

            <div className="hidden md:flex items-center gap-2">
              {isGeneralSupervisor && (
                <button
                  type="button"
                  onClick={() => setIsTrashModalOpen(true)}
                  className="min-h-11 px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center gap-1.5 shadow-sm transition-all"
                  title="عرض العناصر المحذوفة وسلة المهملات"
                >
                  <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                  <span>سلة المهملات</span>
                  {trashItems.length > 0 && (
                    <span className="w-4 h-4 rounded-full bg-rose-500 text-white text-[10px] font-black flex items-center justify-center font-mono">
                      {trashItems.length}
                    </span>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={handleLogout}
                className="min-h-11 px-3 py-1.5 rounded-xl text-xs font-bold bg-rose-900/70 hover:bg-rose-800 text-rose-100 border border-rose-700 flex items-center gap-1.5 transition-all"
                title="تسجيل الخروج"
              >
                <LogOut className="w-4 h-4" />
                <span>خروج</span>
              </button>

              {!isParent && (
<button
                type="button"
                onClick={() => setIsEnrollModalOpen(true)}
                className="min-h-11 px-3.5 py-1.5 rounded-xl text-xs font-bold bg-amber-400 hover:bg-amber-300 text-emerald-950 flex items-center gap-1.5 shadow-sm transition-all"
              >
                <UserPlus className="w-4 h-4" />
                <span>تسجيل طالب جديد</span>
              </button>
)}
            </div>

            <button
              type="button"
              onClick={() => setIsMobileMenuOpen(true)}
              className="block md:hidden min-h-11 min-w-11 rounded-xl bg-emerald-900 text-emerald-100 hover:bg-emerald-800"
              aria-label="فتح قائمة النظام"
              title="فتح قائمة النظام"
            >
              <Menu className="mx-auto w-5 h-5" />
            </button>
          </div>
        </div>

        <div
          className="hidden md:flex items-center gap-1 overflow-x-auto w-full px-4 py-2 border-t border-emerald-900/60 scrollbar-none [&::-webkit-scrollbar]:hidden"
          style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
        >
          {navItems.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  if (tab.id === 'trash') {
                    setIsTrashModalOpen(true);
                  } else {
                    setActiveTab(tab.id);
                  }
                  setIsMobileMenuOpen(false);
                }}
                className={`min-h-11 px-4 py-2 rounded-2xl text-xs font-bold flex items-center gap-2 whitespace-nowrap transition-all ${
                  isActive
                    ? 'bg-emerald-800 text-white shadow-xs'
                    : 'text-emerald-300 hover:bg-emerald-900/50 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
        {canPreview && (
          <div className="hidden md:block w-full border-t border-emerald-900/60 px-4 py-2">
            <PreviewSwitcher
              previewConfig={previewState ? previewConfig : null}
              supervisors={supervisors}
              classes={classes}
              parents={parents}
              students={students}
              onChange={handleStartPreview}
            />
          </div>
        )}
      </header>
      </div>
      {toastAnnouncement && <div className="fixed top-20 left-4 right-4 md:left-auto md:w-[28rem] z-[70] bg-white border border-amber-300 shadow-xl rounded-2xl p-4"><div className="flex items-start gap-3"><p className="flex-1 font-black text-slate-900">🔔 لديك رسالة / تعميم جديد من الإدارة: {toastAnnouncement.title}</p><button type="button" onClick={() => setToastAnnouncement(null)} className="min-h-11 min-w-11 rounded-xl text-slate-500 hover:bg-slate-100" aria-label="إغلاق الإشعار"><X className="mx-auto w-4 h-4" /></button></div><div className="flex gap-3 mt-3"><button type="button" onClick={() => { setActiveTab('dashboard'); setToastAnnouncement(null); }} className="text-xs font-bold text-emerald-700">عرض الرسالة</button><button type="button" onClick={() => markAnnouncementRead(toastAnnouncement.id)} className="text-xs font-bold text-slate-500">تحديد كمقروء</button></div></div>}

      {isMobileMenuOpen && (
        <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label="قائمة صفحات النظام">
          <button
            type="button"
            className="absolute inset-0 bg-slate-950/60"
            onClick={() => setIsMobileMenuOpen(false)}
            aria-label="إغلاق القائمة"
          />
          <aside className="absolute right-0 top-0 bottom-0 max-w-sm bg-emerald-950 text-white border-l border-emerald-800 shadow-2xl p-4 overflow-y-auto" style={{ width: 'min(88vw, 20rem)' }}>
            <div className="flex items-center justify-between border-b border-emerald-800 pb-3 mb-3">
              <div>
                <p className="text-sm font-black text-amber-300">قائمة النظام</p>
                <p className="text-[11px] text-emerald-200">
                  {realUser?.roleTitle || getDefaultRoleTitle(realUser?.role)}
                  {realUser?.name ? ` · ${realUser.name}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsMobileMenuOpen(false)}
                className="min-h-11 min-w-11 rounded-xl text-emerald-200 hover:bg-emerald-900"
                aria-label="إغلاق القائمة"
              >
                <X className="mx-auto w-5 h-5" />
              </button>
            </div>
            {canPreview && (
              <div className="mb-3 rounded-2xl border border-emerald-800 bg-emerald-900/50 p-3">
                <PreviewSwitcher
                  previewConfig={previewState ? previewConfig : null}
                  supervisors={supervisors}
                  classes={classes}
                  parents={parents}
                  students={students}
                  onChange={handleStartPreview}
                />
              </div>
            )}
            <div className="space-y-1">
              {navItems.map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      if (tab.id === 'trash') {
                        setIsTrashModalOpen(true);
                      } else {
                        setActiveTab(tab.id);
                      }
                      setIsMobileMenuOpen(false);
                    }}
                    className={`w-full min-h-12 px-3 rounded-xl flex items-center gap-3 text-right text-sm ${
                      isActive ? 'bg-amber-400 text-emerald-950 font-black' : 'text-emerald-100 hover:bg-emerald-900/70'
                    }`}
                  >
                    <Icon className="w-5 h-5 shrink-0" />
                    <span>{tab.mobileLabel || tab.label}</span>
                  </button>
                );
              })}
              {!isParent && (
<button
                type="button"
                onClick={() => {
                  setIsEnrollModalOpen(true);
                  setIsMobileMenuOpen(false);
                }}
                className="w-full min-h-11 px-3 rounded-xl flex items-center gap-3 text-right text-sm font-bold text-emerald-100 hover:bg-emerald-900/70"
              >
                <UserPlus className="w-5 h-5 shrink-0" />
                <span>تسجيل طالب جديد</span>
              </button>
)}
              <button
                type="button"
                onClick={handleOpenSettings}
                className="w-full min-h-12 px-3 rounded-xl flex items-center gap-3 text-right text-sm font-bold text-emerald-100 hover:bg-emerald-900"
              >
                <Settings className="w-5 h-5 shrink-0" />
                <span>إعداداتي</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsMobileMenuOpen(false);
                  handleLogout();
                }}
                className="w-full min-h-12 px-3 rounded-xl flex items-center gap-3 text-right text-sm font-bold text-rose-200 hover:bg-rose-900/40"
              >
                <LogOut className="w-5 h-5 shrink-0" />
                <span>تسجيل الخروج</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      <main className="w-full min-w-0 overflow-x-clip px-3 sm:px-4 lg:px-8 pt-3 md:pt-4 pb-28 md:pb-10 space-y-4 md:space-y-6">
        {showPermissionBar && (
          <NotificationPermissionBar onEnable={handleRequestNotificationPermission} onDismiss={handleDismissPermissionBar} />
        )}
        {isGeneralSupervisor && pendingStudents.length > 0 && (
          <div className="bg-amber-50 border border-amber-200 p-4 rounded-3xl flex flex-wrap items-center justify-between gap-3 shadow-xs">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-2xl bg-amber-400 text-emerald-950 flex items-center justify-center font-bold">
                <AlertCircle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-black text-amber-950">
                  يوجد {pendingStudents.length} طلاب جدد بانتظار الاعتماد والموافقة
                </h3>
                <p className="text-xs text-amber-800">
                  لن يُمنح الطالب دفتر جواز سفر ولن يظهر في السجلات حتى يتم اعتماده من المشرف العام.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {pendingStudents.map(st => (
                <div key={st.id} className="bg-white px-3 py-1.5 rounded-xl border border-amber-200 flex items-center gap-2 text-xs">
                  <span className="font-bold text-slate-800">{st.name}</span>
                  <button
                    type="button"
                    onClick={() => handleApproveStudent(st.id)}
                    className="px-2.5 py-0.5 rounded-lg bg-emerald-800 text-white font-bold text-[11px] hover:bg-emerald-900"
                  >
                    قبول واعتماد ✓
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Tab Views */}
        {activeTab === 'dashboard' && isParent && (
          <ParentHomeView
            kids={roleScopedStudents}
            allStudents={students}
            classes={classes}
            activeCenterDays={activeCenterDays}
            currentUser={currentUser}
            onOpenPassport={(id) => { setActiveStudentId(id); setActiveTab('passport'); }}
            notifications={parentNotifications}
            unreadCount={parentUnread}
            onMarkNotificationsRead={handleMarkNotificationsRead}
            announcements={announcements.filter(item => ['all', 'parents'].includes(item.audience || 'staff') && (item.target_type || 'all') === 'all')}
          />
        )}
        {activeTab === 'dashboard' && !isParent && (
          <DashboardView
            students={roleScopedStudents}
            classes={classes}
            shifts={shifts}
            announcements={announcements}
            supervisors={supervisors}
            currentUser={currentUser}
            isGeneralSupervisor={isGeneralSupervisor}
            activeCenterDays={activeCenterDays}
            setActiveTab={setActiveTab}
            onCreateAnnouncement={handleCreateAnnouncement}
            onDeleteAnnouncement={handleDeleteAnnouncement}
            onMarkAnnouncementRead={markAnnouncementRead}
            readAnnouncementIds={readAnnouncementIds}
            onSaveWelcomeDua={saveWelcomeDua}
            welcomeDua={welcomeDua}
            onStartShift={handleStartShift}
            onEndShift={handleEndShift}
          />
        )}
        {activeTab === 'passport' && (
          <StudentPassportView
            students={roleScopedStudents}
            classes={classes}
            currentUser={currentUser}
            activeStudentId={activeStudentId}
            onSelectStudent={(id) => setActiveStudentId(id)}
            onUpdatePassport={handleUpdatePassport}
            isGeneralSupervisor={isGeneralSupervisor}
            isParent={isParent}
            activeCenterDays={activeCenterDays}
            onToggleCenterDay={handleToggleCenterDay}
          />
        )}

        {activeTab === 'analytics' && isParent && (
          <ParentClassStatsView
            kids={roleScopedStudents}
            allStudents={students}
            classes={classes}
            activeCenterDays={activeCenterDays}
          />
        )}

        {activeTab === 'analytics' && !isParent && (
          <PassportAnalyticsView
            students={roleScopedStudents}
            classes={classes}
            currentUser={currentUser}
            isGeneralSupervisor={isGeneralSupervisor}
            activeCenterDays={activeCenterDays}
          />
        )}

        {activeTab === 'attendance' && (
          <AttendanceRegister
            students={roleScopedStudents}
            classes={classes}
            currentUser={currentUser}
            isGeneralSupervisor={isGeneralSupervisor}
            onToggleAttendance={handleToggleAttendance}
            activeCenterDays={activeCenterDays}
            onToggleCenterDay={handleToggleCenterDay}
          />
        )}

        {activeTab === 'self_attendance' && (
          <StaffSelfAttendanceView
            currentUser={currentUser}
            shifts={shifts}
            onStartShift={handleStartShift}
            onEndShift={handleEndShift}
            onSubmitManualShift={handleSubmitManualShift}
          />
        )}

        {activeTab === 'azkari' && (
          <AzkariView
            schedules={classSchedules}
            prayerTimes={prayerTimes}
            classes={classes}
            currentUser={currentUser}
            isGeneralSupervisor={isGeneralSupervisor}
            onSaveSchedule={handleSaveClassSchedule}
          />
        )}

        {activeTab === 'quran_prayer' && (
          <QuranPrayerView
            prayerTimes={prayerTimes}
            isGeneralSupervisor={isGeneralSupervisor}
            onSavePrayerTimes={handleSavePrayerTimes}
          />
        )}

        {activeTab === 'audit' && canViewAudit && <AuditLogView userId={realUser?.id} />}

        {activeTab === 'tuition' && canViewPayments && (
          <TuitionManagementView
            students={students}
            classes={classes}
            onToggleTuition={handleToggleTuition}
          />
        )}

        {activeTab === 'parents' && isGeneralSupervisor && (
          <ParentsManagementView
            parents={parents}
            students={students}
            classes={classes}
            onCreateParent={handleCreateParent}
            onToggleParent={handleToggleParent}
          />
        )}

        {activeTab === 'supervisors' && isGeneralSupervisor && (
          <SupervisorsManagementView
            supervisors={supervisors}
            classes={classes}
            shifts={shifts}
            onAddSupervisor={handleAddSupervisor}
            onUpdateSupervisor={handleUpdateSupervisor}
            onDeleteSupervisor={handlePromptDeleteSupervisor}
            onApproveShift={handleApproveShift}
            onUpdateShift={handleUpdateShift}
          />
        )}

        {activeTab === 'classes' && (
          <ClassesManagementView
            classes={classes}
            students={students}
            currentUser={currentUser}
            onAddClass={handleAddClass}
            onUpdateClass={handleUpdateClass}
            onEditStudent={(st) => setEditingStudent(st)}
            onDeleteStudent={handlePromptDeleteStudent}
            onDeleteClass={handlePromptDeleteClass}
            isGeneralSupervisor={isGeneralSupervisor}
          />
        )}
      </main>

      <nav
        aria-label="التنقل السريع"
        className="fixed bottom-0 left-0 right-0 z-40 bg-emerald-950 border-t border-emerald-800/80 shadow-[0_-4px_20px_rgba(0,0,0,0.3)] md:hidden px-2 py-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]"
      >
        <div className="grid gap-1 max-w-lg mx-auto" style={{ gridTemplateColumns: `repeat(${bottomNavItems.length + 1}, minmax(0, 1fr))` }}>
          {bottomNavItems
            .map(tab => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`min-h-14 rounded-xl text-[11px] font-bold flex flex-col items-center justify-center gap-0.5 transition-all ${
                    isActive ? 'bg-amber-400 text-emerald-950 font-black shadow-md' : 'text-emerald-200 hover:bg-emerald-900 hover:text-white'
                  }`}
                >
                  <Icon className="w-5 h-5" />
                  <span>{tab.id === 'dashboard' ? 'الرئيسية' : tab.id === 'passport' ? 'الجواز' : tab.id === 'analytics' ? 'الإحصائيات' : 'البصمة'}</span>
                </button>
              );
            })}
          <button
            type="button"
            onClick={() => setIsMobileMenuOpen(true)}
            aria-label="فتح قائمة النظام"
            className="min-h-14 rounded-xl text-[11px] font-bold flex flex-col items-center justify-center gap-0.5 text-emerald-200 hover:bg-emerald-900 hover:text-white"
          >
            <Menu className="w-5 h-5" />
            <span>المزيد</span>
          </button>
        </div>
      </nav>

      {isEnrollModalOpen && (
        <StudentEnrollModal
          classes={classes}
          currentUser={currentUser}
          onClose={() => setIsEnrollModalOpen(false)}
          onEnroll={handleEnrollStudent}
        />
      )}

      {editingStudent && (
        <StudentEditModal
          student={editingStudent}
          classes={classes}
          onClose={() => setEditingStudent(null)}
          onSave={handleUpdateStudent}
        />
      )}

      {confirmDeleteModal.isOpen && confirmDeleteModal.item && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-3xl max-w-sm w-full p-4 md:p-6 shadow-2xl border border-slate-200 space-y-4 text-center">
            <div className="w-14 h-14 rounded-2xl bg-rose-50 text-rose-600 mx-auto flex items-center justify-center">
              <Trash2 className="w-7 h-7" />
            </div>

            <div>
              <h3 className="text-base font-black text-slate-900">
                تأكيد حذف {
                  confirmDeleteModal.type === 'student'
                    ? 'الطالب'
                    : confirmDeleteModal.type === 'supervisor'
                      ? 'المشرف'
                      : 'الشُعبة'
                }
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                هل أنت متأكد من رغبتك في حذف <strong className="text-slate-800">{confirmDeleteModal.item.name}</strong>؟
              </p>
            </div>

            <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3 text-right text-xs text-amber-900 space-y-1">
              <div className="font-bold flex items-center gap-1.5">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>سيتم نقله إلى سلة المهملات:</span>
              </div>
              <p className="text-[11px] text-amber-800">
                لن يتم حذفه نهائياً مباشرة، يمكنك استعادته في أي وقت من خلال سلة المهملات.
              </p>
            </div>

            <div className="flex items-center justify-center gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setConfirmDeleteModal({ isOpen: false, item: null, type: null })}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100"
              >
                إلغاء التراجع
              </button>
              <button
                type="button"
                onClick={handleConfirmMoveToTrash}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-rose-600 text-white hover:bg-rose-700 shadow-sm"
              >
                نقل إلى سلة المهملات
              </button>
            </div>
          </div>
        </div>
      )}

      {isTrashModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-3xl max-w-2xl w-full p-4 md:p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center">
                  <Trash2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-black text-slate-900">سلة المهملات والمحذوفات</h3>
                  <p className="text-xs text-slate-500">استعادة الطلاب أو المشرفين أو الشُعب المحذوفة أو مسحها نهائياً.</p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setIsTrashModalOpen(false)}
                className="p-1 rounded-xl text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="max-h-96 overflow-y-auto space-y-2">
              {trashItems.map(item => {
                const isStudent = item.type === 'student';
                const isClass = item.type === 'class';
                return (
                  <div key={item.id} className="bg-slate-50 hover:bg-slate-100/80 p-3.5 rounded-2xl border border-slate-200 flex items-center justify-between gap-3 text-xs">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                          isStudent ? 'bg-blue-100 text-blue-900' : 'bg-amber-100 text-amber-950'
                        }`}>
                          {isStudent ? 'طالب' : isClass ? 'شُعبة' : 'مشرف'}
                        </span>
                        <h4 className="font-black text-slate-900 text-sm">{item.data.name}</h4>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        تاريخ الحذف: <span className="font-mono">{item.deletedAt}</span>
                        {' • '}
                        المنفذ: <span className="font-bold">{item.deletedBy || 'المشرف العام'}</span>
                        {' • '}
                        {isStudent
                          ? `الأجزاء: ${item.data.juzMemorized}`
                          : isClass
                            ? `${item.data.room} • ${item.data.level}`
                            : ('roleTitle' in item.data ? item.data.roleTitle : 'بيانات المشرف')}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleRestoreFromTrash(item.id)}
                        className="px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-bold border border-emerald-300 flex items-center gap-1 transition-all"
                        title="استعادة وإرجاع للسجلات النشطة"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>استعادة</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handlePermanentDelete(item.id)}
                        className="p-1.5 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 border border-slate-200 transition-all"
                        title="حذف نهائي بدون استرجاع"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}

              {trashItems.length === 0 && (
                <div className="py-12 text-center space-y-2">
                  <Trash2 className="w-10 h-10 text-slate-300 mx-auto" />
                  <p className="text-xs text-slate-500 font-bold">سلة المهملات فارغة حالياً.</p>
                </div>
              )}
            </div>

            <div className="flex justify-end pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setIsTrashModalOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-700"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}
      <ScheduleAlertStack alerts={scheduleAlerts} onDismiss={dismissScheduleAlert} lowered={isPreviewing} />
      {isSettingsOpen && (
        <MySettingsModal
          settings={userSettings}
          role={realRole}
          userId={realUser?.id}
          navItems={navItems}
          classes={classes}
          kids={roleScopedStudents}
          assignedClass={classes.find(item => String(item.id) === String(realUser?.assignedClassId))}
          permission={notificationPermission}
          onRequestPermission={handleRequestNotificationPermission}
          onSave={handleSaveSettings}
          onClose={() => setIsSettingsOpen(false)}
        />
      )}
    </div>
    </TermContext.Provider>
    </UserSettingsContext.Provider>
    </AccessContext.Provider>
  );
}
