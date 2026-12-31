-- ============================================================
--  Приложение «Оценки студентов» — схема БД для Supabase
--  Применить один раз в Supabase Dashboard → SQL Editor
--  (в новом пустом проекте).
--
--  Дополнительно в Supabase Dashboard:
--    Authentication → Sign In / Providers → включить Anonymous sign-ins
--    Authentication → Sign In / Providers → Email: можно отключить
--      подтверждение email (Confirm email) для простоты MVP
-- ============================================================


-- Все объекты приложения создаются в отдельной схеме studentgrades.
-- После выполнения: Supabase Dashboard → Integrations → Data API → Settings →
-- Exposed schemas: добавить studentgrades (и сохранить).
create schema if not exists studentgrades;
grant usage on schema studentgrades to anon, authenticated, service_role;

set search_path = studentgrades;

-- ------------------------------------------------------------
-- 1. Таблицы
-- ------------------------------------------------------------

-- Дисциплины. Преподаватель — auth-пользователь с email/паролем.
create table disciplines (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  teacher_display_name text not null,
  materials_url text,
  description text,
  archived boolean not null default false,
  created_at timestamptz not null default now()
);

-- Студенты дисциплины: ростер + персональный код входа.
create table students (
  id uuid primary key default gen_random_uuid(),
  discipline_id uuid not null references disciplines(id) on delete cascade,
  full_name text not null,
  gradebook_no text not null check (length(trim(gradebook_no)) > 0),
  access_code text not null unique,  -- 3-символьный код входа (генерируется триггером)
  position int not null default 0,
  created_at timestamptz not null default now()
);

-- Номер студенческого (зачётки) уникален внутри дисциплины.
create unique index students_gradebook_uq
  on students (discipline_id, gradebook_no);

create index students_discipline_idx on students (discipline_id);

