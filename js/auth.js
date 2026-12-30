import { supabase } from './supabase.js?v=2026123008';

export async function getSession() {
  const { data } = await supabase.auth.getSession();
  return data.session || null;
}

export function isTeacherUser(user) {
  return Boolean(user && user.email && !user.is_anonymous);
}

export async function requireTeacher() {
  const session = await getSession();
  if (!session || !isTeacherUser(session.user)) {
    location.replace('index.html');
    return null;
  }
  return session;
}

export async function logout() {
  try { await supabase.auth.signOut(); } catch { /* игнорируем */ }
  localStorage.removeItem('sg_student_id');
  location.replace('index.html');
}

export async function teacherRegister(email, password, fullName) {
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: { data: { full_name: fullName, role: 'teacher' } },
  });
  if (error) throw error;
  return data;
}

export async function teacherLogin(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
}

// Вход студента по персональному коду.
// Использует анонимную сессию Supabase Auth + RPC enter_student_code.
export async function studentLoginByCode(rawCode) {
  const code = String(rawCode || '').trim();
  if (!code) throw new Error('Введите код');

  // Если в этом браузере открыта сессия преподавателя — выходим из неё.
  const { data: current } = await supabase.auth.getSession();
  const user = current.session && current.session.user;
  if (user && !user.is_anonymous && user.email) {
    await supabase.auth.signOut();
  }

  const { data: after } = await supabase.auth.getSession();
  if (!after.session) {
    const { error } = await supabase.auth.signInAnonymously();
    if (error) {
      throw new Error('Не удалось создать сессию студента. Проверьте, что в Supabase включён вход Anonymous sign-ins.');
    }
  }

  const { data, error } = await supabase.rpc('enter_student_code', { p_code: code });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new Error('Код не найден');
  return row;
}
