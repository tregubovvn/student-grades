-- Миграция для уже развёрнутого проекта:
-- 1) у каждой активности (tasks) появляется уникальный 3-значный код;
-- 2) студент может вносить оценку только за сегодняшнюю дату (current_date).
--
-- Выполнить один раз в Supabase Dashboard → SQL Editor.

-- 1. Уникальный 3-значный код активности
alter table tasks add column if not exists code text;

create or replace function tasks_assign_code() returns trigger
language plpgsql security definer set search_path = public as $$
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

drop trigger if exists tasks_assign_code on tasks;
create trigger tasks_assign_code
before insert on tasks
for each row execute function tasks_assign_code();

-- Заполнить коды у существующих активностей
do $$
declare
  r record;
  candidate text;
begin
  for r in select id from tasks where code is null or code = '' loop
    loop
      candidate := lpad((floor(random() * 1000))::int::text, 3, '0');
      exit when not exists (select 1 from tasks where code = candidate);
    end loop;
    update tasks set code = candidate where id = r.id;
  end loop;
end $$;

alter table tasks alter column code set not null;
alter table tasks add constraint tasks_code_uq unique (code);
alter table tasks add constraint tasks_code_fmt check (code ~ '^[0-9]{3}$');

-- 2. Студент может вносить оценку только за сегодняшнюю дату
drop policy if exists grades_student_insert on grades;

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
      and l.date = current_date
  )
);
