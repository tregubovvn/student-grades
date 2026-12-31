import { supabase } from './supabase.js?v=2026123015';
import { requireTeacher, logout } from './auth.js?v=2026123015';
import {
  esc, toast, showError, openModal, confirmAction,
  formatDateRu, todayISO, copyText, gradeClass,
  openGradePicker, calcStudentStats, renderStudentStats,
} from './ui.js?v=2026123015';

const MOBILE_BP = '(max-width: 899px)';
const LS_DISC = 'sg_teacher_discipline';

let app;
let topbar;
let sessionUser;
let userName;

const state = {
  disciplines: [],
  disciplineId: null,
  data: null,
  mobileTab: 'today', // 'today' | 'date' | 'students' | 'activity'
  mobileDate: todayISO(),
  mobileSearch: '',
  activityCode: '',
};

const isMobile = () => window.matchMedia(MOBILE_BP).matches;
const k = (...parts) => parts.join(':');

export async function initTeacherApp(appEl) {
  app = appEl;
  const session = await requireTeacher();
  if (!session) return;

  sessionUser = session.user;
  userName = (sessionUser.user_metadata && sessionUser.user_metadata.full_name) || sessionUser.email;
  topbar = document.getElementById('topbar');

  topbar.addEventListener('click', (e) => {
    if (e.target.closest('[data-action="logout"]')) logout();
  });
  app.addEventListener('click', onAppClick);
  app.addEventListener('change', onAppChange);
  app.addEventListener('input', onAppInput);
  app.addEventListener('keydown', onAppKeydown);
  window.addEventListener('hashchange', onRoute);

  // Перерисовываем только при смене раскладки desktop ↔ mobile.
  // Изменение высоты окна из-за экранной клавиатуры (или адресной строки)
  // не должно пересоздавать DOM — иначе поле ввода теряет фокус и клавиатура закрывается.
  let lastMobile = isMobile();
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const nowMobile = isMobile();
      if (nowMobile === lastMobile) return;
      lastMobile = nowMobile;
      render();
    }, 150);
  });

  await loadDisciplines();
  await onRoute();
}

// ------------------------------------------------------------
// Загрузка данных
// ------------------------------------------------------------

async function loadDisciplines() {
  const { data, error } = await supabase
    .from('disciplines')
    .select('*')
    .order('archived', { ascending: true })
    .order('created_at', { ascending: false });
  if (error) { showError(error); return; }
  state.disciplines = data || [];
}

function buildModel(raw) {
  const tasksByLesson = new Map();
  for (const t of raw.tasks) {
    if (!tasksByLesson.has(t.lesson_id)) tasksByLesson.set(t.lesson_id, []);
    tasksByLesson.get(t.lesson_id).push(t);
  }
  for (const arr of tasksByLesson.values()) {
    arr.sort((a, b) => (a.position - b.position) || String(a.created_at).localeCompare(String(b.created_at)));
  }
  const attendance = new Map(raw.attendance.map((a) => [k(a.lesson_id, a.student_id), a.status]));
  const grades = new Map(raw.grades.map((g) => [k(g.task_id, g.student_id), g]));
  return {
    discipline: raw.discipline,
    students: raw.students,
    lessons: raw.lessons,
    tasks: raw.tasks,
    tasksByLesson,
    attendance,
    grades,
  };
}

async function fetchDiscipline(id) {
  const { data: discipline, error: e0 } = await supabase
    .from('disciplines').select('*').eq('id', id).maybeSingle();
  if (e0) throw e0;
  if (!discipline) throw new Error('Дисциплина не найдена');

  const [studentsRes, lessonsRes] = await Promise.all([
    supabase.from('students').select('*').eq('discipline_id', id).order('position').order('created_at'),
    supabase.from('lessons').select('*').eq('discipline_id', id).order('date').order('created_at'),
  ]);
  if (studentsRes.error) throw studentsRes.error;
  if (lessonsRes.error) throw lessonsRes.error;

  const lessons = lessonsRes.data || [];
  let tasks = [];
  let attendance = [];
  let grades = [];

  if (lessons.length) {
    const lessonIds = lessons.map((l) => l.id);
    const tRes = await supabase
      .from('tasks').select('*').in('lesson_id', lessonIds)
      .order('position').order('created_at');
    if (tRes.error) throw tRes.error;
    tasks = tRes.data || [];

    const aRes = await supabase.from('attendance').select('*').in('lesson_id', lessonIds);
    if (aRes.error) throw aRes.error;
    attendance = aRes.data || [];

    const taskIds = tasks.map((t) => t.id);
    if (taskIds.length) {
      const gRes = await supabase.from('grades').select('*').in('task_id', taskIds);
      if (gRes.error) throw gRes.error;
      grades = gRes.data || [];
    }
  }

  return buildModel({
    discipline,
    students: studentsRes.data || [],
    lessons,
    tasks,
    attendance,
    grades,
  });
}

async function reloadDiscipline() {
  if (!state.disciplineId) return;
  state.data = await fetchDiscipline(state.disciplineId);
}

// ------------------------------------------------------------
// Маршрутизация и рендер
// ------------------------------------------------------------

