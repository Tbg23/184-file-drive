-- «Тогло Инээ Сур» засварлагч (2026-11-29)
-- admin_permissions.only_tis = true бол тухайн имэйлээр нэвтэрсэн хүн зөвхөн
-- «Тогло Инээ Сур» (tis-root) доторх фолдер, файлыг үүсгэж / засаж / устгана.
-- Бусад бүх хүснэгтэд бичих эрхийг «бүтэн админ»-аар (is_full_admin) хязгаарлана.
-- Supabase → SQL Editor дотор бүхлээр нь ажиллуулна. Дахин ажиллуулахад аюулгүй.

alter table admin_permissions add column if not exists only_tis boolean not null default false;

create or replace function is_tis_editor()
returns boolean language sql stable security definer set search_path = public as $$
  select auth.role() = 'authenticated' and exists (
    select 1 from admin_permissions
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')) and only_tis
  );
$$;

create or replace function is_full_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select auth.role() = 'authenticated' and not is_tis_editor();
$$;

-- Фолдер «Тогло Инээ Сур» (tis-root) дотор байгаа эсэх (дээш нь мөшгөнө)
create or replace function in_tis(p_folder text)
returns boolean language sql stable security definer set search_path = public as $$
  with recursive up(id, parent_id, depth) as (
    select id, parent_id, 0 from folders where id = p_folder
    union all
    select f.id, f.parent_id, u.depth + 1 from folders f join up u on f.id = u.parent_id where u.depth < 50
  )
  select exists (select 1 from up where id = 'tis-root');
$$;

grant execute on function is_tis_editor() to anon, authenticated;
grant execute on function is_full_admin() to anon, authenticated;
grant execute on function in_tis(text) to anon, authenticated;

-- Фолдер: бүтэн админ бүгдийг; засварлагч зөвхөн tis доторх (tis-6 гэх мэт тогтмол фолдероос бусад)
drop policy if exists "authenticated write folders" on folders;
drop policy if exists "full admins write folders" on folders;
drop policy if exists "tis editors write folders" on folders;
create policy "full admins write folders" on folders for all
  using (is_full_admin()) with check (is_full_admin());
create policy "tis editors write folders" on folders for all
  using (is_tis_editor() and id not like 'tis-%' and in_tis(id))
  with check (is_tis_editor() and id not like 'tis-%' and in_tis(parent_id));

-- Файл
drop policy if exists "authenticated write files" on files;
drop policy if exists "full admins write files" on files;
drop policy if exists "tis editors write files" on files;
create policy "full admins write files" on files for all
  using (is_full_admin()) with check (is_full_admin());
create policy "tis editors write files" on files for all
  using (is_tis_editor() and in_tis(folder_id))
  with check (is_tis_editor() and in_tis(folder_id));

-- Storage: засварлагч зөвхөн tis/ хавтаст
drop policy if exists "authenticated write storage" on storage.objects;
drop policy if exists "authenticated update storage" on storage.objects;
drop policy if exists "authenticated delete storage" on storage.objects;
create policy "authenticated write storage" on storage.objects for insert
  with check (bucket_id = 'files' and (is_full_admin() or (is_tis_editor() and name like 'tis/%')));
create policy "authenticated update storage" on storage.objects for update
  using (bucket_id = 'files' and (is_full_admin() or (is_tis_editor() and name like 'tis/%')));
create policy "authenticated delete storage" on storage.objects for delete
  using (bucket_id = 'files' and (is_full_admin() or (is_tis_editor() and name like 'tis/%')));

-- Бусад хүснэгт: зөвхөн бүтэн админ бичнэ
drop policy if exists "authenticated manage qr_categories" on qr_categories;
create policy "authenticated manage qr_categories" on qr_categories for all using (is_full_admin()) with check (is_full_admin());
drop policy if exists "authenticated write qr_items" on qr_items;
create policy "authenticated write qr_items" on qr_items for all using (is_full_admin()) with check (is_full_admin());
drop policy if exists "authenticated write calendar_state" on calendar_state;
create policy "authenticated write calendar_state" on calendar_state for all using (is_full_admin()) with check (is_full_admin());
drop policy if exists "authenticated write qr_schedule" on qr_schedule;
create policy "authenticated write qr_schedule" on qr_schedule for all using (is_full_admin()) with check (is_full_admin());
drop policy if exists "authenticated manage dev_groups" on dev_groups;
create policy "authenticated manage dev_groups" on dev_groups for all using (is_full_admin()) with check (is_full_admin());
drop policy if exists "authenticated manage teachers" on teachers;
create policy "authenticated manage teachers" on teachers for all using (is_full_admin()) with check (is_full_admin());
drop policy if exists "authenticated manage site_settings" on site_settings;
create policy "authenticated manage site_settings" on site_settings for all using (is_full_admin()) with check (is_full_admin());
drop policy if exists "authenticated read checkins" on checkins;
create policy "authenticated read checkins" on checkins for select using (is_full_admin());
drop policy if exists "authenticated manage late_arrivals" on late_arrivals;
create policy "authenticated manage late_arrivals" on late_arrivals for all using (is_full_admin()) with check (is_full_admin());
drop policy if exists "authenticated manage school_students" on school_students;
create policy "authenticated manage school_students" on school_students for all using (is_full_admin()) with check (is_full_admin());
drop policy if exists "authenticated manage mood_entries" on mood_entries;
create policy "authenticated manage mood_entries" on mood_entries for all using (is_full_admin()) with check (is_full_admin());

-- Эрхийн жагсаалт: бүтэн админ бүгдийг, бусад нь зөвхөн өөрийн мөрийг уншина
drop policy if exists "authenticated read admin_permissions" on admin_permissions;
create policy "authenticated read admin_permissions" on admin_permissions for select
  using (is_full_admin() or lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')));

-- Ирц, сэтгэл мэдрэмжийн RPC: засварлагч админ эрхээр орохгүй
create or replace function staff_ok(code_input text)
returns boolean language sql stable security definer set search_path = public as $$
  select is_full_admin() or attendance_code_ok(code_input);
$$;
revoke all on function staff_ok(text) from public, anon, authenticated;

create or replace function late_delete(code_input text, p_id bigint, p_by text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if is_full_admin() then
    delete from late_arrivals where id = p_id;
    return found;
  end if;
  if not attendance_code_ok(code_input) then raise exception 'Нэвтрэх код буруу байна'; end if;
  delete from late_arrivals where id = p_id and recorded_by = trim(coalesce(p_by, ''));
  return found;
end;
$$;

-- Шалгах: доорх жагсаалтад "auth.role() = 'authenticated'" гэсэн бичих дүрэм үлдсэн эсэх
select tablename, policyname, cmd, qual, with_check from pg_policies
where schemaname in ('public', 'storage')
  and (coalesce(qual, '') || coalesce(with_check, '')) like '%auth.role()%'
order by tablename, policyname;
