-- «SPARK аргачлал» засварлагч (2026-12-13)
-- admin_permissions.only_spark = true бол тухайн имэйлээр нэвтэрсэн хүн зөвхөн
-- «SPARK аргачлал» (spark-root) доторх фолдер, файлыг үүсгэж / засаж / устгана.
-- Supabase → SQL Editor дотор бүхлээр нь ажиллуулна. Дахин ажиллуулахад аюулгүй.

alter table admin_permissions add column if not exists only_spark boolean not null default false;

create or replace function is_spark_editor()
returns boolean language sql stable security definer set search_path = public as $$
  select auth.role() = 'authenticated' and exists (
    select 1 from admin_permissions
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')) and only_spark
  );
$$;

-- Бүтэн админ: нэвтэрсэн, ТИС, статистик харагч, SPARK засварлагч аль нь ч биш
create or replace function is_full_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select auth.role() = 'authenticated' and not is_tis_editor() and not is_stats_viewer() and not is_spark_editor();
$$;

create or replace function in_spark(p_folder text)
returns boolean language sql stable security definer set search_path = public as $$
  with recursive up(id, parent_id, depth) as (
    select id, parent_id, 0 from folders where id = p_folder
    union all
    select f.id, f.parent_id, u.depth + 1 from folders f join up u on f.id = u.parent_id where u.depth < 50
  )
  select exists (select 1 from up where id = 'spark-root');
$$;

grant execute on function is_spark_editor() to anon, authenticated;
grant execute on function is_full_admin() to anon, authenticated;
grant execute on function in_spark(text) to anon, authenticated;

-- Фолдер: spark-root өөрийг нь биш, доторх фолдеруудыг
drop policy if exists "spark editors write folders" on folders;
create policy "spark editors write folders" on folders for all
  using (is_spark_editor() and id <> 'spark-root' and in_spark(id))
  with check (is_spark_editor() and id <> 'spark-root' and in_spark(parent_id));

-- Файл
drop policy if exists "spark editors write files" on files;
create policy "spark editors write files" on files for all
  using (is_spark_editor() and in_spark(folder_id))
  with check (is_spark_editor() and in_spark(folder_id));

-- Storage: засварлагч зөвхөн spark/ хавтаст
drop policy if exists "spark editors write storage" on storage.objects;
drop policy if exists "spark editors update storage" on storage.objects;
drop policy if exists "spark editors delete storage" on storage.objects;
create policy "spark editors write storage" on storage.objects for insert
  with check (bucket_id = 'files' and is_spark_editor() and name like 'spark/%');
create policy "spark editors update storage" on storage.objects for update
  using (bucket_id = 'files' and is_spark_editor() and name like 'spark/%');
create policy "spark editors delete storage" on storage.objects for delete
  using (bucket_id = 'files' and is_spark_editor() and name like 'spark/%');
