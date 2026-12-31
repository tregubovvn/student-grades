// Общие UI-хелперы: экранирование, тосты, модальные окна, даты.

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

// CSS-класс цвета оценки: g-0 … g-5 (или пустая строка).
export function gradeClass(value) {
  const v = value == null ? '' : String(value).trim();
  return /^[0-5]$/.test(v) ? `g-${v}` : '';
}

// Статистика студента по дисциплине:
//  - средняя оценка по всем выставленным оценкам;
//  - количество пропусков (занятия с датой <= сегодня, где не отмечено присутствие);
//  - общее количество активностей и процент выполнения (есть оценка / всего активностей).
// isPresent(lessonId) → boolean; gradeOf(taskId) → { value } или undefined.
export function calcStudentStats({ lessons, tasksByLesson, isPresent, gradeOf, today = todayISO() }) {
  let sum = 0;
  let graded = 0;
  let totalTasks = 0;
  let doneTasks = 0;
  let absences = 0;

  for (const l of lessons) {
    const tasks = tasksByLesson.get(l.id) || [];
    for (const t of tasks) {
      totalTasks += 1;
      const g = gradeOf(t.id);
      if (g && g.value !== null && g.value !== undefined && g.value !== '') {
        doneTasks += 1;
        const n = Number(g.value);
        if (!Number.isNaN(n)) { sum += n; graded += 1; }
      }
    }
    if (l.date <= today && !isPresent(l.id)) absences += 1;
  }

  return {
    avg: graded ? Math.round((sum / graded) * 100) / 100 : null,
    absences,
    totalTasks,
    doneTasks,
    percent: totalTasks ? Math.round((doneTasks / totalTasks) * 100) : 0,
  };
}

export function renderStudentStats(stats) {
  const avg = stats.avg === null ? '—' : String(stats.avg).replace('.', ',');
  return `<div class="stats-grid">
    <div class="stat-tile">
      <div class="stat-label">Средняя оценка</div>
      <div class="stat-value">${avg}</div>
    </div>
    <div class="stat-tile">
      <div class="stat-label">Пропуски</div>
      <div class="stat-value">${stats.absences}</div>
      <div class="stat-sub">по занятиям</div>
    </div>
    <div class="stat-tile">
      <div class="stat-label">Активностей</div>
      <div class="stat-value">${stats.totalTasks}</div>
      <div class="stat-sub">всего</div>
    </div>
    <div class="stat-tile">
      <div class="stat-label">Выполнено</div>
      <div class="stat-value">${stats.percent}%</div>
      <div class="stat-sub">${stats.doneTasks} из ${stats.totalTasks}</div>
    </div>
  </div>`;
}

// Список возможных оценок (0–5; 0 — «не выполнено»).
// Возвращает выбранное значение '0'..'5' или undefined (отмена).
const GRADE_OPTIONS = [
  { value: '5', word: 'отлично' },
  { value: '4', word: 'хорошо' },
  { value: '3', word: 'удовлетворительно' },
  { value: '2', word: 'слабо' },
  { value: '1', word: 'плохо' },
  { value: '0', word: 'не выполнено' },
];

export function openGradePicker({ current = '', title = 'Выберите оценку' } = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'picker-backdrop';
    overlay.innerHTML = `
      <div class="picker-sheet" role="dialog" aria-modal="true">
        <div class="picker-title"></div>
        <div class="picker-grid">
          ${GRADE_OPTIONS.map((o) => `
            <button type="button" class="picker-opt g-${o.value} ${String(current) === o.value ? 'active' : ''}" data-pick="${o.value}">
              <span class="picker-num">${o.value}</span>
              <span class="picker-label">${o.word}</span>
            </button>`).join('')}
        </div>
        <button type="button" class="picker-cancel" data-cancel>Отмена</button>
      </div>`;
    overlay.querySelector('.picker-title').textContent = title;
    document.body.appendChild(overlay);

    const onKey = (e) => { if (e.key === 'Escape') finish(undefined); };
    function finish(value) {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      resolve(value);
    }
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) finish(undefined); });
    overlay.querySelectorAll('[data-pick]').forEach((btn) => {
      btn.onclick = () => finish(btn.dataset.pick);
    });
    overlay.querySelector('[data-cancel]').onclick = () => finish(undefined);
  });
}

export function formatDateRu(iso) {
  if (!iso) return '';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return d && m && y ? `${d}.${m}.${y}` : String(iso);
}

export function todayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function toast(message, type = 'info') {
  const root = document.getElementById('toasts');
  if (!root) return;
  const node = document.createElement('div');
  node.className = `toast toast-${type}`;
  node.textContent = message;
  root.appendChild(node);
  setTimeout(() => {
    node.classList.add('toast-hide');
    setTimeout(() => node.remove(), 300);
  }, 3500);
}

export function showError(error) {
  const message = error && error.message ? error.message : String(error || 'Ошибка');
  toast(message, 'error');
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Скопировано', 'ok');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast('Скопировано', 'ok'); } catch { toast('Не удалось скопировать', 'error'); }
    ta.remove();
  }
}

export function openModal({ title = '', content = '', size = '', onClose = null } = {}) {
  const root = document.getElementById('modal-root');
  root.innerHTML = '';

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';

  const modal = document.createElement('div');
  modal.className = `modal${size === 'wide' ? ' modal-wide' : ''}`;
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.innerHTML = `
    <div class="modal-head">
      <h2 class="modal-title"></h2>
      <button type="button" class="modal-close" aria-label="Закрыть">×</button>
    </div>
    <div class="modal-body"></div>`;

  modal.querySelector('.modal-title').textContent = title;
  const body = modal.querySelector('.modal-body');
  if (typeof content === 'string') body.innerHTML = content;
  else if (content) body.appendChild(content);

  backdrop.appendChild(modal);
  root.appendChild(backdrop);

  const onKey = (e) => { if (e.key === 'Escape') close(); };
  function close() {
    document.removeEventListener('keydown', onKey);
    root.innerHTML = '';
    if (onClose) onClose();
  }
  document.addEventListener('keydown', onKey);
  modal.querySelector('.modal-close').addEventListener('click', close);
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) close(); });

  const first = body.querySelector('input:not([type="hidden"]), textarea, select, button');
  if (first) setTimeout(() => first.focus(), 0);

  return {
    body,
    close,
    setTitle(text) { modal.querySelector('.modal-title').textContent = text; },
  };
}

// Подтверждение — отдельный оверлей поверх всего (можно вызывать из открытого модального окна).
export function confirmAction(message, { confirmText = 'Подтвердить', cancelText = 'Отмена', danger = true } = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-backdrop confirm-backdrop';
    overlay.innerHTML = `
      <div class="modal modal-small" role="alertdialog" aria-modal="true">
        <div class="modal-body"><p class="confirm-text"></p></div>
        <div class="modal-actions">
          <button type="button" class="btn" data-no></button>
          <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-yes></button>
        </div>
      </div>`;
    overlay.querySelector('.confirm-text').textContent = message;
    overlay.querySelector('[data-no]').textContent = cancelText;
    overlay.querySelector('[data-yes]').textContent = confirmText;
    document.body.appendChild(overlay);

    const onKey = (e) => { if (e.key === 'Escape') finish(false); };
    function finish(value) {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      resolve(value);
    }
    document.addEventListener('keydown', onKey);
    overlay.querySelector('[data-yes]').onclick = () => finish(true);
    overlay.querySelector('[data-no]').onclick = () => finish(false);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) finish(false); });
    overlay.querySelector('[data-yes]').focus();
  });
}
