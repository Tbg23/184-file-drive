-- «Тогло Инээ Сур» засварлагч ангийн хавтас (tis-6 … tis-12)-ын НЭРИЙГ солино (2026-12-10).
-- Устгах, шинээр үүсгэх, өөр газар зөөхийг зөвшөөрөхгүй. Дахин ажиллуулахад аюулгүй.
drop policy if exists "tis editors rename grade folders" on folders;
create policy "tis editors rename grade folders" on folders for update
  using (is_tis_editor() and id like 'tis-%' and id <> 'tis-root')
  with check (is_tis_editor() and id like 'tis-%' and id <> 'tis-root' and parent_id = 'tis-root');
