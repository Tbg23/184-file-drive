-- Сайтын хандалтын статистик (2026-12-08).
-- Багш «Тогло Инээ Сур», «Дүрэм, журам» (QR), «Хичээлийн жилийн хуанли» руу орох,
-- QR татах бүрийг site_views-д бүртгэнэ. Нэвтрэлтийг checkins хүснэгтээс тоолно.
-- Бүртгэл хэсгийн график site_usage_stats()-аар нэгтгэсэн тоог авна.

create table if not exists site_views (
  id bigint generated always as identity primary key,
  teacher_id text references teachers(id) on delete set null,
  teacher_name text,
  device text,
  kind text not null check (kind in ('tis','qr','calendar','qr_dl')),
  item text,
  viewed_at timestamptz not null default now()
);
create index if not exists site_views_at_idx on site_views (viewed_at);
alter table site_views enable row level security;
drop policy if exists "authenticated read site_views" on site_views;
create policy "authenticated read site_views" on site_views for select
  using (auth.role() = 'authenticated');

-- Багш (anon) зөвхөн энэ функцээр бичнэ. Нэг төхөөрөмж нэг хэсгийг 10 минутын
-- дотор дахин нээвэл давхар тоолохгүй.
create or replace function log_site_view(p_name text, p_group text, p_device text, p_kind text, p_item text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare tid text; nm text := nullif(left(trim(coalesce(p_name,'')), 120), '');
        dev text := nullif(left(coalesce(p_device,''), 64), '');
        it text := nullif(left(coalesce(p_item,''), 200), '');
begin
  if p_kind not in ('tis','qr','calendar','qr_dl') then return; end if;
  if exists (select 1 from site_views
             where kind = p_kind and item is not distinct from it
               and coalesce(device,'') = coalesce(dev,'') and coalesce(teacher_name,'') = coalesce(nm,'')
               and viewed_at > now() - interval '10 minutes') then return; end if;
  if nm is not null then
    select id into tid from teachers where name = nm and (p_group is null or group_id = p_group) limit 1;
  end if;
  insert into site_views (teacher_id, teacher_name, device, kind, item) values (tid, nm, dev, p_kind, it);
end;
$$;
grant execute on function log_site_view(text, text, text, text, text) to anon, authenticated;

-- Админд: сүүлийн p_days өдрийн нэгтгэл (Улаанбаатарын цагаар өдөрлөнө).
-- p_group: мэргэжлийн хөгжлийн бүлгийн id (null = бүх бүлэг, '__none__' = бүлэггүй).
-- 'groups' нь бүлгүүдийн харьцуулалт (шүүлтгүй), 'members' нь сонгосон бүлгийн бүх багш.
drop function if exists site_usage_stats(int);
create or replace function site_usage_stats(p_days int default 7, p_group text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare d0 date; res jsonb; n int := greatest(1, least(coalesce(p_days,7), 120));
        -- Хандалт бүртгэж эхэлсэн мөч. Үүнээс өмнөх нэвтрэлтийг QR (Дүрэм, журам) болон
        -- хуанлитай танилцсан гэж тооцно. «Тогло Инээ Сур»-ыг зөвхөн бодит орсноор тоолно.
        cut timestamptz := '2026-12-08 06:07:00+00';
        g text := nullif(p_group, '');
begin
  if auth.role() <> 'authenticated' then raise exception 'Эрхгүй'; end if;
  -- p_days <= 0 бол «Бүх хугацаа»: анхны нэвтрэлтээс өнөөдөр хүртэл.
  if coalesce(p_days,7) <= 0 then
    select least(400, greatest(1, (now() at time zone 'Asia/Ulaanbaatar')::date
             - coalesce(min((checked_in_at at time zone 'Asia/Ulaanbaatar')::date), (now() at time zone 'Asia/Ulaanbaatar')::date) + 1))
      into n from checkins;
  end if;
  d0 := (now() at time zone 'Asia/Ulaanbaatar')::date - (n - 1);
  with days as (select generate_series(d0, d0 + (n - 1), interval '1 day')::date d),
  ca as (select (k.checked_in_at at time zone 'Asia/Ulaanbaatar')::date d, k.teacher_id, k.teacher_name, k.checked_in_at,
                coalesce(t.group_id, '__none__') grp
         from checkins k left join teachers t on t.id = k.teacher_id
         where k.checked_in_at >= (d0::timestamp at time zone 'Asia/Ulaanbaatar')),
  va as (select (sv.viewed_at at time zone 'Asia/Ulaanbaatar')::date d, sv.kind, sv.item, sv.teacher_id,
                case when sv.teacher_id is null then null else coalesce(t.group_id, '__none__') end grp
         from site_views sv left join teachers t on t.id = sv.teacher_id
         where sv.viewed_at >= (d0::timestamp at time zone 'Asia/Ulaanbaatar')
         union all
         select ca.d, k.kind, null, ca.teacher_id, ca.grp from ca cross join (values ('qr'),('calendar')) k(kind)
         where ca.checked_in_at < cut),
  tg as (select id, coalesce(group_id, '__none__') grp from teachers),
  c as (select * from ca where g is null or grp = g),
  v as (select * from va where g is null or grp = g)
  select jsonb_build_object(
    'from', d0,
    'days', (select jsonb_agg(jsonb_build_object(
               'd', days.d,
               'logins', (select count(*) from c where c.d = days.d),
               'teachers', (select count(distinct teacher_id) from c where c.d = days.d),
               'tis', (select count(*) from v where v.d = days.d and kind = 'tis'),
               'qr', (select count(*) from v where v.d = days.d and kind in ('qr','qr_dl')),
               'calendar', (select count(*) from v where v.d = days.d and kind = 'calendar')) order by days.d) from days),
    'totals', jsonb_build_object(
               'logins', (select count(*) from c),
               'teachers', (select count(distinct teacher_id) from c),
               'all_teachers', (select count(*) from tg where g is null or grp = g),
               'tis', (select count(*) from v where kind = 'tis'),
               'qr', (select count(*) from v where kind in ('qr','qr_dl')),
               'calendar', (select count(*) from v where kind = 'calendar')),
    'groups', coalesce((select jsonb_agg(x order by x.name) from (
               select gr.id, gr.name,
                 (select count(*) from tg where tg.grp = gr.id) total,
                 (select count(distinct teacher_id) from ca where ca.grp = gr.id) teachers,
                 (select count(*) from ca where ca.grp = gr.id) logins,
                 (select count(*) from va where va.grp = gr.id and kind = 'tis') tis,
                 (select count(*) from va where va.grp = gr.id and kind in ('qr','qr_dl')) qr,
                 (select count(*) from va where va.grp = gr.id and kind = 'calendar') calendar
               from (select id, name from dev_groups
                     union all select '__none__', 'Бүлэггүй' where exists (select 1 from tg where grp = '__none__')) gr) x), '[]'::jsonb),
    'members', case when g is null then null else coalesce((select jsonb_agg(m order by m.n desc, m.name) from (
               select t.name, (select count(*) from c where c.teacher_id = t.id) n,
                      (select max(checked_in_at) from checkins k where k.teacher_id = t.id) last
               from teachers t where coalesce(t.group_id, '__none__') = g) m), '[]'::jsonb) end,
    'top_teachers', coalesce((select jsonb_agg(t) from (
               select teacher_name name, count(*) n, max(checked_in_at) last
               from c group by teacher_id, teacher_name order by count(*) desc, max(checked_in_at) desc limit 10) t), '[]'::jsonb),
    'tis_items', coalesce((select jsonb_agg(t) from (
               select coalesce(item,'Тогло Инээ Сур') item, count(*) n from v where kind = 'tis'
               group by 1 order by 2 desc limit 10) t), '[]'::jsonb),
    'qr_items', coalesce((select jsonb_agg(t) from (
               select item, count(*) n from v where kind = 'qr_dl' and item is not null
               group by 1 order by 2 desc limit 10) t), '[]'::jsonb)
  ) into res;
  return res;
end;
$$;
grant execute on function site_usage_stats(int, text) to authenticated;

-- Сарын статистик (дугуй диаграмд): p_month = тухайн сарын аль нэг өдөр, p_group = бүлгийн шүүлт.
-- by_group нь бүлгийн шүүлтгүй (бүх сургуулийн нэвтрэлт бүлгээр), бусад нь шүүлттэй.
create or replace function site_month_stats(p_month date default null, p_group text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare m0 date; m1 date; res jsonb; g text := nullif(p_group, '');
        cut timestamptz := '2026-12-08 06:07:00+00';
        tz text := 'Asia/Ulaanbaatar';
begin
  if auth.role() <> 'authenticated' then raise exception 'Эрхгүй'; end if;
  m0 := date_trunc('month', coalesce(p_month, (now() at time zone tz)::date))::date;
  m1 := (m0 + interval '1 month')::date;
  with ca as (select (k.checked_in_at at time zone tz)::date d, k.teacher_id, k.checked_in_at, coalesce(t.group_id, '__none__') grp
              from checkins k left join teachers t on t.id = k.teacher_id),
  cm as (select * from ca where d >= m0 and d < m1),
  c as (select * from cm where g is null or grp = g),
  vm as (select sv.kind, case when sv.teacher_id is null then null else coalesce(t.group_id, '__none__') end grp
         from site_views sv left join teachers t on t.id = sv.teacher_id
         where (sv.viewed_at at time zone tz)::date >= m0 and (sv.viewed_at at time zone tz)::date < m1
         union all
         select k.kind, cm.grp from cm cross join (values ('qr'),('calendar')) k(kind) where cm.checked_in_at < cut),
  v as (select * from vm where g is null or grp = g),
  tg as (select id, coalesce(group_id, '__none__') grp from teachers)
  select jsonb_build_object(
    'month', m0,
    'months', coalesce((select jsonb_agg(x order by x.m) from (
                select date_trunc('month', d)::date m, count(*) logins, count(distinct teacher_id) teachers
                from ca where g is null or grp = g group by 1) x), '[]'::jsonb),
    'by_group', coalesce((select jsonb_agg(x order by x.name) from (
                select gr.id, gr.name, (select count(*) from cm where cm.grp = gr.id) logins
                from (select id, name from dev_groups
                      union all select '__none__', 'Бүлэггүй' where exists (select 1 from tg where grp = '__none__')) gr) x), '[]'::jsonb),
    'logins', (select count(*) from c),
    'teachers', (select count(distinct teacher_id) from c),
    'all_teachers', (select count(*) from tg where g is null or grp = g),
    'qr', (select count(*) from v where kind in ('qr','qr_dl')),
    'calendar', (select count(*) from v where kind = 'calendar'),
    'tis', (select count(*) from v where kind = 'tis')
  ) into res;
  return res;
end;
$$;
grant execute on function site_month_stats(date, text) to authenticated;
