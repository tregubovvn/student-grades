-- Миграция для уже развёрнутого проекта:
-- код входа студента становится 3-символьным (A–Z, 2–9 без похожих 0/O/1/I/L),
-- существующие коды перегенерируются с проверкой уникальности.
--
-- Выполнить один раз в Supabase Dashboard → SQL Editor.

-- 1. Убираем старый 8-символьный default
alter table students alter column access_code drop default;

-- 2. Триггер генерации 3-символьного кода при добавлении студента
create or replace function students_assign_code() returns trigger
language plpgsql security definer set search_path = public as $$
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

drop trigger if exists students_assign_code on students;
create trigger students_assign_code
before insert on students
for each row execute function students_assign_code();

-- 3. Перегенерировать коды у существующих студентов
do $$
declare
  alphabet constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  r record;
  candidate text;
begin
  for r in select id from students loop
    loop
      candidate :=
        substr(alphabet, (floor(random() * length(alphabet)) + 1)::int, 1) ||
        substr(alphabet, (floor(random() * length(alphabet)) + 1)::int, 1) ||
        substr(alphabet, (floor(random() * length(alphabet)) + 1)::int, 1);
      exit when not exists (select 1 from students where access_code = candidate);
    end loop;
    update students set access_code = candidate where id = r.id;
  end loop;
end $$;

-- 4. Перегенерация кода преподавателем: тоже 3 символа
create or replace function regenerate_student_code(p_student_id uuid)
returns text
language plpgsql security definer set search_path = public as $$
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
