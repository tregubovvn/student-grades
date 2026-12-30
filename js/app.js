import { isConfigured } from './supabase.js?v=2026123012';
import { getSession, isTeacherUser } from './auth.js?v=2026123012';
import { initTeacherApp } from './teacher.js?v=2026123012';
import { initStudentApp } from './student.js?v=2026123012';
import { esc } from './ui.js?v=2026123012';

console.info('[Оценки студентов] build 2026123012');

const app = document.getElementById('app');

function renderConfigNotice() {
  const topbar = document.getElementById('topbar');
  if (topbar) {
    topbar.innerHTML = '<div class="topbar-left"><span class="brand">Оценки студентов</span></div>';
  }
  app.innerHTML = `<div class="empty" style="margin-top:40px">
    <h2>Приложение не настроено</h2>
    <p>Укажите Project URL и anon key вашего Supabase-проекта в файле <code>js/config.js</code>
    (Supabase Dashboard → Project Settings → API).</p>
    <p>Порядок настройки описан в <code>README.md</code>.</p>
  </div>`;
}

(async function main() {
  if (!isConfigured) {
    renderConfigNotice();
    return;
  }

  const session = await getSession();
  if (!session) {
    location.replace('index.html');
    return;
  }

  if (isTeacherUser(session.user)) {
    if (!location.hash || location.hash === '#' || location.hash === '#/') {
      location.hash = '#/teacher';
    }
    await initTeacherApp(app);
  } else {
    await initStudentApp(app);
  }
})().catch((err) => {
  console.error(err);
  app.innerHTML = `<div class="empty" style="margin-top:40px">
    Ошибка запуска: ${esc(err && err.message ? err.message : String(err))}
  </div>`;
});