async function onRoute() {
  const match = location.hash.match(/^#\/teacher\/d\/([0-9a-f-]{36})$/i);
  const id = match ? match[1] : null;

  if (!id) {
    if (isMobile() && state.disciplines.length) {
      const saved = localStorage.getItem(LS_DISC);
      const target = state.disciplines.find((d) => d.id === saved && !d.archived);
      if (target) {
        location.hash = `#/teacher/d/${target.id}`;
        return;
      }
    }
    state.disciplineId = null;
    state.data = null;
    render();
    return;
  }

  if (state.disciplineId !== id || !state.data) {
    state.disciplineId = id;
    localStorage.setItem(LS_DISC, id);
    try {
      state.data = await fetchDiscipline(id);
    } catch (err) {
      showError(err);
      state.disciplineId = null;
      state.data = null;
      if (location.hash !== '#/teacher') location.hash = '#/teacher';
      return;
    }
  }
  render();
}

function render() {
  renderTopbar();
  if (!state.disciplineId || !state.data) {
    if (isMobile()) renderMobileHome(); else renderDesktopHome();
    return;
  }
  if (isMobile()) renderMobileToday(); else renderDesktopDiscipline();
}

function renderTopbar() {
  topbar.innerHTML = `
    <div class="topbar-left">
      <a class="brand" href="#/teacher">Оценки студентов</a>
    </div>
    <div class="topbar-right">
      <span class="topbar-user">${esc(userName)}</span>
      <button class="btn btn-ghost btn-small" data-action="logout">Выйти</button>
    </div>`;
}

function renderDesktopHome() {
  const cards = state.disciplines.length
    ? state.disciplines.map((d) => `
      <a class="disc-card ${d.archived ? 'archived' : ''}" href="#/teacher/d/${d.id}">
        <div class="disc-title">${esc(d.title)}${d.archived ? ' <span class="badge">архив</span>' : ''}</div>
        <div class="muted">${esc(d.teacher_display_name)}</div>
      </a>`).join('')
    : '<div class="empty">Дисциплин пока нет. Создайте первую.</div>';

  app.innerHTML = `
    <div class="page-head">
      <h1>Мои дисциплины</h1>
      <button class="btn btn-primary" data-action="new-discipline">+ Создать дисциплину</button>
    </div>
    <div class="disc-grid">${cards}</div>`;
}

function renderMobileHome() {
  const active = state.disciplines.filter((d) => !d.archived);
  app.innerHTML = `
    <div class="mobile-page">
      <h1 class="mobile-title">Сегодня</h1>
      ${active.length ? `
        <label class="field-label" for="m-disc-select">Дисциплина</label>
        <select id="m-disc-select" class="input" data-mobile-disc-select>
          <option value="">— выберите дисциплину —</option>
          ${active.map((d) => `<option value="${d.id}">${esc(d.title)}</option>`).join('')}
        </select>` : '<div class="empty">Дисциплин пока нет.<br>Создайте дисциплину на компьютере.</div>'}
    </div>`;
}

function renderDesktopDiscipline() {
  const { discipline } = state.data;
  app.innerHTML = `
    <div class="page-head disc-head">
      <div class="disc-head-left">
        <a class="btn btn-ghost btn-small" href="#/teacher">← Дисциплины</a>
        <h1>${esc(discipline.title)}${discipline.archived ? ' <span class="badge">архив</span>' : ''}</h1>
        <div class="muted">${esc(discipline.teacher_display_name)}</div>
      </div>
      <div class="toolbar">
        <button class="btn btn-primary" data-action="new-lesson">+ Занятие</button>
        <button class="btn" data-action="open-import">Импорт</button>
        <button class="btn" data-action="open-students">Студенты</button>
        <button class="btn" data-action="open-settings">Настройки</button>
      </div>
    </div>
    <div class="hint-line">
      «Посещ.»: по умолчанию пропуск П; клик — переключение присутствует ✓ ↔ пропуск П.
      Оценка: введите цифру 0–5 в ячейку (Enter — следующая). Клик по ФИО — карточка студента.
    </div>
    ${renderLegend()}
    ${renderTable()}`;
}

function renderLegend() {
  return `<div class="legend">
    <span class="legend-item"><span class="legend-chip g-5">5</span>отлично</span>
    <span class="legend-item"><span class="legend-chip g-4">4</span>хорошо</span>
    <span class="legend-item"><span class="legend-chip g-3">3</span>удовлетворительно</span>
    <span class="legend-item"><span class="legend-chip g-2">2</span>слабо</span>
    <span class="legend-item"><span class="legend-chip g-1">1</span>плохо</span>
    <span class="legend-item"><span class="legend-chip g-0">0</span>не выполнено</span>
    <span class="legend-item"><span class="task-flag">•</span>активно — студенты могут вносить</span>
    <span class="legend-item"><span class="att-chip att-present">✓</span>присутствовал</span>
    <span class="legend-item"><span class="att-chip att-absent">П</span>пропуск</span>
  </div>`;
}

function renderTable() {
  const { students, lessons, tasksByLesson, attendance, grades } = state.data;

  if (!lessons.length) {
    return '<div class="empty">Занятий пока нет. Нажмите «+ Занятие», чтобы добавить дату и активности.</div>';
  }
  if (!students.length) {
    return '<div class="empty">В дисциплине пока нет студентов. <button class="btn btn-small" data-action="open-students">Добавить студентов</button></div>';
  }

  const headTop = lessons.map((l) => {
    const tasks = tasksByLesson.get(l.id) || [];
    return `<th colspan="${1 + tasks.length}" class="lesson-th">
      <div class="lesson-th-inner">
        <span class="lesson-date">${formatDateRu(l.date)}</span>
        ${l.topic ? `<span class="lesson-topic" title="${esc(l.topic)}">${esc(l.topic)}</span>` : ''}
        <button class="icon-btn" data-edit-lesson="${l.id}" title="Редактировать занятие">✎</button>
      </div>
    </th>`;
  }).join('');

  const headSub = lessons.map((l) => {
    const tasks = tasksByLesson.get(l.id) || [];
    const attTh = '<th class="att-th">Посещ.</th>';
    const taskThs = tasks.map((t) =>
      `<th class="task-th" title="${esc(t.title)} · код ${esc(t.code || '')}${t.student_editable ? ' — активно: студенты могут вносить' : ' — не активно: вносит только преподаватель'}">
        <div class="task-th-title">${esc(t.title)}${t.student_editable ? ' <span class="task-flag" title="Студенты могут вносить">•</span>' : ''}</div>
        <div class="task-code">${esc(t.code || '—')}</div>
      </th>`
    ).join('');
    return attTh + taskThs;
  }).join('');

  const rows = students.map((s) => {
    const cells = lessons.map((l) => {
      const tasks = tasksByLesson.get(l.id) || [];
      // Посещаемость: два состояния; по умолчанию (нет записи) — пропуск.
      const att = attendance.get(k(l.id, s.id)) === 'present' ? 'present' : 'absent';
      const attCls = att === 'present' ? 'att-present' : 'att-absent';
      const attText = att === 'present' ? '✓' : 'П';
      let html = `<td class="att-cell ${attCls}" data-att-lesson="${l.id}" data-att-student="${s.id}" title="Клик: присутствует ✓ ↔ пропуск П (по умолчанию — пропуск)">${attText}</td>`;
      for (const t of tasks) {
        const g = grades.get(k(t.id, s.id));
        const val = g ? String(g.value) : '';
        const colorCls = gradeClass(val);
        html += `<td class="grade-cell ${colorCls}">
          <input class="grade-input" data-task="${t.id}" data-student="${s.id}"
                 inputmode="numeric" maxlength="1" value="${esc(val)}"
                 aria-label="${esc(s.full_name)} — ${esc(t.title)}">
        </td>`;
      }
      return html;
    }).join('');

    return `<tr>
      <th class="student-th sticky-col">
        <button class="link-btn" data-student-card="${s.id}">${esc(s.full_name)}</button>
        <span class="muted small">№ ${esc(s.gradebook_no)}</span>
      </th>${cells}
    </tr>`;
  }).join('');

  return `<div class="table-wrap">
    <table class="grade-table">
      <thead>
        <tr><th rowspan="2" class="sticky-col corner">Студент</th>${headTop}</tr>
        <tr>${headSub}</tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  </div>`;
}

function renderMobileToday() {
  const { discipline } = state.data;

  const options = state.disciplines
    .filter((d) => !d.archived || d.id === discipline.id)
    .map((d) => `<option value="${d.id}" ${d.id === discipline.id ? 'selected' : ''}>${esc(d.title)}${d.archived ? ' (архив)' : ''}</option>`)
    .join('');

  const tabsHtml = `
    <div class="tabs mobile-tabs">
      <button class="tab ${state.mobileTab === 'today' ? 'active' : ''}" data-m-tab="today">Сегодня</button>
      <button class="tab ${state.mobileTab === 'date' ? 'active' : ''}" data-m-tab="date">Дата</button>
      <button class="tab ${state.mobileTab === 'students' ? 'active' : ''}" data-m-tab="students">Студенты</button>
      <button class="tab ${state.mobileTab === 'activity' ? 'active' : ''}" data-m-tab="activity">Активность</button>
    </div>`;

  let bodyHtml;

  if (state.mobileTab === 'students') {
    bodyHtml = `
      <div class="m-card m-search-card">
        <input id="m-student-search" class="input" type="search" data-m-student-search
               placeholder="Поиск: ФИО или код входа"
               value="${esc(state.mobileSearch)}" autocomplete="off">
      </div>
      <div data-m-student-list>${renderMobileStudentList()}</div>`;
  } else if (state.mobileTab === 'date') {
    const selected = state.mobileDate || todayISO();
    bodyHtml = `
      <div class="m-card m-date-card">
        <label class="field-label" for="m-date">Дата занятия</label>
        <input id="m-date" class="input" type="date" data-m-date value="${esc(selected)}">
      </div>
      ${renderMobileDay(selected, false)}`;
  } else if (state.mobileTab === 'activity') {
    bodyHtml = renderMobileActivityTab();
  } else {
    bodyHtml = renderMobileDay(todayISO(), true);
  }

  app.innerHTML = `
    <div class="mobile-page">
      <select id="m-disc-select" class="input m-disc-select" data-mobile-disc-select aria-label="Дисциплина">${options}</select>
      ${bodyHtml}
      ${tabsHtml}
    </div>`;
}

function hasUnverifiedStudentGrades(studentId, lessonId) {
  const tasks = state.data.tasksByLesson.get(lessonId) || [];
  return tasks.some((t) => {
    const g = state.data.grades.get(k(t.id, studentId));
    return g && g.source === 'student' && !g.verified_at;
  });
}

function renderMobileDay(date, isToday = false) {
  const { students, lessons, tasksByLesson, attendance, grades } = state.data;
  const dateLabel = isToday ? `Сегодня, ${formatDateRu(date)}` : formatDateRu(date);
  const dayLessons = lessons.filter((l) => l.date === date);

  const headCard = `
    <div class="m-card m-day-head">
      <div class="m-day-top">
        <span class="m-card-title">${dateLabel}</span>
        <button class="btn btn-small" data-action="new-lesson-date" data-date="${date}">+ Занятие</button>
      </div>
      <div class="m-hint">Нажмите на оценку — выберите из списка. По умолчанию пропуск (П).</div>
      <div class="m-hint m-hint-warn">Оранжевое имя — есть непроверенные оценки студента; нажмите на имя, чтобы подтвердить их.</div>
    </div>`;

  if (!dayLessons.length) {
    return `${headCard}
      <div class="m-card"><div class="muted">Занятий на эту дату ещё нет.</div></div>`;
  }

  const blocks = dayLessons.map((lesson) => {
    const tasks = tasksByLesson.get(lesson.id) || [];
    const taskCols = tasks.length;

    const gridHead = taskCols ? `
      <div class="m-grid-head" style="--task-cols:${taskCols}">
        <span class="mg-name">Студент</span>
        ${tasks.map((t) => `<span class="mg-task" title="${esc(t.title)}${t.student_editable ? ' · активно' : ' · не активно'} · код ${esc(t.code || '')}">${esc(t.title)}${t.student_editable ? ' •' : ''}<span class="mg-code">${esc(t.code || '')}</span></span>`).join('')}
        <span class="mg-att">Пос.</span>
      </div>` : '';

    const studentRows = students.length ? students.map((s) => {
      // Два состояния: присутствует / пропуск (по умолчанию — пропуск).
      const att = attendance.get(k(lesson.id, s.id)) === 'present' ? 'present' : 'absent';
      const unverified = hasUnverifiedStudentGrades(s.id, lesson.id);

      const gradeChips = tasks.map((t) => {
        const g = grades.get(k(t.id, s.id));
        const val = g ? String(g.value) : '';
        return `<button type="button" class="grade-chip ${gradeClass(val)}" data-grade-chip data-task="${t.id}" data-student="${s.id}"
          title="${esc(t.title)} — нажмите, чтобы выбрать оценку">${val || '—'}</button>`;
      }).join('');

      return `<div class="m-card m-grid-row" style="--task-cols:${taskCols}">
        <button class="link-btn mgr-name ${unverified ? 'unverified' : ''}" data-m-student-open="${s.id}" data-m-lesson="${lesson.id}"
          title="${esc(s.full_name)} · № ${esc(s.gradebook_no)}${unverified ? ' — есть непроверенные оценки' : ''}">${esc(s.full_name)}</button>
        ${gradeChips}
        <div class="seg att-seg att-mini">
          <button class="seg-btn ${att === 'present' ? 'active present' : ''}" data-att-set="present" data-lesson="${lesson.id}" data-student="${s.id}" title="Присутствует">✓</button>
          <button class="seg-btn ${att === 'absent' ? 'active absent' : ''}" data-att-set="absent" data-lesson="${lesson.id}" data-student="${s.id}" title="Пропуск (по умолчанию)">П</button>
        </div>
      </div>`;
    }).join('') : '<div class="empty">В дисциплине пока нет студентов (добавьте их на компьютере).</div>';

    return `<div class="m-lesson-block">
      <div class="m-card m-lesson-head">
        <div class="m-day-top">
          <span class="m-card-title">${esc(lesson.topic || 'Занятие')}</span>
          <button class="btn btn-small" data-edit-lesson="${lesson.id}" title="Изменить занятие">✎</button>
        </div>
        ${tasks.length ? '' : '<div class="m-hint">Активностей пока нет — добавьте в ✎</div>'}
      </div>
      ${gridHead}
      ${studentRows}
    </div>`;
  }).join('');

  return `${headCard}${blocks}`;
}

function renderMobileActivityTab() {
  const { students, lessons, tasks, grades, discipline } = state.data;
  const code = String(state.activityCode || '').trim();

  let resultHtml = '';
  if (code) {
    const task = tasks.find((t) => t.code === code);
    if (!task) {
      resultHtml = `<div class="m-card"><div class="muted">Активность с кодом <b>${esc(code)}</b> не найдена.</div></div>`;
    } else {
      const lesson = lessons.find((l) => l.id === task.lesson_id);
      const rows = students.length ? students.map((s) => {
        const g = grades.get(k(task.id, s.id));
        const val = g ? String(g.value) : '';
        return `<div class="m-card m-activity-row">
          <button class="link-btn mgr-name" data-student-card="${s.id}" title="${esc(s.full_name)} · № ${esc(s.gradebook_no)}">${esc(s.full_name)}</button>
          <button type="button" class="grade-chip ${gradeClass(val)}" data-grade-chip data-task="${task.id}" data-student="${s.id}" title="Нажмите, чтобы выбрать оценку">${val || '—'}</button>
        </div>`;
      }).join('') : '<div class="empty">В дисциплине пока нет студентов.</div>';

      resultHtml = `
        <div class="m-card m-day-head">
          <div class="m-day-top">
            <span class="m-card-title">${esc(task.title)}</span>
            <span class="code-chip">${esc(task.code)}</span>
          </div>
          <div class="m-hint">${esc(discipline.title)}${lesson ? ` · ${formatDateRu(lesson.date)}${lesson.topic ? ` · ${esc(lesson.topic)}` : ''}` : ''}</div>
          <div class="m-hint">Нажмите на оценку — выберите из списка.</div>
        </div>
        <div class="m-grid-head m-activity-head">
          <span class="mg-name">Студент</span>
          <span class="mg-task">Оценка</span>
        </div>
        ${rows}`;
    }
  }

  return `
    <div class="m-card m-activity-search">
      <div class="m-card-title">Активность по коду</div>
      <div class="m-activity-form">
        <input class="input" type="text" data-m-activity-code
               autocomplete="off" autocapitalize="off" spellcheck="false"
               placeholder="Введите код активности" value="${esc(code)}" aria-label="Код активности">
        <button class="btn btn-primary" data-action="open-activity-by-code">Открыть</button>
      </div>
    </div>
    ${resultHtml}`;
}

function renderMobileStudentList() {
  const students = state.data.students;
  if (!students.length) {
    return '<div class="empty">В дисциплине пока нет студентов (добавьте их на компьютере).</div>';
  }
  const q = state.mobileSearch.trim().toLowerCase();
  const filtered = q
    ? students.filter((s) =>
      String(s.full_name).toLowerCase().includes(q) ||
      String(s.access_code).toLowerCase().includes(q))
    : students;

  if (!filtered.length) {
    return `<div class="empty">Никого не нашли по запросу «${esc(state.mobileSearch.trim())}».</div>`;
  }

  return filtered.map((s) => `
    <button type="button" class="m-card m-student-row" data-student-card="${s.id}">
      <span class="m-student-row-main">
        <span class="m-student-name">${esc(s.full_name)}</span>
        <span class="muted small">Код входа: <span class="code">${esc(s.access_code)}</span></span>
      </span>
      <span class="m-student-row-arrow">→</span>
    </button>`).join('');
}

// ------------------------------------------------------------
// События
// ------------------------------------------------------------

async function onAppClick(e) {
  const mTab = e.target.closest('[data-m-tab]');
  if (mTab) {
    state.mobileTab = mTab.dataset.mTab;
    // Обновим данные при переходе на вкладку — чтобы видеть свежие оценки студентов
    if (state.disciplineId) {
      try { await reloadDiscipline(); } catch { /* покажем старые данные */ }
    }
    render();
    return;
  }

  const actionEl = e.target.closest('[data-action]');
  if (actionEl) {
    const action = actionEl.dataset.action;
    if (action === 'new-discipline') { openDisciplineModal(); return; }
    if (action === 'new-lesson') { openLessonModal(null); return; }
    if (action === 'new-lesson-today') { openLessonModal(null, { date: todayISO() }); return; }
    if (action === 'new-lesson-date') { openLessonModal(null, { date: actionEl.dataset.date || todayISO() }); return; }
    if (action === 'open-import') { openImportModal(); return; }
    if (action === 'open-students') { openStudentsModal(); return; }
    if (action === 'open-settings') { openSettingsModal(); return; }
    if (action === 'open-activity-by-code') { openActivityByCode(); return; }
  }

  const editLessonBtn = e.target.closest('[data-edit-lesson]');
  if (editLessonBtn) { openLessonModal(editLessonBtn.dataset.editLesson); return; }

  const mStudentBtn = e.target.closest('[data-m-student-open]');
  if (mStudentBtn) {
    await confirmStudentGrades(mStudentBtn.dataset.mStudentOpen, mStudentBtn.dataset.mLesson);
    return;
  }

  const cardBtn = e.target.closest('[data-student-card]');
  if (cardBtn) { openStudentCard(cardBtn.dataset.studentCard); return; }

  const attCell = e.target.closest('.att-cell');
  if (attCell) {
    await cycleAttendance(attCell.dataset.attLesson, attCell.dataset.attStudent);
    return;
  }

  const attSetBtn = e.target.closest('[data-att-set]');
  if (attSetBtn) {
    try {
      await setAttendance(attSetBtn.dataset.lesson, attSetBtn.dataset.student, attSetBtn.dataset.attSet);
    } catch (err) { showError(err); return; }
    render();
    return;
  }

  const gradeChip = e.target.closest('[data-grade-chip]');
  if (gradeChip) {
    await onGradeChipTap(gradeChip);
  }
}

async function onGradeChipTap(chip) {
  const taskId = chip.dataset.task;
  const studentId = chip.dataset.student;
  const g = state.data.grades.get(k(taskId, studentId));
  const current = g ? String(g.value) : '';
  const picked = await openGradePicker({ current });
  if (picked === undefined) return;

  try {
    await teacherSetGrade(taskId, studentId, picked);
  } catch (err) { showError(err); return; }
  render();
}

// Нажатие на ФИО студента на вкладках «Сегодня»/«Дата»:
// подтверждаем, что все оценки студента за это занятие правильные
// (помечаем проверенными внесённые студентом). Карточку студента не открываем.
async function confirmStudentGrades(studentId, lessonId) {
  const tasks = state.data.tasksByLesson.get(lessonId) || [];
  const unverified = tasks.filter((t) => {
    const g = state.data.grades.get(k(t.id, studentId));
    return g && g.source === 'student' && !g.verified_at;
  });

  if (!unverified.length) {
    toast('Непроверенных оценок нет');
    return;
  }

  const nowIso = new Date().toISOString();
  const taskIds = unverified.map((t) => t.id);
  try {
    const { error } = await supabase.from('grades')
      .update({ verified_at: nowIso })
      .eq('student_id', studentId)
      .in('task_id', taskIds)
      .eq('source', 'student')
      .is('verified_at', null);
    if (error) throw error;
  } catch (err) { showError(err); return; }

  for (const t of unverified) {
    const key = k(t.id, studentId);
    const g = state.data.grades.get(key);
    if (g) state.data.grades.set(key, { ...g, verified_at: nowIso, source: 'teacher' });
  }
  toast('Оценки студента подтверждены', 'ok');
  render();
}

async function openActivityByCode() {
  const input = app.querySelector('[data-m-activity-code]');
  const raw = String(input ? input.value : '').trim();
  if (!/^\d{3}$/.test(raw)) {
    toast('Введите 3-значный код активности (только цифры)', 'error');
    return;
  }
  const code = raw;

  state.activityCode = code;

  // Активность есть в открытой дисциплине?
  if (state.data.tasks.some((t) => t.code === code)) {
    render();
    return;
  }

  // Ищем среди своих дисциплин (RLS видит только дисциплины преподавателя)
  try {
    const { data: task, error } = await supabase
      .from('tasks').select('id, lesson_id').eq('code', code).maybeSingle();
    if (error) throw error;

    if (task) {
      const { data: lesson, error: e2 } = await supabase
        .from('lessons').select('id, discipline_id').eq('id', task.lesson_id).maybeSingle();
      if (e2) throw e2;

      if (lesson && lesson.discipline_id !== state.disciplineId) {
        state.mobileTab = 'activity';
        location.hash = `#/teacher/d/${lesson.discipline_id}`;
        return; // onRoute загрузит дисциплину и отрисует вкладку «Активность»
      }
    }
  } catch (err) {
    showError(err);
    return;
  }

  render(); // код не найден — покажем сообщение
}

async function onAppChange(e) {
  const sel = e.target.closest('[data-mobile-disc-select]');
  if (sel) {
    if (sel.value) {
      state.activityCode = '';
      location.hash = `#/teacher/d/${sel.value}`;
    }
    return;
  }
  const dateInput = e.target.closest('[data-m-date]');
  if (dateInput) {
    if (dateInput.value) state.mobileDate = dateInput.value;
    render();
    return;
  }
  const input = e.target.closest('.grade-input');
  if (input) await handleGradeInputChange(input);
}

function onAppInput(e) {
  const input = e.target.closest('[data-m-student-search]');
  if (!input) return;
  state.mobileSearch = input.value;
  const list = app.querySelector('[data-m-student-list]');
  if (list) list.innerHTML = renderMobileStudentList();
}

function onAppKeydown(e) {
  if (e.key === 'Enter' && e.target.matches('[data-m-activity-code]')) {
    e.preventDefault();
    openActivityByCode();
    return;
  }

  const input = e.target.closest('.grade-input');
  if (!input) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    const inputs = Array.from(app.querySelectorAll('.grade-input'));
    const idx = inputs.indexOf(input);
    const next = inputs[idx + 1];
    input.blur();
    if (next) next.focus();
  }
}

