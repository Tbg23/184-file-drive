-- «Зөвхөн статистик харна» эрх (2026-12-08)
-- admin_permissions.only_stats = true бол тухайн имэйлээр нэвтэрсэн хүн Бүртгэл хэсгийн
-- статистик, графикийг л харна. Юу ч өөрчилж чадахгүй: бичих бүх эрх is_full_admin()-аар
-- дамждаг тул статистик харагчийг тэндээс хасна. Дахин ажиллуулахад аюулгүй.

alter table admin_permissions add column if not exists only_stats boolean not null default false;

create or replace function is_stats_viewer()
returns boolean language sql stable security definer set search_path = public as $$
  select auth.role() = 'authenticated' and exists (
    select 1 from admin_permissions
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')) and only_stats
  );
$$;
grant execute on function is_stats_viewer() to anon, authenticated;

create or replace function is_full_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select auth.role() = 'authenticated' and not is_tis_editor() and not is_stats_viewer();
$$;

-- Статистик харагч нэвтрэлтийн түүхийг (checkins) зөвхөн уншина.
drop policy if exists "stats viewers read checkins" on checkins;
create policy "stats viewers read checkins" on checkins for select using (is_stats_viewer());
