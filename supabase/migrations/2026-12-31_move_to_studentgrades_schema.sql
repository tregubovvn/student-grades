-- Перенос всех таблиц и функций приложения в отдельную схему studentgrades.
-- Выполнить один раз в Supabase Dashboard → SQL Editor.
--
-- После миграции:
--   • схема studentgrades добавлена в Exposed schemas (через настройку роли authenticator);
--   • убедитесь в Supabase Dashboard → Integrations → Data API → Settings,
--     что в Exposed schemas есть studentgrades (иначе добавьте и сохраните);
--   • обновите клиент (js/config.js: SUPABASE_SCHEMA = 'studentgrades').

-- 1. Схема и права
create schema if not exists studentgrades;
grant usage on schema studentgrades to anon, authenticated, service_role;

-- 2. Перенос таблиц (индексы, ограничения, RLS-политики и триггеры следуют за таблицами)
alter table public.disciplines set schema studentgrades;
alter table public.students set schema studentgrades;
alter table public.student_sessions set schema studentgrades;
alter table public.lessons set schema studentgrades;
alter table public.tasks set schema studentgrades;
alter table public.attendance set schema studentgrades;
alter table public.grades set schema studentgrades;

-- 3. Перенос функций (хелперы, RPC, триггерные функции)
alter function public.is_teacher_of(uuid) set schema studentgrades;
alter function public.is_student_of(uuid) set schema studentgrades;
alter function public.is_own_student(uuid) set schema studentgrades;
alter function public.discipline_of_lesson(uuid) set schema studentgrades;
alter function public.discipline_of_task(uuid) set schema studentgrades;
alter function public.enter_student_code(text) set schema studentgrades;
alter function public.regenerate_student_code(uuid) set schema studentgrades;
alter function public.students_assign_code() set schema studentgrades;
alter function public.tasks_assign_code() set schema studentgrades;
alter function public.grades_before_write() set schema studentgrades;

-- 4. search_path для SECURITY DEFINER функций — теперь схема studentgrades
alter function studentgrades.is_teacher_of(uuid) set search_path = studentgrades;
alter function studentgrades.is_student_of(uuid) set search_path = studentgrades;
alter function studentgrades.is_own_student(uuid) set search_path = studentgrades;
alter function studentgrades.discipline_of_lesson(uuid) set search_path = studentgrades;
alter function studentgrades.discipline_of_task(uuid) set search_path = studentgrades;
alter function studentgrades.enter_student_code(text) set search_path = studentgrades;
alter function studentgrades.regenerate_student_code(uuid) set search_path = studentgrades;
alter function studentgrades.students_assign_code() set search_path = studentgrades;
alter function studentgrades.tasks_assign_code() set search_path = studentgrades;
alter function studentgrades.grades_before_write() set search_path = studentgrades;

-- 5. Права на объекты схемы
grant all on all tables in schema studentgrades to anon, authenticated, service_role;
grant all on all sequences in schema studentgrades to anon, authenticated, service_role;
grant execute on all functions in schema studentgrades to anon, authenticated, service_role;

alter default privileges in schema studentgrades
  grant all on tables to anon, authenticated, service_role;
alter default privileges in schema studentgrades
  grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema studentgrades
  grant execute on functions to anon, authenticated, service_role;

-- 6. Открываем схему для PostgREST (API).
--    То же самое можно сделать в Dashboard → Integrations → Data API → Settings → Exposed schemas.
alter role authenticator set pgrst.db_schemas = 'public, studentgrades';
notify pgrst, 'reload config';
notify pgrst, 'reload schema';