async function handleGradeInputChange(input) {
  const taskId = input.dataset.task;
  const studentId = input.dataset.student;
  const key = k(taskId, studentId);
  const prev = state.data.grades.get(key);
  const prevVal = prev ? String(prev.value) : '';
  const val = input.value.trim();

  if (val !== '' && !/^[0-5]$/.test(val)) {
    toast('Оценка — цифра от 0 до 5', 'error');
    input.value = prevVal;
    return;
  }
  if (val === prevVal) return;

  try {
    await teacherSetGrade(taskId, studentId, val);
  } catch (err) {
    showError(err);
    input.value = prevVal;
    return;
  }

  const td = input.closest('.grade-cell');
  if (td) {
    td.classList.remove('g-0', 'g-1', 'g-2', 'g-3', 'g-4', 'g-5');
    if (val !== '') td.classList.add(gradeClass(val));
  }
  input.value = val;
}

// ------------------------------------------------------------
// Мутации (преподаватель)
// ------------------------------------------------------------

async function teacherSetGrade(taskId, studentId, value) {
  const key = k(taskId, studentId);
  const existing = state.data.grades.get(key);

  if (value === '' || value == null) {
    if (!existing) return;
    const { error } = await supabase.from('grades').delete().eq('task_id', taskId).eq('student_id', studentId);
    if (error) throw error;
    state.data.grades.delete(key);
    return;
  }

  const { error } = await supabase.from('grades').upsert({
    task_id: taskId,
    student_id: studentId,
    value: String(value),
  }, { onConflict: 'task_id,student_id' });
  if (error) throw error;

  // Оценка преподавателя: с этого момента студент изменить ячейку не может.
  state.data.grades.set(key, {
    task_id: taskId,
    student_id: studentId,
    value: String(value),
    source: 'teacher',
  });
}

