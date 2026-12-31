import { supabase } from './supabase.js?v=2026123016';
import { logout } from './auth.js?v=2026123016';
import {
  esc, toast, showError, formatDateRu, gradeClass,
  openGradePicker, calcStudentStats, renderStudentStats,
} from './ui.js?v=2026123016';

const LS_STUDENT = 'sg_student_id';
const k = (...parts) => parts.join(':');

let app;
let topbar;

const state = {
  studentId: null,
  tab: 'active', // 'active' | 'all' | 'info'
  student: null,
  discipline: null,
  lessons: [],
  tasksByLesson: new Map(),
  attendance: new Map(), // key: lessonId:studentId → status
  grades: new Map(),     // key: taskId → grade row
};

export async function initStudentApp(appEl) {
  app = appEl;
  topbar = document.getElementById('topbar');

  topbar.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'switch-code' || btn.dataset.action === 'logout') {
      onExit(btn.dataset.action);
    }
  });

  app.addEventListener('click', onClick);

  state.studentId = localStorage.getItem(LS_STUDENT);
  if (!state.studentId) {
    renderNoAccess('Введите код дисциплины, чтобы войти в кабинет.');
    return;
  }

  try {
    await loadData();
  } catch (err) {
    console.error(err);
    localStorage.removeItem(LS_STUDENT);
    renderNoAccess('Не удалось открыть кабинет: код недействителен или дисциплина в архиве. Введите код заново.');
    return;
  }

  render();
}

async function onExit(action) {
  if (action === 'switch-code') {
    localStorage.removeItem(LS_STUDENT);
    location.href = 'index.html';
    return;
  }
  await logout();
}

async function loadData() {
  const sid = state.studentId;

  const { data: student, error: e1 } = await supabase
    .from('students').select('*').eq('id', sid).maybeSingle();
  if (e1) throw e1;
  if (!student) throw new Error('Студент не найден');

  const { data: discipline, error: e2 } = await supabase
    .from('disciplines').select('*').eq('id', student.discipline_id).maybeSingle();
  if (e2) throw e2;
  if (!discipline) throw new Error('Дисциплина не найдена');

  const { data: lessons, error: e3 } = await supabase
    .from('lessons').select('*').eq('discipline_id', discipline.id)
    .order('date').order('created_at');
  if (e3) throw e3;

  let tasks = [];
  let attendance = [];
  let grades = [];

  if (lessons.length) {
    const ids = lessons.map((l) => l.id);
    const tRes = await supabase
      .from('tasks').select('*').in('lesson_id', ids)
      .order('position').order('created_at');
    if (tRes.error) throw tRes.error;
    tasks = tRes.data || [];

    const aRes = await supabase.from('attendance').select('*').eq('student_id', sid);
    if (aRes.error) throw aRes.error;
    attendance = aRes.data || [];

    const gRes = await supabase.from('grades').select('*').eq('student_id', sid);
    if (gRes.error) throw gRes.error;
    grades = gRes.data || [];
  }

  const tasksByLesson = new Map();
  for (const t of tasks) {
    if (!tasksByLesson.has(t.lesson_id)) tasksByLesson.set(t.lesson_id, []);
    tasksByLesson.get(t.lesson_id).push(t);
  }
  for (const arr of tasksByLesson.values()) {
    arr.sort((a, b) => (a.position - b.position) || String(a.created_at).localeCompare(String(b.created_at)));
  }

  state.student = student;
  state.discipline = discipline;
  state.lessons = lessons;
  state.tasksByLesson = tasksByLesson;
  state.attendance = new Map(attendance.map((a) => [k(a.lesson_id, sid), a.status]));
  state.grades = new Map(grades.map((g) => [g.task_id, g]));
}

// ------------------------------------------------------------
// Рендер
// ------------------------------------------------------------

function renderTopbar() {
  const title = state.discipline ? state.discipline.title : 'Кабинет студента';
  topbar.innerHTML = `
    <div class="topbar-left">
      <span class="brand">Оценки студентов</span>
    </div>
    <div class="topbar-right">
      <span class="topbar-user">${esc(title)}</span>
      <button class="btn btn-ghost btn-small" data-action="switch-code">Другой код</button>
      <button class="btn btn-ghost btn-small" data-action="logout">Выйти</button>
    </div>`;
}

function render() {
  renderTopbar();
  if (!state.discipline) return;

  const tabs = `
    <div class="tabs student-tabs">
      <button class="tab ${state.tab === 'active' ? 'active' : ''}" data-tab="active">Активно</button>
      <button class="tab ${state.tab === 'all' ? 'active' : ''}" data-tab="all">Все оценки</button>
      <button class="tab ${state.tab === 'info' ? 'active' : ''}" data-tab="info">Информация</button>
    </div>`;

  app.innerHTML = `${tabs}${state.tab === 'info' ? renderInfo() : renderGrades(state.tab === 'active')}`;
}

