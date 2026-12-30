-- Миграция для уже развёрнутого проекта:
-- «режим Активно» для активностей: студент может ввести оценку один раз
-- для любой даты, если активность включена (tasks.student_editable = true)
-- и студент отмечен присутствующим. Привязка к сегодняшней дате убрана.
--
-- Выполнить один раз в Supabase Dashboard → SQL Editor.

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
  )
);