// Посещаемость: только два состояния. «Пропуск» — по умолчанию (записи нет),
// «присутствует» — запись status = 'present'.
async function setAttendance(lessonId, studentId, status) {
  const key = k(lessonId, studentId);
  if (status !== 'present') {
    const { error } = await supabase.from('attendance').delete()
      .eq('lesson_id', lessonId).eq('student_id', studentId);
    if (error) throw error;
    state.data.attendance.delete(key);
    return;
  }
  const { error } = await supabase.from('attendance').upsert({
    lesson_id: lessonId,
    student_id: studentId,
    status: 'present',
    marked_at: new Date().toISOString(),
  }, { onConflict: 'lesson_id,student_id' });
  if (error) throw error;
  state.data.attendance.set(key, 'present');
}

async function cycleAttendance(lessonId, studentId) {
  const key = k(lessonId, studentId);
  const isPresent = state.data.attendance.get(key) === 'present';
  const next = isPresent ? 'absent' : 'present';

  try {
    await setAttendance(lessonId, studentId, next);
  } catch (err) { showError(err); return; }

  const td = app.querySelector(`.att-cell[data-att-lesson="${lessonId}"][data-att-student="${studentId}"]`);
  if (td) {
    td.className = `att-cell ${next === 'present' ? 'att-present' : 'att-absent'}`;
    td.textContent = next === 'present' ? '✓' : 'П';
  }
}

// ------------------------------------------------------------
// Модальные окна: дисциплина, настройки, занятие
// ------------------------------------------------------------