-- Сессии студентов: связка анонимной auth-сессии устройства со студентом.
-- Заполняется только через SECURITY DEFINER RPC.
create table student_sessions (
  auth_user_id uuid not null references auth.users(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (auth_user_id, student_id)
);

create index student_sessions_student_idx on student_sessions (student_id);

-- Занятия (дата = блок колонок в таблице).
create table lessons (
  id uuid primary key default gen_random_uuid(),
  discipline_id uuid not null references disciplines(id) on delete cascade,
  date date not null,
  topic text,
  position int not null default 0,
  created_at timestamptz not null default now()
);

create index lessons_discipline_idx on lessons (discipline_id);

-- Задания (активности) занятия: свободное название, уникальный 3-значный код,
-- флаг «студенты могут вносить». Код генерируется триггером tasks_assign_code.
create table tasks (
  id uuid primary key default gen_random_uuid(),
  lesson_id uuid not null references lessons(id) on delete cascade,
  title text not null,
  code text not null unique check (code ~ '^[0-9]{3}$'),
  position int not null default 0,
  student_editable boolean not null default true,
  created_at timestamptz not null default now()
);

create index tasks_lesson_idx on tasks (lesson_id);

-- Посещаемость: status = 'present' — студент присутствовал;
-- отсутствие записи означает «пропуск» (состояние по умолчанию).
create table attendance (
  lesson_id uuid not null references lessons(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  status text not null check (status in ('present', 'absent')),
  marked_at timestamptz not null default now(),
  primary key (lesson_id, student_id)
);

create index attendance_student_idx on attendance (student_id);

-- Оценки: шкала 0–5; null = оценки нет.
create table grades (
  task_id uuid not null references tasks(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  value text check (value in ('0', '1', '2', '3', '4', '5')),
  source text check (source in ('teacher', 'student')),
  student_submitted_at timestamptz,  -- когда студент внёс (справочно)
  verified_at timestamptz,            -- когда преподаватель проверил оценку, внесённую студентом
  edited_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  primary key (task_id, student_id)
);

create index grades_student_idx on grades (student_id);

-- ------------------------------------------------------------
-- 2. RLS-хелперы (SECURITY DEFINER — обходят RLS и не рекурсируют)
-- ------------------------------------------------------------

create or replace function is_teacher_of(disc uuid) returns boolean
language sql stable security definer set search_path = studentgrades as $$
  select exists (
    select 1 from disciplines d
    where d.id = disc and d.teacher_id = auth.uid()
  );
$$;

-- Текущий пользователь — студент активной (не архивной) дисциплины.
create or replace function is_student_of(disc uuid) returns boolean
language sql stable security definer set search_path = studentgrades as $$
  select exists (
    select 1
    from student_sessions ss
    join students s on s.id = ss.student_id
    join disciplines d on d.id = s.discipline_id
    where ss.auth_user_id = auth.uid()
      and s.discipline_id = disc
      and not d.archived
  );
$$;

-- Текущий пользователь вошёл по коду именно этой записи студента.
create or replace function is_own_student(sid uuid) returns boolean
language sql stable security definer set search_path = studentgrades as $$
  select exists (
    select 1
    from student_sessions ss
    join students s on s.id = ss.student_id
    join disciplines d on d.id = s.discipline_id
    where ss.auth_user_id = auth.uid()
      and ss.student_id = sid
      and not d.archived
  );
$$;

create or replace function discipline_of_lesson(lid uuid) returns uuid
language sql stable security definer set search_path = studentgrades as $$
  select discipline_id from lessons where id = lid;
$$;

create or replace function discipline_of_task(tid uuid) returns uuid
language sql stable security definer set search_path = studentgrades as $$
  select l.discipline_id
  from tasks t
  join lessons l on l.id = t.lesson_id
  where t.id = tid;
$$;

-- ------------------------------------------------------------
-- 3. RPC: вход студента по коду и перегенерация кода
-- ------------------------------------------------------------

create or replace function enter_student_code(p_code text)
returns table (
  student_id uuid,
  full_name text,
  gradebook_no text,
  discipline_id uuid,
  discipline_title text
)
language plpgsql security definer set search_path = studentgrades as $$
declare
  st students;
begin
  if auth.uid() is null then
    raise exception 'Нет сессии';
  end if;

  select s.* into st
  from students s
  join disciplines d on d.id = s.discipline_id
  where s.access_code = upper(trim(p_code))
    and not d.archived
  limit 1;

  if st.id is null then
    raise exception 'Код не найден';
  end if;

  insert into student_sessions (auth_user_id, student_id)
  values (auth.uid(), st.id)
  on conflict do nothing;

  return query
    select st.id, st.full_name, st.gradebook_no, d.id, d.title
    from disciplines d
    where d.id = st.discipline_id;
end;
$$;

create or replace function regenerate_student_code(p_student_id uuid)
returns text
language plpgsql security definer set search_path = studentgrades as $$
declare
  st students;
  alphabet constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  new_code text;
begin
  select * into st from students where id = p_student_id;
  if st.id is null or not is_teacher_of(st.discipline_id) then
    raise exception 'Нет доступа';
  end if;

  loop
    new_code :=
      substr(alphabet, (floor(random() * length(alphabet)) + 1)::int, 1) ||
      substr(alphabet, (floor(random() * length(alphabet)) + 1)::int, 1) ||
      substr(alphabet, (floor(random() * length(alphabet)) + 1)::int, 1);
    exit when not exists (select 1 from students where access_code = new_code and id <> st.id);
  end loop;

  update students set access_code = new_code where id = st.id;

  -- Отзываем все активные сессии студента: старый код больше не действует.
  delete from student_sessions where student_id = st.id;

  return new_code;
end;
$$;

-- ------------------------------------------------------------
-- 4. Триггеры
-- ------------------------------------------------------------

-- Уникальный 3-символьный код входа студента (генерируется при добавлении студента).
create or replace function students_assign_code() returns trigger
language plpgsql security definer set search_path = studentgrades as $$
declare
  alphabet constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  candidate text;
begin
  if new.access_code is null or new.access_code = '' then
    loop
      candidate :=
        substr(alphabet, (floor(random() * length(alphabet)) + 1)::int, 1) ||
        substr(alphabet, (floor(random() * length(alphabet)) + 1)::int, 1) ||
        substr(alphabet, (floor(random() * length(alphabet)) + 1)::int, 1);
      exit when not exists (select 1 from students where access_code = candidate);
    end loop;
    new.access_code := candidate;
  end if;
  return new;
end;
$$;

create trigger students_assign_code
before insert on students
for each row execute function students_assign_code();

-- Уникальный 3-значный код активности (генерируется при создании задания).
create or replace function tasks_assign_code() returns trigger
language plpgsql security definer set search_path = studentgrades as $$
declare candidate text;
begin
  if new.code is null or new.code = '' then
    loop
      candidate := lpad((floor(random() * 1000))::int::text, 3, '0');
      exit when not exists (select 1 from tasks where code = candidate);
    end loop;
    new.code := candidate;
  end if;
  return new;
end;
$$;

create trigger tasks_assign_code
before insert on tasks
for each row execute function tasks_assign_code();

create or replace function grades_before_write() returns trigger
language plpgsql security definer set search_path = studentgrades as $$
begin
  new.edited_by := auth.uid();
  new.updated_at := now();

  if is_teacher_of(discipline_of_task(new.task_id)) then
    -- Преподаватель: источник — «оценка преподавателя» (null, если значение очищено).
    new.source := case when new.value is null then null else 'teacher' end;
  else
    -- Студент: фиксируем источник и время внесения (однократность ввода).
    new.source := 'student';
    new.student_submitted_at := now();
  end if;

  return new;
end;
$$;

create trigger grades_before_write
before insert or update on grades
for each row execute function grades_before_write();

-- ------------------------------------------------------------
-- 5. RLS на всех таблицах
-- ------------------------------------------------------------

alter table disciplines enable row level security;
alter table students enable row level security;
alter table student_sessions enable row level security;
alter table lessons enable row level security;
alter table tasks enable row level security;
alter table attendance enable row level security;
alter table grades enable row level security;

-- disciplines
create policy disciplines_select on disciplines for select
  using (teacher_id = auth.uid() or is_student_of(id));
create policy disciplines_insert on disciplines for insert
  with check (teacher_id = auth.uid());
create policy disciplines_update on disciplines for update
  using (teacher_id = auth.uid())
  with check (teacher_id = auth.uid());
create policy disciplines_delete on disciplines for delete
  using (teacher_id = auth.uid());

-- students: преподаватель видит весь ростер, студент — только свою строку
create policy students_select on students for select
  using (is_teacher_of(discipline_id) or is_own_student(id));
create policy students_insert on students for insert
  with check (is_teacher_of(discipline_id));
create policy students_update on students for update
  using (is_teacher_of(discipline_id))
  with check (is_teacher_of(discipline_id));
create policy students_delete on students for delete
  using (is_teacher_of(discipline_id));

-- student_sessions: студент видит только свои связки;
-- INSERT/DELETE — только через SECURITY DEFINER RPC
create policy student_sessions_select on student_sessions for select
  using (auth_user_id = auth.uid());

-- lessons
create policy lessons_select on lessons for select
  using (is_teacher_of(discipline_id) or is_student_of(discipline_id));
create policy lessons_insert on lessons for insert
  with check (is_teacher_of(discipline_id));
create policy lessons_update on lessons for update
  using (is_teacher_of(discipline_id))
  with check (is_teacher_of(discipline_id));
create policy lessons_delete on lessons for delete
  using (is_teacher_of(discipline_id));

-- tasks
create policy tasks_select on tasks for select
  using (is_teacher_of(discipline_of_task(id)) or is_student_of(discipline_of_task(id)));
create policy tasks_insert on tasks for insert
  with check (is_teacher_of(discipline_of_lesson(lesson_id)));
create policy tasks_update on tasks for update
  using (is_teacher_of(discipline_of_lesson(lesson_id)))
  with check (is_teacher_of(discipline_of_lesson(lesson_id)));
create policy tasks_delete on tasks for delete
  using (is_teacher_of(discipline_of_lesson(lesson_id)));

-- attendance
create policy attendance_select on attendance for select
  using (is_teacher_of(discipline_of_lesson(lesson_id)) or is_own_student(student_id));
create policy attendance_insert on attendance for insert
  with check (is_teacher_of(discipline_of_lesson(lesson_id)));
create policy attendance_update on attendance for update
  using (is_teacher_of(discipline_of_lesson(lesson_id)))
  with check (is_teacher_of(discipline_of_lesson(lesson_id)));
create policy attendance_delete on attendance for delete
  using (is_teacher_of(discipline_of_lesson(lesson_id)));

-- grades: преподаватель — любые оценки своей дисциплины (без ограничений
-- по посещаемости и датам)
create policy grades_select on grades for select
  using (is_teacher_of(discipline_of_task(task_id)) or is_own_student(student_id));
create policy grades_teacher_insert on grades for insert
  with check (is_teacher_of(discipline_of_task(task_id)));
create policy grades_teacher_update on grades for update
  using (is_teacher_of(discipline_of_task(task_id)))
  with check (is_teacher_of(discipline_of_task(task_id)));
create policy grades_teacher_delete on grades for delete
  using (is_teacher_of(discipline_of_task(task_id)));

-- grades: студент — только свою, только если активность в режиме «Активно»
-- (student_editable = true, дата любая), он отмечен присутствующим и оценки ещё нет
-- (вносит один раз; дальше любые изменения — только преподаватель)
create policy grades_student_insert on grades for insert with check (
  is_own_student(student_id)
  and value in ('0', '1', '2', '3', '4', '5')
  and exists (
    select 1
    from tasks t
    join lessons l on l.id = t.lesson_id
    join attendance a on a.lesson_id = l.id and a.student_id = grades.student_id
    where t.id = task_id
      and t.student_editable
      and a.status = 'present'
  )
);

-- UPDATE и DELETE студенту недоступны (политик нет):
-- оценка вносится один раз, изменять её может только преподаватель.

-- ------------------------------------------------------------
-- 6. Права на схему studentgrades для ролей Supabase
-- ------------------------------------------------------------

grant all on all tables in schema studentgrades to anon, authenticated, service_role;
grant all on all sequences in schema studentgrades to anon, authenticated, service_role;
grant execute on all functions in schema studentgrades to anon, authenticated, service_role;

alter default privileges in schema studentgrades
  grant all on tables to anon, authenticated, service_role;
alter default privileges in schema studentgrades
  grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema studentgrades
  grant execute on functions to anon, authenticated, service_role;