function renderInfo() {
  const d = state.discipline;
  const s = state.student;
  const url = d.materials_url || '';
  const stats = calcStudentStats({
    lessons: state.lessons,
    tasksByLesson: state.tasksByLesson,
    isPresent: (lessonId) => state.attendance.get(k(lessonId, s.id)) === 'present',
    gradeOf: (taskId) => state.grades.get(taskId),
  });

  return `<div class="student-page">
    <div class="section-title">Статистика</div>
    ${renderStudentStats(stats)}
    <div class="info-card">
      <div class="info-row">
        <span class="info-label">Дисциплина</span>
        <span>${esc(d.title)}</span>
      </div>
      <div class="info-row">
        <span class="info-label">Преподаватель</span>
        <span>${esc(d.teacher_display_name)}</span>
      </div>
      <div class="info-row">
        <span class="info-label">Папка с заданиями</span>
        <span>${url
          ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">Материалы по дисциплине →</a>`
          : '<span class="muted">не указана</span>'}</span>
      </div>
      <div class="info-row">
        <span class="info-label">Студент</span>
        <span>${esc(s.full_name)}</span>
      </div>
      <div class="info-row">
        <span class="info-label">Номер студенческого</span>
        <span>${esc(s.gradebook_no)}</span>
      </div>
      <div class="info-row info-note">
        <span class="info-label">Примечание</span>
        <span>${d.description ? esc(d.description) : '<span class="muted">—</span>'}</span>
      </div>
    </div>
  </div>`;
}

function renderGrades(activeOnly = false) {
  const { student, lessons, tasksByLesson, attendance, grades } = state;

  if (!lessons.length) {
    return `<div class="student-page">
      <div class="student-name-line">${esc(student.full_name)} · № ${esc(student.gradebook_no)}</div>
      <div class="empty">Занятий пока нет.</div>
    </div>`;
  }

  let hasEditable = false;

  const blocks = lessons.map((l) => {
    // Посещаемость: по умолчанию — пропуск (пока преподаватель не отметил присутствие).
    const att = attendance.get(k(l.id, student.id)) === 'present' ? 'present' : 'absent';
    const allTasks = tasksByLesson.get(l.id) || [];
    // Вкладка «Активно»: только активности, где студент ещё может выбрать оценку
    // (режим «Активно», присутствовал, оценки ещё нет). После выбора — скрываются.
    const tasks = activeOnly
      ? allTasks.filter((t) => t.student_editable && att === 'present' && !grades.get(t.id))
      : allTasks;

    if (activeOnly && !tasks.length) return '';

    const attLabel = att === 'present'
      ? '<span class="att-label ok">вы были</span>'
      : '<span class="att-label bad">пропуск</span>';

    const rows = tasks.length ? tasks.map((t) => {
      const g = grades.get(t.id);
      const val = g ? String(g.value) : '';
      // Пока оценки нет: если активность «Активно» и студент присутствовал — можно ввести один раз.
      const canEdit = att === 'present' && t.student_editable && !g;

      let control = '';

      if (canEdit) {
        hasEditable = true;
        control = `<button type="button" class="grade-chip st-chip" data-st-grade-chip data-task="${t.id}" title="Нажмите, чтобы выбрать оценку">—</button>`;
      } else if (g) {
        control = `<span class="grade-value ${gradeClass(val)}">${esc(val)}</span>`;
      } else if (att !== 'present') {
        control = '<span class="att-label bad">пропуск</span>';
      } else {
        control = '<span class="muted">—</span>';
      }

      return `<div class="s-task-row">
        <span class="s-task-title">${esc(t.title)} <span class="task-code">${esc(t.code || '')}</span></span>
        <span class="s-task-control">${control}</span>
      </div>`;
    }).join('') : '<div class="muted small">Активностей нет</div>';

    return `<div class="lesson-card">
      <div class="lesson-card-head">
        <strong class="lesson-card-date">${formatDateRu(l.date)}</strong>
        ${l.topic ? `<span class="lesson-card-topic">${esc(l.topic)}</span>` : ''}
        ${attLabel}
      </div>
      ${rows}
    </div>`;
  }).filter(Boolean).join('');

  if (!blocks) {
    return `<div class="student-page">
      <div class="student-name-line">${esc(student.full_name)} · № ${esc(student.gradebook_no)}</div>
      <div class="empty">Сейчас нет активностей, где можно выбрать оценку.<br>Все оценки — во вкладке «Все оценки».</div>
    </div>`;
  }

  return `<div class="student-page">
    <div class="student-name-line">${esc(student.full_name)} · № ${esc(student.gradebook_no)}</div>
    ${hasEditable ? '<div class="s-hint">Нажмите на «—», чтобы выбрать оценку (один раз).</div>' : ''}
    ${blocks}
  </div>`;
}

function renderNoAccess(message) {
  topbar.innerHTML = `
    <div class="topbar-left"><span class="brand">Оценки студентов</span></div>
    <div class="topbar-right"><a class="btn btn-ghost btn-small" href="index.html">Войти по коду</a></div>`;
  app.innerHTML = `<div class="student-page">
    <div class="empty">${esc(message)}<br><br>
      <a class="btn btn-primary" href="index.html">Ввести код</a>
    </div>
  </div>`;
}

// ------------------------------------------------------------
// Действия студента
// ------------------------------------------------------------

async function onClick(e) {
  const tab = e.target.closest('[data-tab]');
  if (tab) {
    state.tab = tab.dataset.tab;
    render();
    return;
  }

  const gradeChip = e.target.closest('[data-st-grade-chip]');
  if (gradeChip) await onStudentGradeTap(gradeChip);
}

async function onStudentGradeTap(chip) {
  const taskId = chip.dataset.task;
  const picked = await openGradePicker({ current: '' });
  if (picked === undefined) return;
  try {
    await submitGrade(taskId, picked);
    toast('Оценка сохранена', 'ok');
  } catch (err) {
    showError(err);
    try { await loadData(); } catch { /* ignore */ }
    render();
    return;
  }
  render();
}

// Оценка студентом вносится только один раз (INSERT). Изменение — только преподавателем.
async function submitGrade(taskId, value) {
  const sid = state.studentId;
  if (state.grades.has(taskId)) {
    throw new Error('Оценка уже внесена — изменить её может только преподаватель');
  }

  const { error } = await supabase.from('grades')
    .insert({ task_id: taskId, student_id: sid, value: String(value) });
  if (error) {
    if (error.code === '23505') {
      throw new Error('Оценка уже внесена — изменить её может только преподаватель');
    }
    throw error;
  }

  await loadData();
}