function openDisciplineModal() {
  const wrap = document.createElement('div');
  const defaultName = (sessionUser.user_metadata && sessionUser.user_metadata.full_name) || '';
  wrap.innerHTML = `
    <form class="form">
      <label class="field"><span>Название дисциплины *</span>
        <input class="input" name="title" required maxlength="200"></label>
      <label class="field"><span>ФИО преподавателя *</span>
        <input class="input" name="teacher_display_name" required maxlength="200" value="${esc(defaultName)}"></label>
      <label class="field"><span>Ссылка на папку с заданиями</span>
        <input class="input" name="materials_url" type="url" placeholder="https://..."></label>
      <label class="field"><span>Примечание</span>
        <textarea class="input" name="description" rows="3"></textarea></label>
      <div class="modal-actions">
        <button type="button" class="btn" data-cancel>Отмена</button>
        <button type="submit" class="btn btn-primary">Создать</button>
      </div>
    </form>`;

  const modal = openModal({ title: 'Новая дисциплина', content: wrap });
  wrap.querySelector('[data-cancel]').onclick = () => modal.close();

  wrap.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const title = String(fd.get('title') || '').trim();
    const teacherName = String(fd.get('teacher_display_name') || '').trim();
    const materialsUrl = String(fd.get('materials_url') || '').trim();
    const description = String(fd.get('description') || '').trim();

    if (!title || !teacherName) { toast('Заполните название и ФИО преподавателя', 'error'); return; }
    if (materialsUrl && !/^https?:\/\//i.test(materialsUrl)) {
      toast('Ссылка должна начинаться с http:// или https://', 'error');
      return;
    }

    const { data, error } = await supabase.from('disciplines').insert({
      teacher_id: sessionUser.id,
      title,
      teacher_display_name: teacherName,
      materials_url: materialsUrl || null,
      description: description || null,
    }).select('id').single();
    if (error) { showError(error); return; }

    modal.close();
    await loadDisciplines();
    location.hash = `#/teacher/d/${data.id}`;
  };
}

function openSettingsModal() {
  const d = state.data.discipline;
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <form class="form">
      <label class="field"><span>Название дисциплины *</span>
        <input class="input" name="title" required maxlength="200" value="${esc(d.title)}"></label>
      <label class="field"><span>ФИО преподавателя *</span>
        <input class="input" name="teacher_display_name" required maxlength="200" value="${esc(d.teacher_display_name)}"></label>
      <label class="field"><span>Ссылка на папку с заданиями</span>
        <input class="input" name="materials_url" type="url" value="${esc(d.materials_url || '')}" placeholder="https://..."></label>
      <label class="field"><span>Примечание</span>
        <textarea class="input" name="description" rows="4">${esc(d.description || '')}</textarea></label>
      <div class="modal-actions modal-actions-split">
        <button type="button" class="btn ${d.archived ? 'btn-primary' : 'btn-danger-soft'}" data-archive>
          ${d.archived ? 'Вернуть из архива' : 'В архив'}
        </button>
        <span class="spacer"></span>
        <button type="button" class="btn" data-cancel>Отмена</button>
        <button type="submit" class="btn btn-primary">Сохранить</button>
      </div>
    </form>
    <p class="muted small">Архивная дисциплина скрыта от студентов, вход по кодам не работает.</p>`;

  const modal = openModal({ title: 'Настройки дисциплины', content: wrap });
  wrap.querySelector('[data-cancel]').onclick = () => modal.close();

  wrap.querySelector('[data-archive]').onclick = async () => {
    const toArchive = !d.archived;
    const ok = await confirmAction(
      toArchive
        ? 'Отправить дисциплину в архив? Студенты потеряют доступ, коды перестанут работать.'
        : 'Вернуть дисциплину из архива?',
      { confirmText: toArchive ? 'В архив' : 'Вернуть', danger: toArchive },
    );
    if (!ok) return;
    try {
      const { error } = await supabase.from('disciplines').update({ archived: toArchive }).eq('id', d.id);
      if (error) throw error;
      modal.close();
      await Promise.all([loadDisciplines(), reloadDiscipline()]);
      render();
      toast(toArchive ? 'Дисциплина в архиве' : 'Дисциплина возвращена из архива', 'ok');
    } catch (err) { showError(err); }
  };

  wrap.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const title = String(fd.get('title') || '').trim();
    const teacherName = String(fd.get('teacher_display_name') || '').trim();
    const materialsUrl = String(fd.get('materials_url') || '').trim();
    const description = String(fd.get('description') || '').trim();

    if (!title || !teacherName) { toast('Заполните название и ФИО преподавателя', 'error'); return; }
    if (materialsUrl && !/^https?:\/\//i.test(materialsUrl)) {
      toast('Ссылка должна начинаться с http:// или https://', 'error');
      return;
    }

    try {
      const { error } = await supabase.from('disciplines').update({
        title,
        teacher_display_name: teacherName,
        materials_url: materialsUrl || null,
        description: description || null,
      }).eq('id', d.id);
      if (error) throw error;
      modal.close();
      await Promise.all([loadDisciplines(), reloadDiscipline()]);
      render();
      toast('Сохранено', 'ok');
    } catch (err) { showError(err); }
  };
}

function openLessonModal(lessonId = null, defaults = {}) {
  const existingLesson = lessonId
    ? (state.data.lessons.find((l) => l.id === lessonId) || null)
    : null;
  const existingTasks = existingLesson
    ? (state.data.tasksByLesson.get(existingLesson.id) || [])
    : [];
  const rows = existingTasks.map((t) => ({
    id: t.id,
    title: t.title,
    student_editable: t.student_editable !== false,
  }));
  if (!existingLesson && !rows.length) rows.push({ title: '', student_editable: true });

  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <form class="form">
      <div class="form-row">
        <label class="field"><span>Дата *</span>
          <input class="input" type="date" name="date" required
                 value="${esc(existingLesson ? existingLesson.date : (defaults.date || todayISO()))}"></label>
        <label class="field field-grow"><span>Тема занятия *</span>
          <input class="input" name="topic" required maxlength="300" placeholder="Например: Лекция, Практика"
                 value="${esc(existingLesson && existingLesson.topic ? existingLesson.topic : '')}"></label>
      </div>
      <div class="field">
        <span>Активности (задания), которые оцениваются на занятии</span>
        <label class="check-line">
          <input type="checkbox" data-all-active>
          <span>Режим «Активно» для всех активностей занятия</span>
        </label>
        <div class="task-rows" data-task-rows></div>
        <button type="button" class="btn btn-small" data-add-task>+ Добавить активность</button>
        <p class="muted small">Режим «Активно» включён по умолчанию для новых активностей: студент, отмеченный присутствующим, может один раз ввести оценку. Режим можно выключить у отдельной активности или у всего занятия.</p>
      </div>
      <div class="modal-actions modal-actions-split">
        ${existingLesson ? '<button type="button" class="btn btn-danger-soft" data-delete-lesson>Удалить занятие</button>' : ''}
        <span class="spacer"></span>
        <button type="button" class="btn" data-cancel>Отмена</button>
        <button type="submit" class="btn btn-primary">Сохранить</button>
      </div>
    </form>`;

  const rowsBox = wrap.querySelector('[data-task-rows]');
  const allActiveBox = wrap.querySelector('[data-all-active]');

  function syncAllActive() {
    if (!allActiveBox) return;
    allActiveBox.checked = rows.length > 0 && rows.every((r) => r.student_editable !== false);
  }

  function renderRows() {
    rowsBox.innerHTML = rows.map((r, i) => `
      <div class="task-row">
        <input class="input" data-task-idx="${i}" placeholder="Например: ДЗ, Тест, Опрос"
               value="${esc(r.title)}" maxlength="120">
        <label class="task-active-toggle" title="Режим «Активно»: студент может один раз ввести оценку">
          <input type="checkbox" data-task-active="${i}" ${r.student_editable !== false ? 'checked' : ''}>
          <span>Активно</span>
        </label>
        <button type="button" class="icon-btn" data-remove-task="${i}" title="Удалить активность">×</button>
      </div>`).join('');

    rowsBox.querySelectorAll('[data-task-idx]').forEach((inp) => {
      inp.oninput = () => { rows[Number(inp.dataset.taskIdx)].title = inp.value; };
    });
    rowsBox.querySelectorAll('[data-task-active]').forEach((cb) => {
      cb.onchange = () => {
        rows[Number(cb.dataset.taskActive)].student_editable = cb.checked;
        syncAllActive();
      };
    });
    rowsBox.querySelectorAll('[data-remove-task]').forEach((btn) => {
      btn.onclick = () => { rows.splice(Number(btn.dataset.removeTask), 1); renderRows(); };
    });
    syncAllActive();
  }
  renderRows();

  allActiveBox.onchange = () => {
    const val = allActiveBox.checked;
    rows.forEach((r) => { r.student_editable = val; });
    renderRows();
    syncAllActive();
  };

  wrap.querySelector('[data-add-task]').onclick = () => {
    rows.push({ title: '', student_editable: true });
    renderRows();
    const inputs = rowsBox.querySelectorAll('[data-task-idx]');
    if (inputs.length) inputs[inputs.length - 1].focus();
  };

  const modal = openModal({
    title: existingLesson ? 'Редактировать занятие' : 'Новое занятие',
    content: wrap,
  });
  wrap.querySelector('[data-cancel]').onclick = () => modal.close();

  wrap.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const date = String(fd.get('date') || '').trim();
    const topic = String(fd.get('topic') || '').trim();
    if (!date) { toast('Укажите дату', 'error'); return; }
    if (!topic) { toast('Укажите тему занятия', 'error'); return; }

    const cleanRows = rows
      .map((r) => ({
        id: r.id,
        title: String(r.title || '').trim(),
        student_editable: r.student_editable !== false,
      }))
      .filter((r) => r.title);

    try {
      if (!existingLesson) {
        const { data: lesson, error } = await supabase.from('lessons').insert({
          discipline_id: state.disciplineId,
          date,
          topic: topic || null,
        }).select('id').single();
        if (error) throw error;

        if (cleanRows.length) {
          const { error: tErr } = await supabase.from('tasks').insert(
            cleanRows.map((r, i) => ({
              lesson_id: lesson.id,
              title: r.title,
              position: i,
              student_editable: r.student_editable,
            })),
          );
          if (tErr) throw tErr;
        }
      } else {
        const { error } = await supabase.from('lessons').update({
          date,
          topic: topic || null,
        }).eq('id', existingLesson.id);
        if (error) throw error;

        const keepIds = new Set(cleanRows.filter((r) => r.id).map((r) => r.id));
        const removedIds = existingTasks.filter((t) => !keepIds.has(t.id)).map((t) => t.id);
        if (removedIds.length) {
          const { error: dErr } = await supabase.from('tasks').delete().in('id', removedIds);
          if (dErr) throw dErr;
        }
        for (let i = 0; i < cleanRows.length; i++) {
          const r = cleanRows[i];
          if (r.id) {
            const { error: uErr } = await supabase.from('tasks')
              .update({ title: r.title, position: i, student_editable: r.student_editable })
              .eq('id', r.id);
            if (uErr) throw uErr;
          } else {
            const { error: iErr } = await supabase.from('tasks')
              .insert({
                lesson_id: existingLesson.id,
                title: r.title,
                position: i,
                student_editable: r.student_editable,
              });
            if (iErr) throw iErr;
          }
        }
      }

      modal.close();
      await reloadDiscipline();
      render();
      toast('Занятие сохранено', 'ok');
    } catch (err) {
      showError(err);
    }
  };

  if (existingLesson) {
    wrap.querySelector('[data-delete-lesson]').onclick = async () => {
      const taskIds = new Set(existingTasks.map((t) => t.id));
      const hasGrades = Array.from(state.data.grades.keys())
        .some((key) => taskIds.has(key.split(':')[0]));

      const ok = await confirmAction(
        hasGrades
          ? 'В занятии есть оценки. Удалить занятие вместе с активностями и оценками?'
          : 'Удалить занятие и его активности?',
        { confirmText: 'Удалить', danger: true },
      );
      if (!ok) return;

      try {
        const { error } = await supabase.from('lessons').delete().eq('id', existingLesson.id);
        if (error) throw error;
        modal.close();
        await reloadDiscipline();
        render();
        toast('Занятие удалено', 'ok');
      } catch (err) { showError(err); }
    };
  }
}

// ------------------------------------------------------------
// Массовый импорт занятий (CSV / вставка из таблицы)
// ------------------------------------------------------------

function parseImportDate(str) {
  const s = String(str || '').trim();
  let m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/);
  if (m) {
    const d = Number(m[1]);
    const mo = Number(m[2]);
    let y = Number(m[3]);
    if (y < 100) y += 2000;
    const dt = new Date(y, mo - 1, d);
    if (dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d) {
      return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    return null;
  }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const dt = new Date(y, mo - 1, d);
    if (dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d) return s;
  }
  return null;
}

function parseImportText(text) {
  const lines = String(text || '').split(/\r?\n/);
  const map = new Map();
  const errors = [];

  lines.forEach((raw, idx) => {
    const line = raw.trim();
    if (!line) return;
    const lineNo = idx + 1;
    const delim = line.includes('\t') ? '\t' : (line.includes(';') ? ';' : ',');
    const cells = line.split(delim).map((c) => c.trim().replace(/^"|"$/g, ''));
    // пропускаем строку-заголовок из таблицы («Дата; Тема; ...»)
    if (/^(дата|date)$/i.test(cells[0])) return;
    if (cells.length < 3) {
      errors.push(`Строка ${lineNo}: нужно «дата; тема; активности…»`);
      return;
    }
    const date = parseImportDate(cells[0]);
    if (!date) { errors.push(`Строка ${lineNo}: не распознана дата «${cells[0]}»`); return; }
    const topic = cells[1].trim();
    if (!topic) { errors.push(`Строка ${lineNo}: не указана тема занятия`); return; }
    const acts = cells.slice(2).map((c) => c.trim()).filter(Boolean);
    if (!acts.length) { errors.push(`Строка ${lineNo}: не указаны активности`); return; }

    const key = `${date}|${topic.toLowerCase()}`;
    if (!map.has(key)) map.set(key, { date, topic, activities: [] });
    const item = map.get(key);
    for (const a of acts) {
      if (!item.activities.some((x) => x.toLowerCase() === a.toLowerCase())) item.activities.push(a);
    }
  });

  return { lessons: Array.from(map.values()), errors };
}

function openImportModal() {
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="form">
      <p class="muted small">
        Вставьте строки из таблицы или CSV: <b>дата; тема занятия; активности…</b>
        (разделитель — точка с запятой или табуляция). Пример:
        <code>12.02.2026; Лекция; задание; тест; опрос1; опрос2</code>.
        Несколько строк с одной датой и темой объединяются в одно занятие.
        Новые активности получают режим «Активно» и 3-значный код автоматически.
      </p>
      <label class="field"><span>Файл CSV / TXT (необязательно)</span>
        <input class="input" type="file" accept=".csv,.txt,text/csv,text/plain" data-import-file></label>
      <label class="field"><span>Данные для импорта</span>
        <textarea class="input" rows="8" data-import-text
          placeholder="12.02.2026; Лекция; задание; тест; опрос1; опрос2"></textarea></label>
      <div data-import-preview class="batch-preview"></div>
      <div class="modal-actions">
        <button type="button" class="btn" data-cancel>Отмена</button>
        <button type="button" class="btn btn-primary" data-import-run disabled>Импортировать</button>
      </div>
    </div>`;

  const modal = openModal({ title: 'Импорт занятий', content: wrap, size: 'wide' });
  const textArea = wrap.querySelector('[data-import-text]');
  const preview = wrap.querySelector('[data-import-preview]');
  const runBtn = wrap.querySelector('[data-import-run]');
  let parsed = { lessons: [], errors: [] };

  function findExistingLesson(date, topic) {
    const lesson = state.data.lessons.find((l) =>
      l.date === date && String(l.topic || '').trim().toLowerCase() === topic.trim().toLowerCase());
    if (!lesson) return null;
    return { lesson, tasks: state.data.tasksByLesson.get(lesson.id) || [] };
  }

  function refreshPreview() {
    parsed = parseImportText(textArea.value);
    if (!textArea.value.trim()) {
      preview.innerHTML = '';
      runBtn.disabled = true;
      runBtn.textContent = 'Импортировать';
      return;
    }

    const rowsHtml = parsed.lessons.map((item) => {
      const ex = findExistingLesson(item.date, item.topic);
      let note = '';
      if (ex) {
        const exTitles = new Set(ex.tasks.map((t) => String(t.title).toLowerCase()));
        const toAdd = item.activities.filter((a) => !exTitles.has(a.toLowerCase()));
        note = toAdd.length
          ? ` <span class="muted">(добавится к существующему занятию: +${toAdd.length})</span>`
          : ' <span class="muted">(уже есть — пропуск)</span>';
      }
      return `<li>${formatDateRu(item.date)} — <b>${esc(item.topic)}</b>: ${esc(item.activities.join(', '))}${note}</li>`;
    }).join('');

    preview.innerHTML = `
      ${parsed.lessons.length ? `<div class="batch-ok">Занятий к импорту: ${parsed.lessons.length}</div><ul class="batch-list">${rowsHtml}</ul>` : ''}
      ${parsed.errors.length ? `<div class="batch-err">${parsed.errors.map((e) => `<div>${esc(e)}</div>`).join('')}</div>` : ''}`;

    runBtn.disabled = parsed.errors.length > 0 || parsed.lessons.length === 0;
  }

  textArea.addEventListener('input', refreshPreview);
  wrap.querySelector('[data-import-file]').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      textArea.value = String(reader.result || '');
      refreshPreview();
    };
    reader.onerror = () => toast('Не удалось прочитать файл', 'error');
    reader.readAsText(file, 'utf-8');
  });
  wrap.querySelector('[data-cancel]').onclick = () => modal.close();

  runBtn.onclick = async () => {
    refreshPreview();
    if (parsed.errors.length || !parsed.lessons.length) return;
    runBtn.disabled = true;
    runBtn.textContent = 'Импорт…';

    let createdLessons = 0;
    let addedTasks = 0;

    try {
      for (const item of parsed.lessons) {
        const ex = findExistingLesson(item.date, item.topic);
        if (ex) {
          const exTitles = new Set(ex.tasks.map((t) => String(t.title).toLowerCase()));
          const toAdd = item.activities.filter((a) => !exTitles.has(a.toLowerCase()));
          if (!toAdd.length) continue;
          const { error } = await supabase.from('tasks').insert(
            toAdd.map((title, i) => ({
              lesson_id: ex.lesson.id,
              title,
              position: ex.tasks.length + i,
            })),
          );
          if (error) throw error;
          addedTasks += toAdd.length;
        } else {
          const { data: lesson, error } = await supabase.from('lessons').insert({
            discipline_id: state.disciplineId,
            date: item.date,
            topic: item.topic,
          }).select('id').single();
          if (error) throw error;
          createdLessons += 1;

          const { error: tErr } = await supabase.from('tasks').insert(
            item.activities.map((title, i) => ({
              lesson_id: lesson.id,
              title,
              position: i,
            })),
          );
          if (tErr) throw tErr;
          addedTasks += item.activities.length;
        }
      }

      modal.close();
      await reloadDiscipline();
      render();
      toast(`Импорт завершён: занятий +${createdLessons}, активностей +${addedTasks}`, 'ok');
    } catch (err) {
      showError(err);
      runBtn.disabled = false;
      runBtn.textContent = 'Импортировать';
    }
  };
}

// ------------------------------------------------------------
// Студенты
// ------------------------------------------------------------

function openStudentsModal() {
  const wrap = document.createElement('div');
  wrap.className = 'students-modal';

  let editingId = null;
  let batchText = '';

  const modal = openModal({ title: 'Студенты', content: wrap, size: 'wide' });

  wrap.addEventListener('input', (e) => {
    if (e.target.matches('[data-batch-input]')) {
      batchText = e.target.value;
      renderBatchPreview();
    }
  });

  wrap.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-st-action]');
    if (btn) {
      const action = btn.dataset.stAction;
      const id = btn.dataset.id;

      if (action === 'edit') { editingId = id; renderBody(); return; }
      if (action === 'cancel-edit') { editingId = null; renderBody(); return; }

      if (action === 'save-edit') {
        const row = wrap.querySelector('.student-edit-row');
        const name = row.querySelector('[data-edit-name]').value.trim();
        const gb = row.querySelector('[data-edit-gb]').value.trim();
        if (!name || !gb) { toast('Заполните ФИО и номер студенческого', 'error'); return; }
        try {
          const { error } = await supabase.from('students')
            .update({ full_name: name, gradebook_no: gb }).eq('id', id);
          if (error) throw error;
          editingId = null;
          await refreshStudentsModal();
        } catch (err) { showError(err); }
        return;
      }

      if (action === 'copy') {
        const st = state.data.students.find((s) => s.id === id);
        if (st) copyText(st.access_code);
        return;
      }

      if (action === 'regen') {
        const st = state.data.students.find((s) => s.id === id);
        if (!st) return;
        const ok = await confirmAction(
          `Перегенерировать код студента «${st.full_name}»? Старый код перестанет работать, активные сессии студента завершатся.`,
          { confirmText: 'Перегенерировать' },
        );
        if (!ok) return;
        try {
          const { data, error } = await supabase.rpc('regenerate_student_code', { p_student_id: id });
          if (error) throw error;
          await refreshStudentsModal();
          toast(`Новый код: ${data}`, 'ok');
        } catch (err) { showError(err); }
        return;
      }

      if (action === 'delete') {
        const st = state.data.students.find((s) => s.id === id);
        if (!st) return;
        const ok = await confirmAction(
          `Удалить студента «${st.full_name}» из дисциплины? Его оценки и посещаемость будут удалены.`,
          { confirmText: 'Удалить' },
        );
        if (!ok) return;
        try {
          const { error } = await supabase.from('students').delete().eq('id', id);
          if (error) throw error;
          await refreshStudentsModal();
        } catch (err) { showError(err); }
        return;
      }
    }

    const importBtn = e.target.closest('[data-batch-import]');
    if (importBtn) {
      const rows = JSON.parse(importBtn.dataset.rows || '[]');
      if (!rows.length) return;
      try {
        const { error } = await supabase.from('students').insert(
          rows.map((r) => ({
            discipline_id: state.disciplineId,
            full_name: r.full_name,
            gradebook_no: r.gradebook_no,
          })),
        );
        if (error) throw error;
        batchText = '';
        await refreshStudentsModal();
        toast(`Добавлено студентов: ${rows.length}`, 'ok');
      } catch (err) { showError(err); }
    }
  });

  async function refreshStudentsModal() {
    await reloadDiscipline();
    render();
    renderBody();
    modal.setTitle('Студенты');
  }

  function existingGbMap() {
    const map = new Map();
    for (const s of state.data.students) map.set(s.gradebook_no, s.full_name);
    return map;
  }

  function parseBatch(text) {
    const lines = String(text || '').split(/\r?\n/);
    const rows = [];
    const errors = [];
    const seen = new Map();
    const existing = existingGbMap();

    lines.forEach((raw, idx) => {
      const line = raw.trim();
      if (!line) return;
      const lineNo = idx + 1;
      const sep = line.indexOf(';');
      if (sep === -1) {
        errors.push(`Строка ${lineNo}: ожидается «ФИО; номер студенческого»`);
        return;
      }
      const full_name = line.slice(0, sep).trim();
      const gradebook_no = line.slice(sep + 1).trim();
      if (!full_name || !gradebook_no) {
        errors.push(`Строка ${lineNo}: не заполнены ФИО или номер студенческого`);
        return;
      }
      if (seen.has(gradebook_no)) {
        errors.push(`Строка ${lineNo}: дубль номера ${gradebook_no} (строка ${seen.get(gradebook_no)})`);
        return;
      }
      if (existing.has(gradebook_no)) {
        errors.push(`Строка ${lineNo}: номер ${gradebook_no} уже есть у «${existing.get(gradebook_no)}»`);
        return;
      }
      seen.set(gradebook_no, lineNo);
      rows.push({ full_name, gradebook_no });
    });

    return { rows, errors };
  }

  function renderBatchPreview() {
    const ta = wrap.querySelector('[data-batch-input]');
    const box = wrap.querySelector('[data-batch-preview]');
    const importBtn = wrap.querySelector('[data-batch-import]');
    if (!ta || !box || !importBtn) return;

    if (!ta.value.trim()) {
      box.innerHTML = '';
      importBtn.disabled = true;
      importBtn.textContent = 'Импортировать';
      importBtn.dataset.rows = '[]';
      return;
    }

    const { rows, errors } = parseBatch(ta.value);
    box.innerHTML = `
      ${rows.length ? `<div class="batch-ok">Готово к импорту: ${rows.length}</div>
        <ul class="batch-list">
          ${rows.slice(0, 50).map((r) => `<li>${esc(r.full_name)} — № ${esc(r.gradebook_no)}</li>`).join('')}
          ${rows.length > 50 ? '<li>…</li>' : ''}
        </ul>` : ''}
      ${errors.length ? `<div class="batch-err">${errors.map((x) => `<div>${esc(x)}</div>`).join('')}</div>` : ''}`;

    importBtn.disabled = errors.length > 0 || rows.length === 0;
    importBtn.textContent = rows.length ? `Импортировать (${rows.length})` : 'Импортировать';
    importBtn.dataset.rows = JSON.stringify(rows);
  }

  function renderBody() {
    const students = state.data.students;

    const listHtml = students.length ? `
      <div class="tbl-scroll">
        <table class="simple-table">
          <thead><tr><th>ФИО</th><th>№ студ.</th><th>Код входа</th><th></th></tr></thead>
          <tbody>
            ${students.map((s) => (editingId === s.id ? `
              <tr class="student-edit-row">
                <td><input class="input" data-edit-name value="${esc(s.full_name)}"></td>
                <td><input class="input input-short" data-edit-gb value="${esc(s.gradebook_no)}"></td>
                <td><code class="code">${esc(s.access_code)}</code></td>
                <td class="nowrap">
                  <button class="btn btn-small btn-primary" data-st-action="save-edit" data-id="${s.id}">Сохранить</button>
                  <button class="btn btn-small" data-st-action="cancel-edit">Отмена</button>
                </td>
              </tr>` : `
              <tr>
                <td>${esc(s.full_name)}</td>
                <td>${esc(s.gradebook_no)}</td>
                <td><code class="code">${esc(s.access_code)}</code></td>
                <td class="nowrap">
                  <button class="btn btn-small" data-st-action="copy" data-id="${s.id}" title="Скопировать код">Копировать</button>
                  <button class="btn btn-small" data-st-action="regen" data-id="${s.id}" title="Перегенерировать код">↻</button>
                  <button class="btn btn-small" data-st-action="edit" data-id="${s.id}">Изменить</button>
                  <button class="btn btn-small btn-danger-soft" data-st-action="delete" data-id="${s.id}">Удалить</button>
                </td>
              </tr>`)).join('')}
          </tbody>
        </table>
      </div>` : '<div class="empty">Студентов пока нет.</div>';

    wrap.innerHTML = `
      ${listHtml}
      <div class="students-add-grid">
        <form class="form" data-add-form>
          <h3>Добавить студента</h3>
          <label class="field"><span>ФИО *</span><input class="input" name="full_name" required></label>
          <label class="field"><span>Номер студенческого (зачётки) *</span><input class="input" name="gradebook_no" required></label>
          <button type="submit" class="btn btn-primary">Добавить</button>
        </form>
        <form class="form" data-batch-form>
          <h3>Добавить списком</h3>
          <label class="field"><span>Одна строка — один студент: «ФИО; номер студенческого»</span>
            <textarea class="input" rows="5" data-batch-input placeholder="Иванов Иван Иванович; 12345&#10;Петров Пётр Петрович; 12346"></textarea></label>
          <div data-batch-preview class="batch-preview"></div>
          <button type="button" class="btn btn-primary" data-batch-import disabled>Импортировать</button>
        </form>
      </div>`;

    const addForm = wrap.querySelector('[data-add-form]');
    addForm.onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(addForm);
      const full_name = String(fd.get('full_name') || '').trim();
      const gradebook_no = String(fd.get('gradebook_no') || '').trim();
      if (!full_name || !gradebook_no) { toast('Заполните все поля', 'error'); return; }
      try {
        const { error } = await supabase.from('students').insert({
          discipline_id: state.disciplineId,
          full_name,
          gradebook_no,
        });
        if (error) throw error;
        await refreshStudentsModal();
        toast('Студент добавлен', 'ok');
      } catch (err) { showError(err); }
    };

    if (batchText) {
      const ta = wrap.querySelector('[data-batch-input]');
      ta.value = batchText;
    }
    renderBatchPreview();
  }

  renderBody();
}

// ------------------------------------------------------------
// Карточка студента
// ------------------------------------------------------------

function openStudentCard(studentId) {
  const wrap = document.createElement('div');
  const modal = openModal({ title: 'Оценки студента', content: wrap });

  function renderCard() {
    const { students, lessons, tasksByLesson, attendance, grades } = state.data;
    const student = students.find((s) => s.id === studentId);
    if (!student) {
      wrap.innerHTML = '<div class="empty">Студент не найден</div>';
      return;
    }
    modal.setTitle(`${student.full_name} — № ${student.gradebook_no}`);

    const stats = calcStudentStats({
      lessons,
      tasksByLesson,
      isPresent: (lessonId) => attendance.get(k(lessonId, studentId)) === 'present',
      gradeOf: (taskId) => grades.get(k(taskId, studentId)),
    });

    const blocks = lessons.length ? lessons.map((l) => {
      const tasks = tasksByLesson.get(l.id) || [];
      const att = attendance.get(k(l.id, student.id)) === 'present' ? 'present' : 'absent';

      const attBtns = `
        <div class="seg att-seg seg-small">
          <button type="button" class="seg-btn ${att === 'present' ? 'active present' : ''}" data-card-att="present" data-lesson="${l.id}">✓ Присутствовал</button>
          <button type="button" class="seg-btn ${att === 'absent' ? 'active absent' : ''}" data-card-att="absent" data-lesson="${l.id}">Пропуск</button>
        </div>`;

      const taskRows = tasks.length ? tasks.map((t) => {
        const g = grades.get(k(t.id, student.id));
        const val = g ? String(g.value) : '';
        const unverified = g && g.source === 'student' && !g.verified_at;

        const gradeControl = isMobile()
          ? `<button type="button" class="grade-chip card-grade-chip ${gradeClass(val)}" data-card-grade-chip data-task="${t.id}" title="Нажмите, чтобы выбрать оценку">${val || '—'}</button>`
          : `<input class="grade-input card-grade-input ${gradeClass(val)}" data-card-grade data-task="${t.id}"
                   inputmode="numeric" maxlength="1" value="${esc(val)}" aria-label="${esc(t.title)}">`;

        return `<div class="card-task-row">
          <span class="card-task-title">${esc(t.title)} <span class="task-code">${esc(t.code || '')}</span>${t.student_editable ? '' : ' <span class="muted small">(не активно)</span>'}</span>
          <span class="card-task-controls">${gradeControl}${unverified ? ' <span class="tag tag-warn">не проверено</span>' : ''}</span>
        </div>`;
      }).join('') : '<div class="muted small">Активностей нет</div>';

      return `<div class="card-lesson">
        <div class="card-lesson-head">
          <div class="card-lesson-date"><strong>${formatDateRu(l.date)}</strong>${l.topic ? ` <span class="muted">— ${esc(l.topic)}</span>` : ''}</div>
          ${attBtns}
        </div>
        ${taskRows}
      </div>`;
    }).join('') : '<div class="empty">Занятий пока нет</div>';

    const closeBar = isMobile()
      ? '<div class="card-close-bar"><button type="button" class="btn btn-primary btn-block" data-card-close>Закрыть</button></div>'
      : '';
    wrap.innerHTML = `<div class="student-card">${isMobile() ? '<div class="m-hint">Нажмите на оценку — выберите из списка.</div>' : ''}<div class="section-title">Статистика</div>${renderStudentStats(stats)}${blocks}${closeBar}</div>`;
  }

  wrap.addEventListener('click', async (e) => {
    const closeBtn = e.target.closest('[data-card-close]');
    if (closeBtn) { modal.close(); return; }

    const attBtn = e.target.closest('[data-card-att]');
    if (attBtn) {
      try {
        await setAttendance(attBtn.dataset.lesson, studentId, attBtn.dataset.cardAtt);
      } catch (err) { showError(err); return; }
      renderCard();
      render();
      return;
    }

    const gradeChip = e.target.closest('[data-card-grade-chip]');
    if (gradeChip) {
      const taskId = gradeChip.dataset.task;
      const g = state.data.grades.get(k(taskId, studentId));
      const current = g ? String(g.value) : '';
      const picked = await openGradePicker({ current });
      if (picked === undefined) return;
      try {
        await teacherSetGrade(taskId, studentId, picked);
        await reloadDiscipline();
        render();
        renderCard();
      } catch (err) { showError(err); }
    }
  });

  wrap.addEventListener('change', async (e) => {
    const input = e.target.closest('[data-card-grade]');
    if (!input) return;
    const taskId = input.dataset.task;
    const prev = state.data.grades.get(k(taskId, studentId));
    const prevVal = prev ? String(prev.value) : '';
    const val = input.value.trim();

    if (val !== '' && !/^[0-5]$/.test(val)) {
      toast('Оценка — цифра от 0 до 5', 'error');
      input.value = prevVal;
      return;
    }
    if (val === prevVal) return;

    try {
      await teacherSetGrade(taskId, studentId, val);
      await reloadDiscipline();
      render();
      renderCard();
    } catch (err) {
      showError(err);
      input.value = prevVal;
    }
  });

  wrap.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-card-grade]')) {
      e.preventDefault();
      e.target.blur();
    }
  });

  renderCard();
}
