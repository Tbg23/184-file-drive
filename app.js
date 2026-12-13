import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";
import { initExtras, renderLate, renderMood } from "./extras.js";

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
initExtras({ supabase, getSession: ()=> session, showToast: (m,e)=> showToast(m,e), escapeHtml: s=> escapeHtml(s) });
const BUCKET = "files";

let folders = [];
let files = [];
let qrItems = [];
let qrCategories = [];
let qrCategoryFilter = ""; // "" = all
let qrSchedule = null;
let calState = null;
let calViewMode = "months"; // "months" | "quarters"
let groups = [];
let teachers = [];
let checkins = [];
let session = null;
// Granular admin permissions (email-keyed, see admin_permissions table). No
// row for the current admin's email = unrestricted (full access, backward
// compatible with the original single-admin design).
let perms = { viewStats:false, manageQrOrder:false, manageFiles:false, manageRegistry:false, unrestricted:false, onlyTis:false, onlyStats:false, onlySpark:false };
// Бүтэн админ: нэвтэрсэн бөгөөд «зөвхөн Тогло Инээ Сур» засварлагч биш.
// «Зөвхөн статистик харна» эрхтэй хүн юу ч засахгүй, зөвхөн Бүртгэл хэсгийн статистикийг харна.
function fullAdmin(){ return !!session && !perms.onlyTis && !perms.onlyStats && !perms.onlySpark; }
function canSeeRegistry(){ return fullAdmin() || (!!session && perms.onlyStats); }
// Файлыг засах (нэр солих, солих, устгах) эрхтэй эсэх: бүтэн админ эсвэл «Тогло Инээ Сур» доторх файл.
function canEditFile(f){ return !!session && !!f && (fullAdmin() || (perms.onlyTis && !!tisChainOf(f.folder_id)) || (perms.onlySpark && !!sparkChainOf(f.folder_id))); }
function canMoveFile(f){ return canEditFile(f) && (perms.manageFiles || !!tisChainOf(f.folder_id) || !!sparkChainOf(f.folder_id)); }
let allPermRows = [];
let currentPermEmail = null;

const MN_MONTHS = ["1-Р САР","2-Р САР","3-Р САР","4-Р САР","5-Р САР","6-Р САР","7-Р САР","8-Р САР","9-Р САР","10-Р САР","11-Р САР","12-Р САР"];
const MN_DAYS = ["ДА","МЯ","ЛХ","ПҮ","БА","БЯ","НЯ"];
const CAL_MONTH_MASCOTS = Array.from({length:12}, (_,i)=> `./assets/calendar/month-mascot-${String(i+1).padStart(2,"0")}.png`);

const TYPE_META = {
  doc:{bg:"#2B579A",label:"W"}, docx:{bg:"#2B579A",label:"W"},
  xls:{bg:"#1D6F42",label:"X"}, xlsx:{bg:"#1D6F42",label:"X"},
  ppt:{bg:"#D24726",label:"P"}, pptx:{bg:"#D24726",label:"P"},
  pdf:{bg:"#B3261E",label:"PDF"},
  png:{bg:"#7C4DFF",label:"IMG"}, jpg:{bg:"#7C4DFF",label:"IMG"}, jpeg:{bg:"#7C4DFF",label:"IMG"},
  gif:{bg:"#7C4DFF",label:"IMG"}, webp:{bg:"#7C4DFF",label:"IMG"}, svg:{bg:"#7C4DFF",label:"IMG"},
  drawio:{bg:"#F08705",label:"⬡"},
  txt:{bg:"#546E7A",label:"TXT"}, md:{bg:"#546E7A",label:"MD"}
};
function typeMeta(ext){ return TYPE_META[ext] || {bg:"#8A8578",label:(ext||"?").slice(0,3).toUpperCase()}; }
function extOf(name){ const m=/\.([a-z0-9]+)$/i.exec(name||""); return m ? m[1].toLowerCase() : ""; }
function mimeFor(ext){
  const map={png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",gif:"image/gif",webp:"image/webp",svg:"image/svg+xml",
    pdf:"application/pdf",
    doc:"application/msword", docx:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xls:"application/vnd.ms-excel", xlsx:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ppt:"application/vnd.ms-powerpoint", pptx:"application/vnd.openxmlformats-officedocument.presentationml.presentation",
    drawio:"application/xml", txt:"text/plain", md:"text/markdown"};
  return map[ext] || "application/octet-stream";
}
function fmtSize(b){
  if(b==null) return "—";
  if(b<1024) return b+" B";
  if(b<1024*1024) return (b/1024).toFixed(1)+" KB";
  return (b/1024/1024).toFixed(1)+" MB";
}
function fmtDate(iso){
  try{ return new Date(iso).toLocaleDateString("mn-MN",{year:"numeric",month:"short",day:"numeric"}); }
  catch(e){ return iso || ""; }
}
function fmtDateTime(iso){
  try{ return new Date(iso).toLocaleString("mn-MN",{year:"numeric",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}); }
  catch(e){ return iso || ""; }
}
function uid(){ return crypto.randomUUID(); }
function escapeHtml(s){ return (s||"").replace(/[&<>"']/g, c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function publicUrlFor(path){ return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl; }

/* ---------------- toast ---------------- */
function showToast(msg, isError){
  let t = document.getElementById("toast");
  if(!t){ t = document.createElement("div"); t.id="toast"; document.body.appendChild(t); }
  t.textContent = msg;
  t.className = "toast" + (isError ? " toast-error" : "");
  t.style.display = "block";
  clearTimeout(t._timer);
  t._timer = setTimeout(()=>{ t.style.display="none"; }, 8000);
}

/* ---------------- data ---------------- */
// Сүлжээ түр тасарвал (Failed to fetch) хэдэн секундын дараа дахин уншина.
const retryTimers = {};
function retryLater(name, fn, ms = 4000){
  if(retryTimers[name]) return;
  retryTimers[name] = setTimeout(()=>{ retryTimers[name] = null; fn(); }, ms);
}
async function loadData(){
  const [{ data: f1, error: e1 }, { data: f2, error: e2 }] = await Promise.all([
    supabase.from("folders").select("*").order("position", { ascending:true }),
    supabase.from("files").select("*").order("added_at", { ascending:false }),
  ]);
  if(e1 || e2) { retryLater("data", loadData); return; }
  folders = f1 || [];
  files = f2 || [];
  dataLoaded = true;
  render();
}
async function loadQrItems(){
  const { data, error } = await supabase.from("qr_items").select("*").order("position", { ascending:true });
  if(error){ showToast("QR ачаалахад алдаа: " + error.message, true); return; }
  qrItems = data || [];
  render();
}
async function loadQrCategories(){
  const { data, error } = await supabase.from("qr_categories").select("*").order("position", { ascending:true });
  if(error){ showToast("Ангилал ачаалахад алдаа: " + error.message, true); return; }
  qrCategories = data || [];
  render();
}
async function loadQrSchedule(){
  const { data, error } = await supabase.from("qr_schedule").select("*").eq("id","main").maybeSingle();
  if(error){ showToast("Хуваарь ачаалахад алдаа: " + error.message, true); return; }
  qrSchedule = data || null;
  render();
}
async function loadCalendarState(){
  const { data, error } = await supabase.from("calendar_state").select("*").eq("id","main").maybeSingle();
  if(error){ showToast("Хуанли ачаалахад алдаа: " + error.message, true); return; }
  if(data){
    calState = { startYear: data.start_year, categories: data.categories, events: data.events };
    render();
    return;
  }
  if(fullAdmin()){ await seedCalendarState(); }
  render();
}
// Анхны ангилал/бичлэгүүдийг эх HTML-ээс задалсан статик JSON-оос уншиж,
// хүснэгт хоосон үед (зөвхөн 1 удаа) админ орж ирэхэд нь автоматаар бөглөнө —
// хэт урт SQL мөр гараар хуулахад тасардаг асуудлаас зайлсхийсэн.
async function seedCalendarState(){
  try{
    const seed = await (await fetch("./assets/calendar/seed-state.json")).json();
    calState = seed;
    const { error } = await supabase.from("calendar_state").insert({
      id: "main", start_year: seed.startYear, categories: seed.categories, events: seed.events,
    });
    if(error){ showToast("Хуанли эхлүүлэхэд алдаа: " + error.message, true); }
  }catch(e){ showToast("Хуанли эхлүүлэхэд алдаа: " + e.message, true); }
}
async function saveCalendarState(){
  const note = document.getElementById("cal-save-note");
  note.hidden = false;
  note.textContent = "Хадгалж байна…";
  const { error } = await supabase.from("calendar_state").update({
    start_year: calState.startYear, categories: calState.categories, events: calState.events,
    updated_at: new Date().toISOString(),
  }).eq("id","main");
  if(error){ note.textContent = "Алдаа гарлаа"; showToast("Хуанли хадгалахад алдаа: " + error.message, true); return; }
  note.textContent = "Хадгалагдсан";
}
function folderById(id){ return folders.find(x=>x.id===id); }
function childFolders(id){ return folders.filter(x=>x.parent_id===id); }
function filesIn(id){ return files.filter(x=>x.folder_id===id); }
function fileById(id){ return files.find(x=>x.id===id); }
function qrItemById(id){ return qrItems.find(x=>x.id===id); }
function breadcrumbChain(id){
  const chain=[]; let cur=folderById(id);
  while(cur){ chain.unshift(cur); cur = cur.parent_id ? folderById(cur.parent_id) : null; }
  return chain;
}
function topFolders(){ return childFolders("root"); }

/* ---------------- Тогло Инээ Сур: 6–12-р ангийн 7 хоног бүрийн заавар ----------------
   Энгийн фолдерын бүтэц ашиглана: «tis-root» (parent_id = null тул Нүүр, хажуугийн
   фолдерын жагсаалтад харагдахгүй) → «tis-6» … «tis-12» анги → админ 7 хоног бүрийн
   фолдер үүсгэж файл оруулна. Багш нар зөвхөн нээж үзнэ. */
const TIS_ROOT = "tis-root";
const TIS_GRADES = [6, 7, 8, 9, 10, 11, 12];
let tisProvisioning = false;
function isTisRoute(){ return location.hash === "#tis"; }
function tisChainOf(id){ const c = breadcrumbChain(id); return c.length && c[0].id === TIS_ROOT ? c : null; }
// Админ анх орход фолдерууд байхгүй бол автоматаар үүсгэнэ.
// Фолдерын жагсаалт ачаалагдаагүй үед «байхгүй» гэж андуурч дахин үүсгэхгүй.
let dataLoaded = false;
async function ensureTisFolders(){
  if(!fullAdmin() || tisProvisioning || !dataLoaded) return;
  const missing = [];
  if(!folderById(TIS_ROOT)) missing.push({ id: TIS_ROOT, name: "Тогло Инээ Сур", parent_id: null, position: 0 });
  // Ангийн хавтсыг зөвхөн анх (tis-root үүсэх үед) үүсгэнэ. Дараа нь админ устгавал дахин үүсгэхгүй.
  if(missing.length) TIS_GRADES.forEach((g, i)=>{ if(!folderById("tis-" + g)) missing.push({ id: "tis-" + g, name: g + "-р анги", parent_id: TIS_ROOT, position: i }); });
  if(!missing.length) return;
  tisProvisioning = true;
  const root = missing.filter(f=>f.id === TIS_ROOT), rest = missing.filter(f=>f.id !== TIS_ROOT);
  let err = null;
  if(root.length) ({ error: err } = await supabase.from("folders").insert(root));
  if(!err && rest.length) ({ error: err } = await supabase.from("folders").insert(rest));
  tisProvisioning = false;
  if(err){ showToast("«Тогло Инээ Сур» фолдер үүсгэхэд алдаа: " + err.message, true); return; }
  await loadData();
}
function renderTisBar(chain){
  const bar = document.getElementById("tis-bar");
  if(!chain){ bar.hidden = true; bar.innerHTML = ""; return; }
  const grades = childFolders(TIS_ROOT);
  const atRoot = chain.length === 1, cur = chain[1] && chain[1].id;
  // Ангийн хавтасны нэрийг бүтэн админ болон «Тогло Инээ Сур» засварлагч солино.
  const canRen = fullAdmin() || (!!session && perms.onlyTis);
  const count = (id)=>{ let n = filesIn(id).length; childFolders(id).forEach(c=>{ n += count(c.id); }); return n; };
  bar.hidden = false;
  bar.className = atRoot ? "tis-bar tis-big" : "tis-bar";
  bar.innerHTML = (atRoot ? `<p class="tis-lead">Ангиа сонгоно уу. Анги бүрт 7 хоног бүрийн заавар, файлууд байрлана.${session ? " <b>Админ:</b> ангиа сонгоод «Шинэ фолдер»-оор 7 хоногийн фолдер үүсгэж, файлаа оруулна." : ""}</p>` : "") +
    `<div class="tis-grades">${grades.map(g=>{ const n = count(g.id);
      return `<a href="#f=${encodeURIComponent(g.id)}" class="tis-grade${g.id === cur ? " on" : ""}"><b>${escapeHtml(g.name)}</b>${atRoot ? `<span>${n ? n + " файл" : "Файл алга"}</span>` : ""}${canRen ? `<span class="tis-acts"><button type="button" class="tis-ren" title="Нэр солих" data-tis-rename="${g.id}">✎</button>${`<button type="button" class="tis-ren tis-del" title="Устгах" data-tis-delete="${g.id}">✕</button>`}</span>` : ""}</a>`; }).join("")}</div>`;
  bar.querySelectorAll("[data-tis-rename]").forEach(b=>b.addEventListener("click", (e)=>{ e.preventDefault(); e.stopPropagation(); openRename("folder", b.dataset.tisRename); }));
  // 6–12-р ангийн үндсэн хавтсыг устгахгүй (сайт дахин үүсгэдэг); нэмэлт хавтсыг устгана.
  bar.querySelectorAll("[data-tis-delete]").forEach(b=>b.addEventListener("click", (e)=>{ e.preventDefault(); e.stopPropagation(); deleteFolder(b.dataset.tisDelete); }));
}

/* ---------------- SPARK аргачлал ----------------
   «spark-root» (parent_id = null тул Нүүрэнд харагдахгүй) дотор админ дурын фолдер
   үүсгэж, нэр сольж, устгаж, файл оруулна. Багш нар зөвхөн нээж үзнэ. */
const SPARK_ROOT = "spark-root";
let sparkProvisioning = false;
function isSparkRoute(){ return location.hash === "#spark"; }
// Зөвхөн «Нийгмийн ухааны МХБ»-ийн багш нар болон бүтэн админ харна.
const SPARK_GROUP_ID = "6f9e7293-f795-45fd-94b7-63754ec3da9c";
function canSeeSpark(){ return fullAdmin() || (!!session && perms.onlySpark) || localStorage.getItem("iso184_teacher_group") === SPARK_GROUP_ID; }
function sparkChainOf(id){ const c = breadcrumbChain(id); return c.length && c[0].id === SPARK_ROOT ? c : null; }
async function ensureSparkRoot(){
  if(!fullAdmin() || sparkProvisioning || !dataLoaded || folderById(SPARK_ROOT)) return;
  sparkProvisioning = true;
  const { error } = await supabase.from("folders").insert({ id: SPARK_ROOT, name: "SPARK аргачлал", parent_id: null, position: 0 });
  sparkProvisioning = false;
  if(error){ showToast("«SPARK аргачлал» фолдер үүсгэхэд алдаа: " + error.message, true); return; }
  await loadData();
}

/* ---------------- boot ---------------- */
async function boot(){
  const { data: { session: s } } = await supabase.auth.getSession();
  session = s;
  supabase.auth.onAuthStateChange((_evt, s2)=>{ session = s2; updateAdminUI(); });

  wireStaticEvents();

  // Skip the gate on a page refresh if the teacher unlock is still within its
  // window, or if this is an already-authenticated admin (their Supabase
  // session alone proves who they are — the 30-minute teacher timeout does
  // not apply to admins at all).
  const unlockedUntil = Number(localStorage.getItem("iso184_unlocked_until") || 0);
  if(session){
    showApp();
  } else if(unlockedUntil > Date.now()){
    scheduleTeacherAutoLogout(unlockedUntil - Date.now());
    showApp();
  }

  // Groups power the gate's group picker and are needed before any login
  // happens, so load them unconditionally — RLS allows public read (only
  // the shared code itself, checked inside log_teacher_checkin, stays
  // hidden). Teacher names also load unconditionally (Бүртгэл needs the
  // full list either way), even though the gate now takes the name as
  // free text rather than a dropdown.
  await Promise.all([loadGroups(), loadTeachers()]);
  renderGatePickers();

  await Promise.all([loadData(), loadQrItems(), loadQrCategories(), loadQrSchedule(), loadCalendarState()]);
  updateAdminUI();

  supabase
    .channel("public:drive-changes")
    .on("postgres_changes", { event:"*", schema:"public", table:"files" }, loadData)
    .on("postgres_changes", { event:"*", schema:"public", table:"folders" }, loadData)
    .on("postgres_changes", { event:"*", schema:"public", table:"qr_items" }, loadQrItems)
    .on("postgres_changes", { event:"*", schema:"public", table:"qr_categories" }, loadQrCategories)
    .on("postgres_changes", { event:"*", schema:"public", table:"qr_schedule" }, loadQrSchedule)
    .on("postgres_changes", { event:"*", schema:"public", table:"calendar_state" }, loadCalendarState)
    .on("postgres_changes", { event:"*", schema:"public", table:"dev_groups" }, loadGroups)
    .on("postgres_changes", { event:"*", schema:"public", table:"teachers" }, loadTeachers)
    .on("postgres_changes", { event:"*", schema:"public", table:"checkins" }, loadCheckins)
    .on("postgres_changes", { event:"*", schema:"public", table:"site_settings" }, loadGateCode)
    .on("postgres_changes", { event:"*", schema:"public", table:"admin_permissions" }, loadPermissions)
    .subscribe();

  window.addEventListener("hashchange", render);
}

const UNLOCK_DURATION_MS = 30 * 60 * 1000; // teacher gate unlock lasts 30 minutes (admins are exempt)
const ATT_UNLOCK_MS = 10 * 60 * 60 * 1000; // ирц бүртгэгч нэг ажлын өдөр нэвтэрсэн хэвээр байна

// Ирц бүртгэх горим: тусдаа кодоор орсон хүнд зөвхөн хоцролт/сэтгэл мэдрэмж нээгдэнэ
function isAttMode(){ return !session && localStorage.getItem("iso184_mode") === "attendance"; }
function showGateMode(mode){
  document.getElementById("gate-main").hidden = mode !== "main";
  document.getElementById("gate-att").hidden = mode !== "att";
  document.getElementById("gate-att-err").textContent = "";
}
async function tryAttendanceUnlock(){
  const name = document.getElementById("gate-att-name").value.trim();
  const code = document.getElementById("gate-att-code").value.trim();
  const errEl = document.getElementById("gate-att-err");
  if(!name){ errEl.textContent = "Нэрээ оруулна уу."; return; }
  if(!code){ errEl.textContent = "Ирцийн кодоо оруулна уу."; return; }
  const btn = document.getElementById("gate-att-btn");
  btn.disabled = true; errEl.textContent = "";
  const { data, error } = await supabase.rpc("attendance_login", { code_input: code });
  btn.disabled = false;
  if(error){ errEl.textContent = "Алдаа гарлаа: " + error.message; return; }
  if(!data){ errEl.textContent = "Ирцийн код буруу байна."; return; }
  localStorage.setItem("iso184_mode", "attendance");
  localStorage.setItem("iso184_att_code", code);
  localStorage.setItem("iso184_teacher_name", name);
  localStorage.setItem("iso184_unlocked_until", String(Date.now() + ATT_UNLOCK_MS));
  scheduleTeacherAutoLogout(ATT_UNLOCK_MS);
  location.hash = "#late";
  showApp();
}
let teacherLogoutTimer = null;
function scheduleTeacherAutoLogout(msFromNow){
  if(teacherLogoutTimer) clearTimeout(teacherLogoutTimer);
  teacherLogoutTimer = setTimeout(()=>{ if(!session) teacherLogout(); }, Math.max(msFromNow, 0));
}
function teacherLogout(){
  localStorage.removeItem("iso184_unlocked_until");
  localStorage.removeItem("iso184_att_code");
  localStorage.removeItem("iso184_teacher_name");
  localStorage.removeItem("iso184_teacher_group");
  localStorage.removeItem("iso184_mode");
  document.body.classList.remove("att-mode");
  showGateMode("main");
  document.getElementById("late-view").dataset.shown = "";
  document.getElementById("mood-view").dataset.shown = "";
  if(teacherLogoutTimer){ clearTimeout(teacherLogoutTimer); teacherLogoutTimer = null; }
  document.getElementById("app").classList.remove("show");
  document.getElementById("gate").style.display = "";
  document.getElementById("gate-group-select").value = "";
  document.getElementById("gate-name-input").value = "";
  document.getElementById("gate-input").value = "";
  document.getElementById("gate-err").textContent = "";
}

// One shared code (set by admin in "Бүртгэл") unlocks the site; the visitor
// also picks their group + name so a valid login still logs a checkin row
// attributing who came in and when.
async function tryUnlock(){
  const groupId = document.getElementById("gate-group-select").value;
  const name = document.getElementById("gate-name-input").value.trim();
  const code = document.getElementById("gate-input").value.trim();
  const errEl = document.getElementById("gate-err");
  if(!groupId){ errEl.textContent = "Бүлгээ сонгоно уу."; return; }
  if(!name){ errEl.textContent = "Нэрээ оруулна уу."; return; }
  if(!code){ errEl.textContent = "Кодоо оруулна уу."; return; }
  const btn = document.getElementById("gate-btn");
  btn.disabled = true;
  errEl.textContent = "";
  const { data, error } = await supabase.rpc("log_teacher_checkin", { name_input: name, group_input: groupId, code_input: code });
  btn.disabled = false;
  if(error){ errEl.textContent = "Алдаа гарлаа: " + error.message; return; }
  if(!data){ errEl.textContent = "Бүлэг, нэр эсвэл код буруу байна. Дахин оролдоно уу."; return; }
  localStorage.setItem("iso184_unlocked_until", String(Date.now() + UNLOCK_DURATION_MS));
  localStorage.setItem("iso184_teacher_name", name);
  localStorage.setItem("iso184_teacher_group", groupId);
  localStorage.removeItem("iso184_mode");
  localStorage.removeItem("iso184_att_code");
  scheduleTeacherAutoLogout(UNLOCK_DURATION_MS);
  showApp();
}
function showApp(){
  document.getElementById("gate").style.display = "none";
  document.getElementById("app").classList.add("show");
  applyModeUI();
  if(isAttMode()){ if(!isLateRoute() && !isMoodRoute()) location.hash = "#late"; }
  else if(!location.hash) location.hash = "#f=root";
  renderSidebar();
  render();
}

/* ---------------- хандалтын бүртгэл ----------------
   Багш «Тогло Инээ Сур», QR, хуанли руу ороход site_views-д нэг мөр нэмнэ
   (админ, ирц бүртгэгчийг тоолохгүй). Статистик нь Бүртгэл хэсэгт харагдана. */
let lastViewKey = "";
function deviceId(){
  let d = localStorage.getItem("iso184_device");
  if(!d){ d = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem("iso184_device", d); }
  return d;
}
function logView(kind, item){
  if(session || isAttMode()) return;
  supabase.rpc("log_site_view", {
    p_name: localStorage.getItem("iso184_teacher_name") || null,
    p_group: localStorage.getItem("iso184_teacher_group") || null,
    p_device: deviceId(), p_kind: kind, p_item: item || null,
  }).then(()=>{}, ()=>{});
}
function trackView(qrRoute, calRoute){
  let kind = "", item = "";
  if(qrRoute) kind = "qr";
  else if(calRoute) kind = "calendar";
  else {
    const fid = currentFileId();
    const f = fid ? fileById(fid) : null;
    const chain = tisChainOf(f ? f.folder_id : currentFolderId());
    if(chain){ kind = "tis"; item = chain[1] ? chain[1].name : "Тогло Инээ Сур"; }
  }
  const key = kind + "|" + item;
  if(key === lastViewKey) return;
  lastViewKey = key;
  if(kind) logView(kind, item);
}

/* ---------------- admin auth ---------------- */
function applyModeUI(){
  const att = isAttMode();
  document.body.classList.toggle("att-mode", att);
  document.getElementById("late-nav-link").hidden = !(fullAdmin() || att);
  document.getElementById("mood-nav-link").hidden = !(fullAdmin() || att);
  document.getElementById("registry-nav-link").hidden = !canSeeRegistry();
}
function updateAdminUI(){
  applyModeUI();
  // нэвтрэлт солигдсон тул хоцролт/мэдрэмжийн хуудсыг шинэ эрхээр дахин ачаална
  document.getElementById("late-view").dataset.shown = "";
  document.getElementById("mood-view").dataset.shown = "";
  const statusEl = document.getElementById("admin-status");
  const btn = document.getElementById("admin-btn");
  document.getElementById("registry-nav-link").hidden = !canSeeRegistry();
  document.getElementById("teacher-logout-btn").hidden = !!session;
  if(session){
    statusEl.textContent = "Админ: " + session.user.email;
    btn.textContent = "Гарах";
    loadGateCode();
    loadCheckins();
    loadPermissions();
  } else {
    statusEl.textContent = isAttMode() ? "Ирц бүртгэгч: " + (localStorage.getItem("iso184_teacher_name") || "") : "Зочин горим";
    btn.textContent = "Админ нэвтрэх";
    gateCode = null;
    checkins = [];
    perms = { viewStats:false, manageQrOrder:false, manageFiles:false, manageRegistry:false, unrestricted:false, onlyTis:false, onlyStats:false, onlySpark:false };
  }
  render();
}

async function loadPermissions(){
  if(!session){ return; }
  const { data, error } = await supabase.from("admin_permissions").select("*").eq("email", session.user.email).maybeSingle();
  if(error){ showToast("Эрх ачаалахад алдаа: " + error.message, true); return; }
  if(!data){
    perms = { viewStats:true, manageQrOrder:true, manageFiles:true, manageRegistry:true, unrestricted:true, onlyTis:false, onlyStats:false, onlySpark:false };
  } else {
    perms = {
      viewStats: !!data.can_view_stats,
      manageQrOrder: !!data.can_manage_qr_order,
      manageFiles: !!data.can_manage_files,
      manageRegistry: !!data.can_manage_registry,
      unrestricted: false,
      onlyTis: !!data.only_tis,
      onlyStats: !data.only_tis && !data.only_spark && !!data.only_stats,
      onlySpark: !data.only_tis && !!data.only_spark,
    };
    if(perms.onlyTis || perms.onlySpark){ perms.viewStats = perms.manageQrOrder = perms.manageRegistry = false; }
    if(perms.onlyStats){ perms.viewStats = true; perms.manageQrOrder = perms.manageFiles = perms.manageRegistry = false; }
  }
  if(perms.unrestricted) loadAllPermRows();
  applyModeUI();
  document.getElementById("admin-status").textContent = (perms.onlyTis ? "Тогло Инээ Сур засварлагч: " : perms.onlySpark ? "SPARK засварлагч: " : perms.onlyStats ? "Статистик харагч: " : "Админ: ") + session.user.email;
  // Засварлагч өөр хэсэгт байвал шууд өөрийн хэсэг рүү оруулна.
  if(perms.onlyTis && !isTisRoute() && !tisChainOf(currentFolderId())) location.hash = "#tis";
  if(perms.onlySpark && !isSparkRoute() && !sparkChainOf(currentFolderId())) location.hash = "#spark";
  render();
}
async function adminLogin(){
  const email = document.getElementById("admin-email").value.trim();
  const password = document.getElementById("admin-password").value;
  const statusEl = document.getElementById("admin-login-status");
  statusEl.textContent = "Нэвтэрч байна…";
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if(error){ statusEl.textContent = "Алдаа: " + error.message; return; }
  statusEl.textContent = "";
  closeModal("modal-admin");
  // Admin login can also happen straight from the gate screen (before a
  // teacher code was entered) — bypass the code gate in that case too.
  if(!document.getElementById("app").classList.contains("show")) showApp();
}

/* ---------------- routing helpers ---------------- */
function isQrRoute(){ return location.hash === "#qr"; }
function isCalendarRoute(){ return location.hash === "#calendar"; }
function isRegistryRoute(){ return location.hash === "#registry"; }
function isLateRoute(){ return location.hash === "#late"; }
function isMoodRoute(){ return location.hash === "#mood"; }
function currentFolderId(){
  const m = /f=([^&]+)/.exec(location.hash);
  return m ? decodeURIComponent(m[1]) : "root";
}
function currentFileId(){
  const m = /file=([^&]+)/.exec(location.hash);
  return m ? decodeURIComponent(m[1]) : null;
}

/* ---------------- rendering ---------------- */
function renderSidebar(){
  document.getElementById("side-folders").innerHTML = topFolders().map(f=>
    `<a href="#f=${encodeURIComponent(f.id)}" class="side-link" data-nav="${f.id}">📂 ${escapeHtml(f.name)}</a>`
  ).join("");
}

function render(){
  if(!document.getElementById("app").classList.contains("show")) return;

  const qrRoute = isQrRoute();
  const calRoute = isCalendarRoute();
  const registryRoute = isRegistryRoute();
  if(isAttMode() && !isLateRoute() && !isMoodRoute()){ location.hash = "#late"; return; }
  if(isTisRoute()){ location.replace("#f=" + TIS_ROOT); return; }
  document.getElementById("spark-nav-link").hidden = !canSeeSpark();
  if(!canSeeSpark() && (isSparkRoute() || currentFolderId() === SPARK_ROOT || sparkChainOf(currentFolderId()) || (currentFileId() && fileById(currentFileId()) && sparkChainOf(fileById(currentFileId()).folder_id)))){ location.replace("#f=root"); return; }
  if(isSparkRoute()){ location.replace("#f=" + SPARK_ROOT); return; }
  if(!fullAdmin() && !isAttMode() && (isLateRoute() || isMoodRoute())){ location.hash = "#f=root"; return; }
  if(session && perms.onlyTis && isRegistryRoute()){ location.hash = "#tis"; return; }
  if(session && perms.onlySpark && isRegistryRoute()){ location.hash = "#spark"; return; }
  const lateRoute = isLateRoute();
  const moodRoute = isMoodRoute();
  trackView(qrRoute, calRoute);
  document.getElementById("folder-view").hidden = qrRoute || calRoute || registryRoute || lateRoute || moodRoute;
  document.getElementById("late-view").hidden = !lateRoute;
  document.getElementById("mood-view").hidden = !moodRoute;
  document.getElementById("qr-view").hidden = !qrRoute;
  document.getElementById("calendar-view").hidden = !calRoute;
  document.getElementById("registry-view").hidden = !registryRoute;

  renderSidebar();

  if(lateRoute || moodRoute){
    const nav = lateRoute ? "late" : "mood";
    document.querySelectorAll(".side-link").forEach(a=>a.classList.toggle("active", a.dataset.nav===nav));
    document.getElementById("viewer").classList.remove("show");
    stopQrCountdown();
    // Зөвхөн хуудас руу шилжихэд л дахин зурна (realtime шинэчлэлт бөглөж буй хүснэгтийг арилгахгүй)
    const view = document.getElementById(nav + "-view");
    if(view.dataset.shown !== "1"){ view.dataset.shown = "1"; (lateRoute ? renderLate : renderMood)(); }
    document.getElementById(lateRoute ? "mood-view" : "late-view").dataset.shown = "";
    return;
  }
  document.getElementById("late-view").dataset.shown = "";
  document.getElementById("mood-view").dataset.shown = "";

  if(registryRoute){
    document.querySelectorAll(".side-link").forEach(a=>a.classList.toggle("active", a.dataset.nav==="registry"));
    document.getElementById("viewer").classList.remove("show");
    stopQrCountdown();
    renderRegistry();
    return;
  }

  if(calRoute){
    document.querySelectorAll(".side-link").forEach(a=>a.classList.toggle("active", a.dataset.nav==="calendar"));
    document.getElementById("viewer").classList.remove("show");
    stopQrCountdown();
    renderCalendar();
    return;
  }

  if(qrRoute){
    document.querySelectorAll(".side-link").forEach(a=>a.classList.toggle("active", a.dataset.nav==="qr"));
    document.getElementById("viewer").classList.remove("show");
    renderQrSchedule();
    renderQrGrid();
    return;
  }
  stopQrCountdown();

  const fileId = currentFileId();
  const viewerEl = document.getElementById("viewer");
  if(fileId){ openViewer(fileId); viewerEl.classList.add("show"); }
  else { viewerEl.classList.remove("show"); }

  const folderId = currentFolderId();
  if(folderId === TIS_ROOT && !folderById(TIS_ROOT)){
    // Фолдер хараахан үүсээгүй (админ анх орох хүртэл)
    document.querySelectorAll(".side-link").forEach(a=>a.classList.toggle("active", a.dataset.nav==="tis"));
    document.getElementById("crumbs").innerHTML = "<span>Тогло Инээ Сур</span>";
    document.getElementById("admin-actions").hidden = true;
    renderTisBar(null);
    document.getElementById("listing").innerHTML = `<div class="empty"><div>${fullAdmin() ? "Фолдеруудыг бэлдэж байна…" : "Одоогоор заавар оруулаагүй байна."}</div></div>`;
    if(fullAdmin()) ensureTisFolders();
    return;
  }
  if(folderId === SPARK_ROOT && !folderById(SPARK_ROOT)){
    document.querySelectorAll(".side-link").forEach(a=>a.classList.toggle("active", a.dataset.nav==="spark"));
    document.getElementById("crumbs").innerHTML = "<span>SPARK аргачлал</span>";
    document.getElementById("admin-actions").hidden = true;
    renderTisBar(null);
    document.getElementById("listing").innerHTML = `<div class="empty"><div>${fullAdmin() ? "Фолдерыг бэлдэж байна…" : "Одоогоор файл оруулаагүй байна."}</div></div>`;
    if(fullAdmin()) ensureSparkRoot();
    return;
  }
  const folder = folderById(folderId) || folderById("root");
  if(!folder) return;

  const tisChain = tisChainOf(folder.id);
  const sparkChain = sparkChainOf(folder.id);
  document.querySelectorAll(".side-link").forEach(a=>a.classList.toggle("active", a.dataset.nav===(tisChain ? "tis" : sparkChain ? "spark" : folder.id)));
  renderTisBar(tisChain);

  const chain = breadcrumbChain(folder.id);
  document.getElementById("crumbs").innerHTML = chain.map((f,i)=>{
    const label = f.id==="root" ? "Нүүр" : escapeHtml(f.name);
    const isLast = i===chain.length-1;
    return (i>0?'<span class="sep">/</span>':'') + (isLast ? `<span>${label}</span>` : `<a href="#f=${encodeURIComponent(f.id)}">${label}</a>`);
  }).join("");

  const q = (document.getElementById("search-input").value || "").toLowerCase();
  let subFolders = childFolders(folder.id);
  let subFiles = filesIn(folder.id);
  if(q){
    subFolders = subFolders.filter(f=>f.name.toLowerCase().includes(q));
    subFiles = subFiles.filter(f=>f.name.toLowerCase().includes(q));
  }

  const listing = document.getElementById("listing");
  // «Тогло Инээ Сур» засварлагч зөвхөн тэр хэсэг дотор засна.
  const isAdmin = fullAdmin() || (!!session && perms.onlyTis && !!tisChain) || (!!session && perms.onlySpark && !!sparkChain);
  document.getElementById("admin-actions").hidden = !isAdmin;

  if(tisChain && tisChain.length === 1 && !q){ subFolders = []; if(!subFiles.length){ listing.innerHTML = ""; return; } }
  if(subFolders.length===0 && subFiles.length===0){
    listing.innerHTML = `<div class="empty">
      <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>
      <div>Энд файл, фолдер алга байна.</div>
    </div>`;
    return;
  }

  let rows = "";
  subFolders.forEach(f=>{
    rows += `<tr data-folder-id="${f.id}" draggable="${isAdmin && perms.manageFiles}">
      <td colspan="3">
        <div class="row-name" data-open-folder="${f.id}">
          <div class="badge" style="background:var(--folder-soft);color:var(--folder);font-size:16px;">📁</div>
          <span class="label">${escapeHtml(f.name)}</span>
        </div>
      </td>
      <td></td>
      <td>
        ${isAdmin ? `<div class="row-actions">
          ${perms.manageFiles || sparkChain ? `<button class="icon-btn" title="Зөөх" data-move-folder="${f.id}">📁</button>` : ``}
          ${f.id.startsWith("tis-") ? "" : `<button class="icon-btn" title="Нэр солих" data-rename-folder="${f.id}">✎</button>
          <button class="icon-btn danger" title="Устгах" data-delete-folder="${f.id}">✕</button>`}
        </div>` : ``}
      </td>
    </tr>`;
  });
  subFiles.forEach(f=>{
    const meta = typeMeta(f.ext);
    rows += `<tr>
      <td colspan="2">
        <div class="row-name" data-open-file="${f.id}">
          <div class="badge" style="background:${meta.bg}">${meta.label}</div>
          <span class="label">${escapeHtml(f.name)}</span>
        </div>
      </td>
      <td class="dim mono">${fmtDate(f.added_at)}</td>
      <td class="dim mono">${fmtSize(f.size)}</td>
      <td>
        ${isAdmin ? `<div class="row-actions">
          ${perms.manageFiles || tisChain || sparkChain ? `<button class="icon-btn" title="Зөөх" data-move="${f.id}">📁</button>` : ``}
          <button class="icon-btn" title="Нэр солих" data-rename="${f.id}">✎</button>
          <button class="icon-btn danger" title="Устгах" data-delete="${f.id}">✕</button>
        </div>` : ``}
      </td>
    </tr>`;
  });

  listing.innerHTML = `<table><thead><tr>
    <th colspan="2">Нэр</th><th>Огноо</th><th>Хэмжээ</th><th></th>
  </tr></thead><tbody>${rows}</tbody></table>`;

  listing.querySelectorAll("[data-open-folder]").forEach(el=>
    el.addEventListener("click", ()=>{ location.hash = "f=" + encodeURIComponent(el.dataset.openFolder); }));
  listing.querySelectorAll("[data-open-file]").forEach(el=>
    el.addEventListener("click", ()=>{ location.hash = "file=" + encodeURIComponent(el.dataset.openFile); }));
  listing.querySelectorAll("[data-rename]").forEach(el=>
    el.addEventListener("click", (e)=>{ e.stopPropagation(); openRename("file", el.dataset.rename); }));
  listing.querySelectorAll("[data-delete]").forEach(el=>
    el.addEventListener("click", (e)=>{ e.stopPropagation(); deleteFile(el.dataset.delete); }));
  listing.querySelectorAll("[data-move]").forEach(el=>
    el.addEventListener("click", (e)=>{ e.stopPropagation(); openMoveModal("file", el.dataset.move); }));
  listing.querySelectorAll("[data-move-folder]").forEach(el=>
    el.addEventListener("click", (e)=>{ e.stopPropagation(); openMoveModal("folder", el.dataset.moveFolder); }));
  listing.querySelectorAll("[data-rename-folder]").forEach(el=>
    el.addEventListener("click", (e)=>{ e.stopPropagation(); openRename("folder", el.dataset.renameFolder); }));
  listing.querySelectorAll("[data-delete-folder]").forEach(el=>
    el.addEventListener("click", (e)=>{ e.stopPropagation(); deleteFolder(el.dataset.deleteFolder); }));
  if(isAdmin && perms.manageFiles) wireFolderDrag(listing);
}

let folderDragId = null;
function wireFolderDrag(listing){
  listing.querySelectorAll("tr[data-folder-id]").forEach(row=>{
    row.addEventListener("dragstart", ()=>{ folderDragId = row.dataset.folderId; row.classList.add("row-dragging"); });
    row.addEventListener("dragend", ()=>{ row.classList.remove("row-dragging"); });
    row.addEventListener("dragover", (e)=>{ e.preventDefault(); });
    row.addEventListener("drop", (e)=>{
      e.preventDefault();
      const targetId = row.dataset.folderId;
      if(!folderDragId || folderDragId===targetId) return;
      reorderFolders(folderDragId, targetId);
      folderDragId = null;
    });
  });
}

// Reorders siblings (same parent_id) only — folderOptionList/move handles
// changing a folder's parent; this just fixes display order within one level.
async function reorderFolders(sourceId, targetId){
  const source = folderById(sourceId);
  const target = folderById(targetId);
  if(!source || !target || source.parent_id !== target.parent_id) return;
  const siblings = childFolders(source.parent_id);
  const fromIdx = siblings.findIndex(f=>f.id===sourceId);
  const toIdx = siblings.findIndex(f=>f.id===targetId);
  if(fromIdx===-1 || toIdx===-1) return;
  const reordered = [...siblings];
  const [moved] = reordered.splice(fromIdx,1);
  reordered.splice(toIdx,0,moved);
  reordered.forEach((f,i)=>{ f.position = i; });
  folders = [...folders].sort((a,b)=> (a.position??0) - (b.position??0));
  render();
  const results = await Promise.all(
    reordered.map((f,i)=> supabase.from("folders").update({ position:i }).eq("id", f.id))
  );
  const failed = results.find(r=>r.error);
  if(failed){ showToast("Дараалал хадгалахад алдаа: " + failed.error.message, true); }
}

/* ---------------- move file/folder to another folder ---------------- */
let moveTarget = null; // { type: "file" | "folder", id }
// excludeSubtreeRootId: when moving a FOLDER, its own subtree can't be a
// valid destination (would orphan/cycle it), so it and all its descendants
// are left out of the list entirely.
function folderOptionList(excludeSubtreeRootId, baseId = "root"){
  const excluded = new Set();
  if(excludeSubtreeRootId){
    const collect = (id)=>{ excluded.add(id); childFolders(id).forEach(f=>collect(f.id)); };
    collect(excludeSubtreeRootId);
  }
  const opts = baseId !== "root" || excluded.has("root") ? [] : [{ id: "root", label: "🏠 Нүүр" }];
  const walk = (parentId, depth)=>{
    childFolders(parentId).forEach(f=>{
      if(excluded.has(f.id)) return;
      opts.push({ id: f.id, label: "　".repeat(depth) + "📁 " + f.name });
      walk(f.id, depth+1);
    });
  };
  walk(baseId, baseId === "root" ? 1 : 0);
  return opts;
}
function openMoveModal(type, id){
  const item = type === "folder" ? folderById(id) : fileById(id);
  if(!item) return;
  moveTarget = { type, id };
  document.getElementById("move-file-name").textContent = item.name;
  const currentParent = type === "folder" ? item.parent_id : item.folder_id;
  // «Тогло Инээ Сур» доторх зүйлийг зөвхөн тэр хэсгийн анги/фолдер руу зөөнө.
  const inTis = !!tisChainOf(type === "folder" ? id : item.folder_id);
  const inSpark = !inTis && !!sparkChainOf(type === "folder" ? id : item.folder_id);
  const options = folderOptionList(type === "folder" ? id : null, inTis ? TIS_ROOT : inSpark ? SPARK_ROOT : "root");
  // SPARK доторх зүйлийг хамгийн дээд түвшин рүү нь буцааж зөөж болно.
  if(inSpark) options.unshift({ id: SPARK_ROOT, label: "📘 SPARK аргачлал" });
  document.getElementById("move-folder-select").innerHTML = options.map(o=>
    `<option value="${o.id}"${o.id===currentParent ? " selected" : ""}>${escapeHtml(o.label)}</option>`
  ).join("");
  openModal("modal-move");
}
async function doMoveFile(){
  if(!moveTarget) return closeModal("modal-move");
  const newFolderId = document.getElementById("move-folder-select").value;
  const table = moveTarget.type === "folder" ? "folders" : "files";
  const field = moveTarget.type === "folder" ? "parent_id" : "folder_id";
  const { error } = await supabase.from(table).update({ [field]: newFolderId }).eq("id", moveTarget.id);
  if(error){ showToast("Зөөхөд алдаа: " + error.message, true); return; }
  closeModal("modal-move");
  showToast("Зөөлөө ✓");
  loadData();
}

/* ---------------- QR schedule / countdown ---------------- */
let qrCountdownTimer = null;
function stopQrCountdown(){
  if(qrCountdownTimer){ clearInterval(qrCountdownTimer); qrCountdownTimer = null; }
}
function tickQrCountdown(){
  const el = document.getElementById("qr-schedule-countdown");
  if(!qrSchedule || !qrSchedule.target_at){ el.innerHTML = ""; return; }
  const diff = new Date(qrSchedule.target_at).getTime() - Date.now();
  if(diff <= 0){
    el.innerHTML = `<div class="qr-cd-done">Эхэлсэн</div>`;
    stopQrCountdown();
    return;
  }
  const totalSec = Math.floor(diff/1000);
  const days = Math.floor(totalSec/86400);
  const hours = Math.floor((totalSec%86400)/3600);
  const mins = Math.floor((totalSec%3600)/60);
  const secs = totalSec%60;
  const pad = n=> String(n).padStart(2,"0");
  el.innerHTML = `
    <div class="qr-cd-box"><span class="qr-cd-num">${days}</span><span class="qr-cd-label">өдөр</span></div>
    <span class="qr-cd-sep">:</span>
    <div class="qr-cd-box"><span class="qr-cd-num">${pad(hours)}</span><span class="qr-cd-label">цаг</span></div>
    <span class="qr-cd-sep">:</span>
    <div class="qr-cd-box"><span class="qr-cd-num">${pad(mins)}</span><span class="qr-cd-label">мин</span></div>
    <span class="qr-cd-sep">:</span>
    <div class="qr-cd-box"><span class="qr-cd-num">${pad(secs)}</span><span class="qr-cd-label">сек</span></div>
  `;
}
function startQrCountdown(){
  stopQrCountdown();
  tickQrCountdown();
  if(qrSchedule && qrSchedule.target_at){ qrCountdownTimer = setInterval(tickQrCountdown, 1000); }
}

function renderQrSchedule(){
  const isAdmin = fullAdmin();
  const wrap = document.getElementById("qr-schedule");
  document.getElementById("qr-schedule-edit-btn").hidden = !isAdmin;
  const hasContent = qrSchedule && (qrSchedule.title || qrSchedule.target_at);
  if(!hasContent){
    stopQrCountdown();
    wrap.hidden = !isAdmin;
    document.getElementById("qr-schedule-title").textContent = "Хуваарь оруулаагүй байна";
    document.getElementById("qr-schedule-subtitle").textContent = "";
    document.getElementById("qr-schedule-countdown").innerHTML = "";
    return;
  }
  wrap.hidden = false;
  document.getElementById("qr-schedule-title").textContent = qrSchedule.title || "";
  document.getElementById("qr-schedule-subtitle").textContent = qrSchedule.subtitle || "";
  startQrCountdown();
}

async function saveQrSchedule(){
  const title = document.getElementById("qr-sched-title").value.trim();
  const subtitle = document.getElementById("qr-sched-subtitle").value.trim();
  const targetVal = document.getElementById("qr-sched-target").value;
  const target_at = targetVal ? new Date(targetVal).toISOString() : null;
  const { error } = await supabase.from("qr_schedule")
    .upsert({ id:"main", title, subtitle, target_at, updated_at: new Date().toISOString() });
  if(error){ showToast("Хуваарь хадгалахад алдаа: " + error.message, true); return; }
  closeModal("modal-qr-schedule");
}

function renderQrCategoryTabs(){
  const wrap = document.getElementById("qr-category-tabs");
  const tabs = [{ id:"", name:"Бүгд" }, ...qrCategories];
  wrap.innerHTML = tabs.map(c=>
    `<button type="button" class="qr-category-tab${c.id===qrCategoryFilter ? " active" : ""}" data-qr-cat-filter="${c.id}">${escapeHtml(c.name)}</button>`
  ).join("");
  wrap.querySelectorAll("[data-qr-cat-filter]").forEach(el=>
    el.addEventListener("click", ()=>{ qrCategoryFilter = el.dataset.qrCatFilter; renderQrGrid(); }));
}

function buildQrCardHtml(item, isAdmin){
  const imgUrl = publicUrlFor(item.storage_path);
  return `<div class="qr-card" data-qr-id="${item.id}" draggable="${isAdmin && perms.manageQrOrder}">
    <div class="qr-actions">
      <button class="icon-btn" title="Татах" data-qr-download="${item.id}">⬇</button>
      ${isAdmin ? `
        <button class="icon-btn" title="Нэр солих" data-qr-rename="${item.id}">✎</button>
        <button class="icon-btn danger" title="Устгах" data-qr-delete="${item.id}">✕</button>
      ` : ``}
    </div>
    <img src="${imgUrl}" alt="${escapeHtml(item.name)}" />
    <div class="qr-name">${escapeHtml(item.name)}</div>
    ${isAdmin ? `<select class="qr-card-category-select" data-qr-cat-assign="${item.id}">
      <option value="">Ангилалгүй</option>
      ${qrCategories.map(c=> `<option value="${c.id}"${c.id===item.category_id ? " selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}
    </select>` : ``}
  </div>`;
}

// "Бүгд" tab groups items into labeled sections by category (matching how
// admin categorizes them); picking one specific category tab narrows to a
// single flat grid instead, which is also the only mode drag-reordering is
// offered in — reordering across section boundaries wouldn't mean much.
function renderQrGrid(){
  const isAdmin = fullAdmin();
  document.getElementById("qr-admin-actions").hidden = !isAdmin;
  renderQrCategoryTabs();
  const grid = document.getElementById("qr-grid");

  if(!qrCategoryFilter){
    if(qrItems.length===0){
      grid.className = "qr-grid";
      grid.innerHTML = `<div class="empty">QR код алга байна.</div>`;
      return;
    }
    const sections = qrCategories.map(c=> ({ name:c.name, items: qrItems.filter(x=>x.category_id===c.id) }));
    const uncategorized = qrItems.filter(x=>!x.category_id);
    if(uncategorized.length>0) sections.push({ name:"Ангилалгүй", items: uncategorized });
    grid.className = "qr-grid-sections";
    grid.innerHTML = sections.filter(s=>s.items.length>0).map(s=> `
      <div class="qr-section">
        <h3 class="qr-section-heading">${escapeHtml(s.name)}</h3>
        <div class="qr-grid">${s.items.map(item=> buildQrCardHtml(item, isAdmin)).join("")}</div>
      </div>`
    ).join("");
  } else {
    const shown = qrItems.filter(x=>x.category_id===qrCategoryFilter);
    grid.className = "qr-grid";
    if(shown.length===0){
      grid.innerHTML = `<div class="empty">QR код алга байна.</div>`;
      return;
    }
    grid.innerHTML = shown.map(item=> buildQrCardHtml(item, isAdmin)).join("");
  }

  grid.querySelectorAll("[data-qr-rename]").forEach(el=>
    el.addEventListener("click", ()=> openRename("qr", el.dataset.qrRename)));
  grid.querySelectorAll("[data-qr-delete]").forEach(el=>
    el.addEventListener("click", ()=> deleteQrItem(el.dataset.qrDelete)));
  grid.querySelectorAll("[data-qr-download]").forEach(el=>
    el.addEventListener("click", ()=>{ const it = qrItemById(el.dataset.qrDownload); if(it) logView("qr_dl", it.name); downloadQrItemImage(it, el); }));
  grid.querySelectorAll("[data-qr-cat-assign]").forEach(el=>
    el.addEventListener("click", (e)=> e.stopPropagation()));
  grid.querySelectorAll("[data-qr-cat-assign]").forEach(el=>
    el.addEventListener("change", ()=> assignQrCategory(el.dataset.qrCatAssign, el.value || null)));
  if(qrCategoryFilter && isAdmin && perms.manageQrOrder) wireQrDrag(grid);
}
async function assignQrCategory(id, categoryId){
  const { error } = await supabase.from("qr_items").update({ category_id: categoryId }).eq("id", id);
  if(error){ showToast("Ангилал онооход алдаа: " + error.message, true); return; }
}

// The on-site QR image has no text on it (name shows as separate HTML below
// it) — this draws the name together with the QR into one canvas only for
// the downloaded file, so the download is self-contained for printing.
async function downloadQrItemImage(item, btn){
  if(!item) return;
  if(btn) btn.disabled = true;
  try{
    const img = new Image();
    img.crossOrigin = "anonymous";
    await new Promise((resolve, reject)=>{
      img.onload = resolve;
      img.onerror = ()=> reject(new Error("Зураг ачаалж чадсангүй"));
      img.src = publicUrlFor(item.storage_path);
    });

    const qrSize = 480, pad = 36, fontSize = 30, lineHeight = 38;

    const mctx = document.createElement('canvas').getContext('2d');
    mctx.font = `800 ${fontSize}px 'Noto Sans', sans-serif`;
    const words = item.name.split(/\s+/);
    const lines = [];
    let line = "";
    words.forEach(w=>{
      const test = line ? line + " " + w : w;
      if(mctx.measureText(test).width > qrSize && line){ lines.push(line); line = w; }
      else { line = test; }
    });
    if(line) lines.push(line);

    const titleHeight = lines.length * lineHeight;
    const width = qrSize + pad*2;
    const height = pad + titleHeight + 24 + qrSize + pad;

    const canvas = document.createElement('canvas');
    const scale = 2;
    canvas.width = width*scale;
    canvas.height = height*scale;
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#155A2C";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.font = `800 ${fontSize}px 'Noto Sans', sans-serif`;
    lines.forEach((l,i)=> ctx.fillText(l, width/2, pad + i*lineHeight));
    ctx.drawImage(img, pad, pad + titleHeight + 24, qrSize, qrSize);

    const safeName = item.name.replace(/[^\wа-яА-ЯёЁ0-9]+/g, "_").replace(/^_+|_+$/g, "") || "qr";
    await downloadCanvas(canvas, `qr-${safeName}.png`);
  }catch(err){
    showToast("PNG бэлдэхэд алдаа гарлаа: " + err.message, true);
  } finally {
    if(btn) btn.disabled = false;
  }
}

let qrDragId = null;
function wireQrDrag(grid){
  grid.querySelectorAll(".qr-card").forEach(card=>{
    card.addEventListener("dragstart", ()=>{ qrDragId = card.dataset.qrId; card.classList.add("qr-dragging"); });
    card.addEventListener("dragend", ()=>{ card.classList.remove("qr-dragging"); });
    card.addEventListener("dragover", (e)=>{ e.preventDefault(); });
    card.addEventListener("drop", (e)=>{
      e.preventDefault();
      const targetId = card.dataset.qrId;
      if(!qrDragId || qrDragId===targetId) return;
      reorderQrItems(qrDragId, targetId);
      qrDragId = null;
    });
  });
}

async function reorderQrItems(sourceId, targetId){
  const fromIdx = qrItems.findIndex(x=>x.id===sourceId);
  const toIdx = qrItems.findIndex(x=>x.id===targetId);
  if(fromIdx===-1 || toIdx===-1) return;
  const reordered = [...qrItems];
  const [moved] = reordered.splice(fromIdx,1);
  reordered.splice(toIdx,0,moved);
  qrItems = reordered;
  render();
  const results = await Promise.all(
    qrItems.map((item,i)=> supabase.from("qr_items").update({ position:i }).eq("id", item.id))
  );
  const failed = results.find(r=>r.error);
  if(failed){ showToast("Дараалал хадгалахад алдаа: " + failed.error.message, true); }
}

/* ---------------- calendar (Хуанли) ---------------- */
function calMonthSequence(startYear){
  const seq = [];
  for(let i=8;i<20;i++){
    const m = i % 12;
    const y = startYear + Math.floor(i/12);
    seq.push({month:m, year:y});
  }
  return seq;
}
function calDaysInMonth(y,m){ return new Date(y, m+1, 0).getDate(); }
function calFirstWeekdayMon0(y,m){ let d = new Date(y,m,1).getDay(); return (d+6)%7; }
function calKeyOf(y,m,d){ return `${y}-${m}-${d}`; }

// Collapses the same task repeated on consecutive days into a single row
// with a day range, tracking each (title, category) pair independently so
// interleaved tasks from different categories on the same days still group correctly.
function calGroupConsecutiveEvents(monthEvents){
  const sorted = [...monthEvents].sort((a,b)=> a.d-b.d);
  const active = new Map();
  const finished = [];
  for(const {d, ev} of sorted){
    const key = ev.title + '||' + ev.catId;
    const grp = active.get(key);
    if(grp && d === grp.endDay+1){
      grp.endDay = d;
      grp.ids.push({d, id: ev.id});
    } else {
      if(grp) finished.push(grp);
      active.set(key, {title: ev.title, catId: ev.catId, startDay: d, endDay: d, ids: [{d, id: ev.id}]});
    }
  }
  active.forEach(g=> finished.push(g));
  finished.sort((a,b)=> a.startDay - b.startDay);
  return finished;
}

// Builds a small absolutely-positioned swatch grid so a day with several
// activities shows each category as its own tidy block instead of blending colors.
function calBuildQuadrantSwatches(cats){
  const wrap = document.createElement('div');
  wrap.className = 'cal-swatches';
  const list = cats.slice(0,4);
  const mk = (color)=>{ const s=document.createElement('span'); s.style.background=color; return s; };

  if(list.length===1){
    wrap.style.gridTemplateColumns = '1fr';
    wrap.style.gridTemplateRows = '1fr';
    wrap.appendChild(mk(list[0].color));
  } else if(list.length===2){
    wrap.style.gridTemplateColumns = '1fr 1fr';
    wrap.style.gridTemplateRows = '1fr';
    list.forEach(c=>wrap.appendChild(mk(c.color)));
  } else if(list.length===3){
    wrap.style.gridTemplateColumns = '1fr 1fr';
    wrap.style.gridTemplateRows = '1fr 1fr';
    wrap.appendChild(mk(list[0].color));
    wrap.appendChild(mk(list[1].color));
    const bottom = mk(list[2].color);
    bottom.style.gridColumn = '1 / span 2';
    wrap.appendChild(bottom);
  } else {
    wrap.style.gridTemplateColumns = '1fr 1fr';
    wrap.style.gridTemplateRows = '1fr 1fr';
    list.forEach(c=>wrap.appendChild(mk(c.color)));
  }
  return wrap;
}

function renderCalendar(){
  if(!calState){
    document.getElementById("cal-months-grid").innerHTML = `<div class="empty">Ачааллаж байна…</div>`;
    return;
  }
  const isAdmin = fullAdmin();
  document.getElementById("cal-year-big").textContent = `${calState.startYear}–${calState.startYear+1}`;
  document.getElementById("cal-year-row").hidden = !isAdmin;
  document.getElementById("cal-year-input").value = calState.startYear;
  document.getElementById("cal-add-category-btn").hidden = !isAdmin;
  renderCalCategoryPanel(isAdmin);
  renderCalMonths(isAdmin);
  renderCalContentList();
}

function renderCalCategoryPanel(isAdmin){
  const grid = document.getElementById("cal-cat-grid");
  grid.innerHTML = calState.categories.map(cat=>`
    <div class="cal-cat-pill" style="background:${cat.color}">
      ${escapeHtml(cat.name)}
      ${isAdmin ? `<button class="cal-cat-del" data-del-cat="${cat.id}">✕</button>` : ``}
    </div>`).join("");
  if(isAdmin){
    grid.querySelectorAll("[data-del-cat]").forEach(btn=>
      btn.addEventListener("click", (e)=>{ e.stopPropagation(); deleteCalCategory(btn.dataset.delCat); }));
  }
}

async function deleteCalCategory(id){
  if(calState.categories.length<=1){ showToast("Дор хаяж нэг ангилал байх ёстой.", true); return; }
  if(!confirm('Энэ ангиллыг устгах уу? Холбогдох үйл явдлууд ч устана.')) return;
  calState.categories = calState.categories.filter(c=>c.id!==id);
  Object.keys(calState.events).forEach(k=>{
    calState.events[k] = calState.events[k].filter(e=>e.catId!==id);
    if(calState.events[k].length===0) delete calState.events[k];
  });
  await saveCalendarState();
  renderCalendar();
}

function buildCalMonthCard(month, year, mascotIdx, isAdmin, zoomed){
  const wrap = document.createElement('div');
  wrap.className = 'cal-month-wrap';

  const mascot = document.createElement('img');
  mascot.className = 'cal-month-mascot';
  mascot.src = CAL_MONTH_MASCOTS[mascotIdx % CAL_MONTH_MASCOTS.length];
  mascot.alt = '';
  wrap.appendChild(mascot);

  const card = document.createElement('div');
  card.className = 'cal-month-card' + (zoomed ? ' cal-zoomed' : '');

  const head = document.createElement('div');
  head.className = 'cal-month-head';
  head.innerHTML = `<h2>${MN_MONTHS[month]}</h2><span class="cal-idx">${year}</span>`;
  if(!zoomed){
    head.title = 'Томруулж харах';
    head.addEventListener('click', ()=> openCalMonthZoom(month, year, mascotIdx));
  }
  card.appendChild(head);

  const wdRow = document.createElement('div');
  wdRow.className = 'cal-weekday-row';
  MN_DAYS.forEach(d=>{ const s=document.createElement('span'); s.textContent=d; wdRow.appendChild(s); });
  card.appendChild(wdRow);

  const cells = document.createElement('div');
  cells.className = 'cal-grid-cells';
  const firstDay = calFirstWeekdayMon0(year,month);
  const numDays = calDaysInMonth(year,month);
  for(let i=0;i<firstDay;i++){ const c=document.createElement('div'); c.className='cal-cell cal-empty-cell'; cells.appendChild(c); }
  for(let d=1; d<=numDays; d++){
    const c = document.createElement('div');
    const dayEvents = calState.events[calKeyOf(year,month,d)] || [];
    const cats = dayEvents.map(ev=>calState.categories.find(cc=>cc.id===ev.catId)).filter(Boolean);
    c.className = 'cal-cell' + (cats.length ? ' cal-filled' : '');
    if(cats.length){
      c.appendChild(calBuildQuadrantSwatches(cats));
    }
    const num = document.createElement('div');
    num.className = 'cal-num'; num.textContent = d;
    c.appendChild(num);
    if(isAdmin){ c.onclick = ()=>openCalDayModal(year,month,d); }
    else { c.style.cursor = 'default'; }
    cells.appendChild(c);
  }
  card.appendChild(cells);

  const evList = document.createElement('div');
  evList.className = 'cal-month-events';
  const monthEvents = [];
  for(let d=1; d<=numDays; d++){
    (calState.events[calKeyOf(year,month,d)]||[]).forEach(ev=> monthEvents.push({d,ev}));
  }
  const grouped = calGroupConsecutiveEvents(monthEvents);
  if(grouped.length===0){
    evList.innerHTML = '<div class="cal-no-ev">Бичлэг алга</div>';
  }else{
    grouped.forEach(g=>{
      const cat = calState.categories.find(c=>c.id===g.catId);
      const row = document.createElement('div');
      row.className = 'cal-ev-row';
      const dayLabel = g.startDay===g.endDay ? `${g.startDay}` : `${g.startDay}-${g.endDay}`;
      row.innerHTML = `<span class="cal-dnum" style="background:${cat?cat.color:'#5b7ce0'}">${dayLabel}</span><span class="cal-title">${escapeHtml(g.title)}</span>`;
      if(isAdmin){
        const del = document.createElement('button');
        del.textContent = '✕';
        del.onclick = ()=>{ g.ids.forEach(({d,id})=> removeCalEvent(year,month,d,id)); };
        row.appendChild(del);
      }
      evList.appendChild(row);
    });
  }
  card.appendChild(evList);

  wrap.appendChild(card);
  return wrap;
}

const CAL_QUARTER_LABELS = ["1-р улирал","2-р улирал","3-р улирал","4-р улирал"];

function renderCalMonths(isAdmin){
  document.getElementById("cal-mode-months").classList.toggle("active", calViewMode==="months");
  document.getElementById("cal-mode-quarters").classList.toggle("active", calViewMode==="quarters");

  const grid = document.getElementById("cal-months-grid");
  grid.innerHTML = '';
  const seq = calMonthSequence(calState.startYear);

  if(calViewMode === "quarters"){
    grid.className = 'cal-quarters-wrap';
    for(let g=0; g<4; g++){
      const groupSeq = seq.slice(g*3, g*3+3);
      const monthNames = groupSeq.map(({month})=>MN_MONTHS[month]).join(" · ");
      const section = document.createElement('div');
      section.className = 'cal-quarter-section';
      section.innerHTML = `<div class="cal-quarter-heading">
        <span class="cal-quarter-heading-text">${CAL_QUARTER_LABELS[g]}<span class="cal-quarter-months">${monthNames}</span></span>
        <button type="button" class="cal-quarter-png-btn" data-quarter="${g}">🖼️ PNG татах</button>
      </div>`;
      const qGrid = document.createElement('div');
      qGrid.className = 'cal-months cal-months-quarter';
      // zoomed=true: quarter view uses the same enlarged card styling as the single-month zoom
      groupSeq.forEach(({month,year}, i)=> qGrid.appendChild(buildCalMonthCard(month, year, g*3+i, isAdmin, true)));
      section.appendChild(qGrid);
      grid.appendChild(section);
      section.querySelector('.cal-quarter-png-btn').addEventListener('click', (e)=>
        exportCalQuarterImage(qGrid, CAL_QUARTER_LABELS[g], e.currentTarget));
    }
    return;
  }

  grid.className = 'cal-months';
  seq.forEach(({month,year}, idx)=> grid.appendChild(buildCalMonthCard(month, year, idx, isAdmin, false)));
}

function renderCalZoomTabs(activeMonth, activeYear){
  const wrap = document.getElementById("cal-zoom-tabs");
  const seq = calMonthSequence(calState.startYear);
  wrap.innerHTML = seq.map(({month,year}, idx)=>{
    const active = month===activeMonth && year===activeYear;
    return `<button type="button" class="cal-zoom-tab${active?' active':''}" data-idx="${idx}">${month+1} сар</button>`;
  }).join("");
  wrap.querySelectorAll("[data-idx]").forEach(btn=>{
    btn.addEventListener("click", ()=>{
      const { month, year } = seq[Number(btn.dataset.idx)];
      openCalMonthZoom(month, year, Number(btn.dataset.idx));
    });
  });
}

let calZoomTarget = null;
function openCalMonthZoom(month, year, mascotIdx){
  calZoomTarget = { month, year };
  renderCalZoomTabs(month, year);
  const body = document.getElementById("cal-zoom-body");
  body.innerHTML = '';
  body.appendChild(buildCalMonthCard(month, year, mascotIdx, fullAdmin(), true));
  openModal("modal-cal-month-zoom");
}

// Clones a calendar node off-screen at a fixed width (and forces each .cal-months
// grid to its intended column count) before capturing, so the exported PNG looks
// the same no matter how narrow the browser tab/phone/zoom level currently is —
// html2canvas otherwise just screenshots whatever responsive layout is on screen.
async function captureCalNode(sourceEl, { width, bg = "#ffffff" } = {}){
  const clone = sourceEl.cloneNode(true);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-99999px;top:0;pointer-events:none;';
  if(width){ clone.style.width = width + "px"; clone.style.maxWidth = width + "px"; }
  const normalizeCols = (el)=>{
    if(el.classList && el.classList.contains('cal-months')){
      el.style.gridTemplateColumns = el.classList.contains('cal-months-quarter') ? 'repeat(3,1fr)' : 'repeat(4,1fr)';
    }
  };
  normalizeCols(clone);
  clone.querySelectorAll && clone.querySelectorAll('.cal-months').forEach(normalizeCols);
  host.appendChild(clone);
  // Append inside #calendar-view (not document.body) so the clone still inherits
  // the --cal-* color variables scoped there — otherwise things like the month
  // header's white text on var(--cal-blue) render invisible (white-on-transparent).
  const calRoot = document.getElementById("calendar-view");
  calRoot.appendChild(host);
  await new Promise(r=> requestAnimationFrame(()=> requestAnimationFrame(r)));
  try{
    return await html2canvas(clone, { backgroundColor: bg, scale: 2, useCORS: true });
  } finally {
    calRoot.removeChild(host);
  }
}

function downloadCanvas(canvas, filename){
  return new Promise((resolve)=>{
    canvas.toBlob((blob)=>{
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      resolve();
    }, "image/png");
  });
}

async function exportCalQuarterImage(qGridEl, label, btnEl){
  const oldText = btnEl.textContent;
  btnEl.textContent = 'Бэлдэж байна…';
  btnEl.disabled = true;
  try{
    const canvas = await captureCalNode(qGridEl, { width: 1200, bg: "#ffffff" });
    await downloadCanvas(canvas, `huanli-${calState.startYear}-${label.replace(/[^\wа-яА-ЯёЁ0-9]+/g,"")}.png`);
  }catch(err){
    showToast("Зураг бэлдэхэд алдаа гарлаа: " + err.message, true);
  } finally {
    btnEl.textContent = oldText;
    btnEl.disabled = false;
  }
}

async function exportCalMonthImage(){
  if(!calZoomTarget) return;
  const btn = document.getElementById("cal-zoom-png-btn");
  const oldText = btn.textContent;
  btn.textContent = 'Зураг бэлдэж байна…';
  btn.disabled = true;
  try{
    const target = document.querySelector("#cal-zoom-body .cal-month-card");
    const canvas = await captureCalNode(target, { width: 560, bg: "#ffffff" });
    await downloadCanvas(canvas, `huanli-${calZoomTarget.year}-${String(calZoomTarget.month+1).padStart(2,"0")}.png`);
  }catch(err){
    showToast("Зураг бэлдэхэд алдаа гарлаа: " + err.message, true);
  } finally {
    btn.textContent = oldText;
    btn.disabled = false;
  }
}

function renderCalContentList(){
  const list = document.getElementById("cal-content-list");
  list.innerHTML = '';
  const seq = calMonthSequence(calState.startYear);
  const all = [];
  seq.forEach(({month,year})=>{
    const numDays = calDaysInMonth(year,month);
    for(let d=1; d<=numDays; d++){
      (calState.events[calKeyOf(year,month,d)]||[]).forEach(ev=>{
        all.push({y:year,m:month,d,ev});
      });
    }
  });
  if(all.length===0){
    list.innerHTML = '<li class="cal-empty-note">Одоогоор бичлэг алга</li>';
    return;
  }
  all.forEach(({y,m,d,ev})=>{
    const cat = calState.categories.find(c=>c.id===ev.catId);
    const li = document.createElement('li');
    li.style.setProperty('--dot', cat?cat.color:'#5b7ce0');
    li.innerHTML = `${escapeHtml(ev.title)}<span class="cal-when">${d} ${MN_MONTHS[m]}</span>`;
    list.appendChild(li);
  });
}

function openCalDayModal(y,m,d){
  const dateStr = `${d} ${MN_MONTHS[m]} ${y}`;
  const existing = calState.events[calKeyOf(y,m,d)] || [];

  const existingHtml = existing.length ? existing.map(ev=>{
    const cat = calState.categories.find(c=>c.id===ev.catId);
    return `<div class="cal-event-row" data-evid="${ev.id}"><span class="cal-tag" style="background:${cat?cat.color:'#999'}"></span><span class="cal-ev-title">${escapeHtml(ev.title)}</span><button class="icon-btn danger" data-rm-ev="${ev.id}">✕</button></div>`;
  }).join('') : '<p class="hint">Одоогоор бичлэг алга</p>';

  const modal = document.getElementById("cal-day-modal");
  modal.innerHTML = `
    <h2>Шинэ бичлэг</h2>
    <p class="hint">${dateStr}</p>
    <div class="cal-existing">${existingHtml}</div>
    <label>Гарчиг</label>
    <input type="text" id="cal-ev-title" placeholder="Жишээ: Эцэг эхийн уулзалт" maxlength="60">
    <label>Ангилал</label>
    <div class="cal-cat-picker" id="cal-cat-picker"></div>
    <div class="modal-actions">
      <button class="btn-ghost" id="cal-day-cancel">Хаах</button>
      <button class="btn-primary" id="cal-day-save">Нэмэх</button>
    </div>
  `;

  modal.querySelectorAll("[data-rm-ev]").forEach(btn=>
    btn.addEventListener("click", async ()=>{ await removeCalEvent(y,m,d,btn.dataset.rmEv); openCalDayModal(y,m,d); }));

  let selectedCat = calState.categories[0]?.id;
  const picker = modal.querySelector("#cal-cat-picker");
  calState.categories.forEach(cat=>{
    const chip = document.createElement('div');
    chip.className = 'cal-cat-chip' + (cat.id===selectedCat ? ' selected' : '');
    chip.style.background = cat.color;
    chip.textContent = cat.name;
    chip.onclick = ()=>{
      selectedCat = cat.id;
      [...picker.children].forEach(c=>c.classList.remove('selected'));
      chip.classList.add('selected');
    };
    picker.appendChild(chip);
  });

  modal.querySelector("#cal-day-cancel").onclick = ()=> closeModal("modal-cal-day");
  modal.querySelector("#cal-day-save").onclick = async ()=>{
    const titleInput = modal.querySelector("#cal-ev-title");
    const title = titleInput.value.trim();
    if(!title){ titleInput.focus(); return; }
    const k = calKeyOf(y,m,d);
    if(!calState.events[k]) calState.events[k] = [];
    calState.events[k].push({ id: uid(), title, catId: selectedCat });
    await saveCalendarState();
    renderCalendar();
    closeModal("modal-cal-day");
  };

  openModal("modal-cal-day");
}

async function removeCalEvent(y,m,d,evId){
  const k = calKeyOf(y,m,d);
  calState.events[k] = (calState.events[k]||[]).filter(e=>e.id!==evId);
  if(calState.events[k].length===0) delete calState.events[k];
  await saveCalendarState();
  renderCalendar();
}

function openCalCategoryManager(){
  const modal = document.getElementById("cal-category-modal");
  modal.innerHTML = `
    <h2>Ангилал удирдах</h2>
    <div id="cal-cat-list"></div>
    <div class="cal-cat-manager-row" style="margin-top:14px;">
      <input type="color" id="cal-new-cat-color" value="#5b7ce0">
      <input type="text" id="cal-new-cat-name" placeholder="Шинэ ангиллын нэр">
    </div>
    <button class="btn-ghost" id="cal-add-cat-go" style="width:100%;justify-content:center;margin-top:8px;">+ Ангилал нэмэх</button>
    <div class="modal-actions">
      <button class="btn-ghost" id="cal-category-close">Хаах</button>
    </div>
  `;
  const list = modal.querySelector("#cal-cat-list");
  calState.categories.forEach(cat=>{
    const row = document.createElement('div');
    row.className = 'cal-cat-manager-row';
    row.innerHTML = `<input type="color" value="${cat.color}" data-id="${cat.id}" class="cal-cat-color-input">
                      <input type="text" value="${escapeHtml(cat.name)}" data-id="${cat.id}" class="cal-cat-name-input">`;
    list.appendChild(row);
  });
  list.querySelectorAll(".cal-cat-color-input").forEach(inp=>{
    inp.oninput = async ()=>{
      const cat = calState.categories.find(c=>c.id===inp.dataset.id);
      cat.color = inp.value;
      await saveCalendarState();
      renderCalendar();
    };
  });
  list.querySelectorAll(".cal-cat-name-input").forEach(inp=>{
    inp.onchange = async ()=>{
      const cat = calState.categories.find(c=>c.id===inp.dataset.id);
      cat.name = inp.value.trim() || cat.name;
      await saveCalendarState();
      renderCalendar();
    };
  });
  modal.querySelector("#cal-add-cat-go").onclick = async ()=>{
    const name = modal.querySelector("#cal-new-cat-name").value.trim();
    const color = modal.querySelector("#cal-new-cat-color").value;
    if(!name) return;
    calState.categories.push({ id: uid(), name, color });
    await saveCalendarState();
    renderCalendar();
    openCalCategoryManager();
  };
  modal.querySelector("#cal-category-close").onclick = ()=> closeModal("modal-cal-category");
  openModal("modal-cal-category");
}

async function exportCalImage(){
  const btn = document.getElementById("cal-image-btn");
  const oldText = btn.textContent;
  btn.textContent = 'Зураг бэлдэж байна…';
  btn.disabled = true;
  try{
    const target = document.querySelector("#calendar-view .cal-wrap");
    const canvas = await captureCalNode(target, { width: 1400, bg: "#eaf6ec" });
    await downloadCanvas(canvas, `huanli-${calState.startYear}-${calState.startYear+1}.png`);
  }catch(err){
    showToast("Зураг бэлдэхэд алдаа гарлаа: " + err.message, true);
  } finally {
    btn.textContent = oldText;
    btn.disabled = false;
  }
}

/* ---------------- registry (shared gate code + groups + teacher names + checkin log) ---------------- */
let gateCode = null;
let attCode = "";
async function loadGateCode(){
  if(!session){ gateCode = null; return; }
  const { data, error } = await supabase.from("site_settings").select("*").eq("id","main").maybeSingle();
  if(error){ retryLater("gate", loadGateCode); return; }
  gateCode = data ? data.gate_code : null;
  attCode = data ? (data.attendance_code || "") : "";
  render();
}
// Groups + teacher names are public (RLS allows anon select) since the gate's
// group picker needs them before login — only the shared code itself stays
// hidden, validated server-side inside log_teacher_checkin.
async function loadGroups(){
  const { data, error } = await supabase.from("dev_groups").select("*").order("name", { ascending:true });
  if(error){ retryLater("groups", loadGroups); return; }
  groups = data || [];
  render();
  renderGatePickers();
}
async function loadTeachers(){
  const { data, error } = await supabase.from("teachers").select("*").order("name", { ascending:true });
  if(error){ retryLater("teachers", loadTeachers); return; }
  teachers = data || [];
  render();
  renderGatePickers();
}
async function loadCheckins(){
  if(!session){ checkins = []; return; }
  // Бүх нэвтрэлтийг 1000-аар хувааж уншина (өмнө нь зөвхөн сүүлийн 200-г уншдаг байсан тул
  // эрт нэвтэрсэн багш «Танилцсан» тооноос хасагдаж байсан).
  let all = [];
  for(let from = 0; ; from += 1000){
    const { data, error } = await supabase.from("checkins").select("*").order("checked_in_at", { ascending:false }).range(from, from + 999);
    if(error){ retryLater("checkins", loadCheckins); return; }
    all = all.concat(data || []);
    if(!data || data.length < 1000) break;
  }
  checkins = all;
  render();
}

// Gate screen's group picker (shown before login, so not gated by the app's
// "show" state like the rest of render()). Name is free text, validated
// (together with the picked group) server-side in log_teacher_checkin.
function renderGatePickers(){
  const groupSel = document.getElementById("gate-group-select");
  const keepGroup = groupSel.value;
  groupSel.innerHTML = `<option value="">Мэргэжлийн хөгжлийн бүлгээ сонгоно уу</option>` +
    groups.map(g=> `<option value="${g.id}">${escapeHtml(g.name)}</option>`).join("");
  groupSel.value = groups.some(g=>g.id===keepGroup) ? keepGroup : "";
}

function renderRegistry(){
  document.getElementById("gate-code-panel").hidden = !perms.manageRegistry;
  document.getElementById("gate-code-input").value = gateCode || "";
  const attIn = document.getElementById("att-code-input");
  if(document.activeElement !== attIn) attIn.value = attCode || "";
  document.getElementById("group-add-row").hidden = !perms.manageRegistry;
  document.getElementById("teacher-add-row").hidden = !perms.manageRegistry;
  document.getElementById("teacher-bulk-panel").hidden = !perms.manageRegistry;
  document.getElementById("registry-stats-panel").hidden = !perms.viewStats;
  document.getElementById("checkin-list-panel").hidden = !perms.viewStats;
  document.getElementById("perm-admin-panel").hidden = !perms.unrestricted;
  populateGroupSelects();
  renderGroupList();
  document.getElementById("usage-panel").hidden = !perms.viewStats;
  if(perms.viewStats) renderStatsPanel();
  if(perms.viewStats) loadUsage();
  renderTeacherList();
  if(perms.viewStats) renderCheckinList();
  if(perms.unrestricted) renderPermList();
}

async function saveAttCode(){
  const status = document.getElementById("att-code-status");
  const code = document.getElementById("att-code-input").value.trim();
  if(!code){ status.textContent = "Код хоосон байж болохгүй."; return; }
  if(code === gateCode){ status.textContent = "Багшийн нийтлэг кодоос өөр код сонгоно уу."; return; }
  const { error } = await supabase.from("site_settings")
    .upsert({ id: "main", attendance_code: code, updated_at: new Date().toISOString() });
  if(error){ status.textContent = ""; showToast("Хадгалахад алдаа: " + error.message, true); return; }
  attCode = code;
  status.textContent = "Хадгалагдсан";
  setTimeout(()=>{ status.textContent = ""; }, 2500);
}
async function saveGateCode(){
  const input = document.getElementById("gate-code-input");
  const status = document.getElementById("gate-code-status");
  const code = input.value.trim();
  if(!code){ status.textContent = "Код хоосон байж болохгүй."; return; }
  if(attCode && code === attCode){ status.textContent = "Ирцийн кодоос өөр код сонгоно уу."; return; }
  const { error } = await supabase.from("site_settings")
    .upsert({ id: "main", gate_code: code, updated_at: new Date().toISOString() });
  if(error){ status.textContent = ""; showToast("Хадгалахад алдаа: " + error.message, true); return; }
  status.textContent = "Хадгалагдсан";
  setTimeout(()=>{ status.textContent = ""; }, 2500);
}

/* ---------------- Сайтын хандалтын график ---------------- */
const usage = { days: 7, group: "", month: "", data: null, mdata: null, at: 0, loading: false, wired: false };
async function loadUsage(force){
  if(!usage.wired){
    usage.wired = true;
    document.querySelectorAll("[data-usage-days]").forEach(b=> b.addEventListener("click", ()=>{
      usage.days = Number(b.dataset.usageDays);
      document.querySelectorAll("[data-usage-days]").forEach(x=> x.classList.toggle("active", x===b));
      loadUsage(true);
    }));
    document.getElementById("usage-group").addEventListener("change", (e)=>{ usage.group = e.target.value; loadUsage(true); });
  }
  // Бүлгийн сонголтыг бүлгийн жагсаалтаас бөглөнө
  const gsel = document.getElementById("usage-group");
  const opts = `<option value="">Бүх бүлэг</option>` + groups.map(g=>`<option value="${g.id}">${escapeHtml(g.name)}</option>`).join("")
    + (teachers.some(t=>!t.group_id) ? `<option value="__none__">Бүлэггүй</option>` : "");
  if(gsel.dataset.opts !== opts){ gsel.innerHTML = opts; gsel.dataset.opts = opts; gsel.value = usage.group; }
  if(usage.loading) return;
  if(!force && usage.data && usage.data._days === usage.days && usage.data._group === usage.group && Date.now() - usage.at < 60000){ renderUsage(); return; }
  usage.loading = true;
  const [{ data, error }, mres] = await Promise.all([
    supabase.rpc("site_usage_stats", { p_days: usage.days, p_group: usage.group || null }),
    supabase.rpc("site_month_stats", { p_month: usage.month || null, p_group: usage.group || null }),
  ]);
  usage.mdata = mres.error ? null : mres.data;
  usage.loading = false;
  const body = document.getElementById("usage-body");
  if(error){ body.innerHTML = `<p class="hint">Статистик ачаалахад алдаа: ${escapeHtml(error.message)}</p>`; return; }
  usage.data = { ...data, _days: usage.days, _group: usage.group }; usage.at = Date.now();
  renderUsage();
}
const MN_WD = ["Ня","Да","Мя","Лх","Пү","Ба","Бя"];
function usageDayLabel(d, many){
  const [y,m,dd] = d.split("-").map(Number);
  const wd = MN_WD[new Date(y, m-1, dd).getDay()];
  return many ? `${m}.${dd}` : `${wd} ${m}.${dd}`;
}
// Нэг цуваатай өдөр тутмын баганан график (inline SVG). Багана бүр дээр хулганаа
// аваачихад тухайн өдрийн тоо гарна.
function usageBarChart(days, key, title, total){
  const W = 320, H = 150, padL = 26, padR = 6, padT = 18, padB = 24;
  const n = days.length, many = n > 10;
  const vals = days.map(d=> Number(d[key]) || 0);
  const max = Math.max(1, ...vals);
  const step = max <= 4 ? 1 : Math.ceil(max / 4);
  const top = Math.ceil(max / step) * step;
  const cw = (W - padL - padR) / n, bw = Math.max(1, Math.min(28, cw > 6 ? cw - 2 : cw * 0.75));
  const y = v => padT + (H - padT - padB) * (1 - v / top);
  let grid = "";
  for(let v = 0; v <= top; v += step){
    grid += `<line x1="${padL}" x2="${W-padR}" y1="${y(v)}" y2="${y(v)}" class="u-grid"/><text x="${padL-5}" y="${y(v)+3}" class="u-axis" text-anchor="end">${v}</text>`;
  }
  const bars = days.map((d,i)=>{
    const v = vals[i], x = padL + cw*i + (cw-bw)/2, yy = y(v), h = (H - padB) - yy;
    const r = Math.min(4, bw/2, h);
    const path = v > 0
      ? `<path class="u-bar" d="M${x},${H-padB} V${yy+r} Q${x},${yy} ${x+r},${yy} H${x+bw-r} Q${x+bw},${yy} ${x+bw},${yy+r} V${H-padB} Z"/>` : "";
    const every = Math.max(1, Math.ceil(n / 7));
    const lbl = (!many || i % every === (n-1) % every) ? `<text x="${x+bw/2}" y="${H-8}" class="u-axis" text-anchor="middle">${usageDayLabel(d.d, many)}</text>` : "";
    const val = !many && v > 0 ? `<text x="${x+bw/2}" y="${yy-4}" class="u-val" text-anchor="middle">${v}</text>` : "";
    return `<g class="u-col"><title>${usageDayLabel(d.d, false)}: ${v}</title><rect x="${padL + cw*i}" y="${padT}" width="${cw}" height="${H-padT-padB}" class="u-hit"/>${path}${val}${lbl}</g>`;
  }).join("");
  return `<div class="u-chart"><div class="u-chart-title">${escapeHtml(title)} <b>${total}</b></div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(title)}: өдөр бүрээр">${grid}${bars}</svg></div>`;
}
function usageHBars(rows, labelKey, emptyText, fmt){
  if(!rows || !rows.length) return `<p class="hint">${emptyText}</p>`;
  const max = Math.max(...rows.map(r=>r.n));
  return rows.map(r=>`<div class="u-hrow" title="${escapeHtml(r[labelKey] || "")}: ${r.n}">
    <span class="u-hname">${escapeHtml(r[labelKey] || "Тодорхойгүй")}</span>
    <span class="u-htrack"><span class="u-hbar" style="width:${Math.max(4, r.n/max*100)}%"></span></span>
    <span class="u-hval">${r.n}${fmt ? fmt(r) : ""}</span></div>`).join("");
}
// Мэргэжлийн хөгжлийн бүлгүүдийн харьцуулалт: нэвтэрсэн багшийн хувь (багана) ба тоонууд.
// Мөр дээр дарвал тухайн бүлгийн статистик руу шилжинэ.
function usageGroupsHtml(rows){
  if(!rows || !rows.length) return "";
  const sorted = [...rows].sort((a,b)=> (b.teachers/Math.max(1,b.total)) - (a.teachers/Math.max(1,a.total)) || b.logins - a.logins);
  const body = sorted.map(r=>{
    const pct = r.total ? Math.round(r.teachers / r.total * 100) : 0;
    return `<tr class="u-grow${usage.group===r.id ? " active" : ""}" data-usage-pick="${escapeHtml(r.id)}" title="${escapeHtml(r.name)}: ${r.teachers}/${r.total} багш нэвтэрсэн">
      <td class="u-gname">${escapeHtml(r.name)}</td>
      <td class="u-gbar"><span class="u-htrack"><span class="u-hbar" style="width:${Math.max(pct ? 3 : 0, pct)}%"></span></span>
        <span class="u-gpct">${r.teachers}/${r.total} · <b>${pct}%</b></span></td>
      <td class="num">${r.logins}</td><td class="num">${r.qr}</td><td class="num">${r.calendar}</td><td class="num">${r.tis}</td></tr>`;
  }).join("");
  return `<div class="u-groups"><h4>Мэргэжлийн хөгжлийн бүлгүүдийн харьцуулалт</h4>
    <div class="u-gtable-wrap"><table class="u-gtable">
      <thead><tr><th>Бүлэг</th><th>Нэвтэрсэн багш</th><th class="num">Нэвтрэлт</th><th class="num">🔳 QR</th><th class="num">📅 Хуанли</th><th class="num">🎲 ТИС</th></tr></thead>
      <tbody>${body}</tbody></table></div></div>`;
}
function usageMembersHtml(rows){
  if(!rows) return "";
  const done = rows.filter(r=>r.n>0).length;
  return `<div class="u-members"><h4>Бүлгийн багш нар <small class="hint">${done}/${rows.length} нэвтэрсэн</small></h4>
    ${rows.length ? rows.map(r=>`<div class="u-hrow${r.n ? "" : " u-zero"}">
      <span class="u-hname">${escapeHtml(r.name)}</span>
      <span class="u-htrack"><span class="u-hbar" style="width:${r.n ? Math.max(4, r.n / Math.max(...rows.map(x=>x.n), 1) * 100) : 0}%"></span></span>
      <span class="u-hval">${r.n}${r.last ? ` <small class="hint">· ${fmtDateTime(r.last)}</small>` : ` <small class="hint">· нэвтрээгүй</small>`}</span></div>`).join("") : `<p class="hint">Энэ бүлэгт багш алга.</p>`}</div>`;
}
/* ---- Сарын дугуй диаграм ---- */
const MN_MONTH = m => { const [y, mm] = String(m).split("-").map(Number); return `${y} оны ${mm}-р сар`; };
const SLOT = i => `var(--c${(i % 8) + 1})`;
// Бүлгийн өнгө нь бүлэгт тогтмол (нэрийн дарааллаар), сар солиход өөрчлөгдөхгүй.
function groupColor(id){
  const ids = [...groups].sort((a,b)=>a.name.localeCompare(b.name, "mn")).map(g=>g.id).concat("__none__");
  const i = ids.indexOf(id); return i < 0 ? "var(--text-dim)" : SLOT(i);
}
function donutSvg(parts, center, sub, label){
  const R = 62, W = 22, C = 2 * Math.PI * R, total = parts.reduce((a,p)=>a + p.value, 0);
  let off = 0, segs = "";
  if(total > 0){
    const live = parts.filter(p=>p.value > 0);
    const gap = live.length > 1 ? 2.5 : 0;
    live.forEach(p=>{
      const len = p.value / total * C;
      segs += `<circle class="seg" r="${R}" cx="85" cy="85" fill="none" stroke="${p.color}" stroke-width="${W}"
        stroke-dasharray="${Math.max(0, len - gap)} ${C}" stroke-dashoffset="${-off}" transform="rotate(-90 85 85)">
        <title>${escapeHtml(p.label)}: ${p.value} (${Math.round(p.value / total * 100)}%)</title></circle>`;
      off += len;
    });
  }
  return `<svg viewBox="0 0 170 170" role="img" aria-label="${escapeHtml(label)}">
    <circle r="${R}" cx="85" cy="85" fill="none" stroke="var(--surface-2)" stroke-width="${W}"/>${segs}
    <text x="85" y="86" text-anchor="middle" class="u-dc-big">${center}</text>
    <text x="85" y="106" text-anchor="middle" class="u-dc-small">${escapeHtml(sub)}</text></svg>`;
}
function donutCard(title, parts, center, sub, opts = {}){
  const total = parts.reduce((a,p)=>a + p.value, 0);
  const legend = parts.filter(p=>!opts.hideZero || p.value > 0).map(p=>{
    const pct = total ? Math.round(p.value / total * 100) : 0;
    return `<div class="${p.value ? "" : "zero"}"><i style="background:${p.color}"></i><span title="${escapeHtml(p.label)}">${escapeHtml(p.label)}</span><b>${p.value}<small>${pct}%</small></b></div>`;
  }).join("");
  return `<div class="u-donut"><div class="u-donut-title">${escapeHtml(title)}</div>
    ${donutSvg(parts, center, sub, title)}<div class="u-legend">${legend || `<p class="hint">Мэдээлэл алга.</p>`}</div></div>`;
}
function usageMonthHtml(m){
  if(!m) return "";
  const months = m.months || [];
  const cur = String(m.month).slice(0,10);
  const list = months.map(x=>String(x.m).slice(0,10));
  if(!list.includes(cur)) list.push(cur);
  list.sort();
  const sel = `<select id="usage-month" aria-label="Сар">${list.slice().reverse().map(x=>`<option value="${x}"${x===cur ? " selected" : ""}>${MN_MONTH(x)}</option>`).join("")}</select>`;
  const byGroup = (m.by_group || []).map(g=>({ label: g.name, value: Number(g.logins) || 0, color: groupColor(g.id) }));
  const tPct = m.all_teachers ? Math.round(m.teachers / m.all_teachers * 100) : 0;
  const teachersParts = [
    { label: "Нэвтэрсэн", value: Number(m.teachers) || 0, color: "var(--accent)" },
    { label: "Нэвтрээгүй", value: Math.max(0, (m.all_teachers || 0) - (m.teachers || 0)), color: "var(--surface-2)" },
  ];
  const sections = [
    { label: "🔳 Дүрэм, журам (QR)", value: Number(m.qr) || 0, color: SLOT(0) },
    { label: "📅 Хуанли", value: Number(m.calendar) || 0, color: SLOT(1) },
    { label: "🎲 Тогло Инээ Сур", value: Number(m.tis) || 0, color: SLOT(2) },
  ];
  const secTotal = sections.reduce((a,p)=>a + p.value, 0);
  const maxM = Math.max(1, ...months.map(x=>x.logins));
  const trend = months.length ? `<div class="u-months"><h4 style="margin:0 0 8px;font-size:14px;">Сар бүрийн нэвтрэлт</h4>${months.map(x=>{
    const k = String(x.m).slice(0,10);
    return `<div class="u-hrow" title="${MN_MONTH(k)}: ${x.logins} нэвтрэлт, ${x.teachers} багш"><span class="u-hname">${MN_MONTH(k)}</span>
      <span class="u-htrack"><span class="u-hbar" style="width:${Math.max(3, x.logins / maxM * 100)}%;${k===cur ? "" : "opacity:.55"}"></span></span>
      <span class="u-hval">${x.logins} <small class="hint">· ${x.teachers} багш</small></span></div>`; }).join("")}</div>` : "";
  return `<div class="u-month">
    <div class="u-month-head"><h4>📅 Сараар</h4>${sel}</div>
    <div class="u-donuts">
      ${usage.group ? "" : donutCard("Нэвтрэлт — бүлгээр", byGroup, String(m.logins || 0), "нэвтрэлт", { hideZero: false })}
      ${donutCard("Нэвтэрсэн багш", teachersParts, `${tPct}%`, `${m.teachers || 0} / ${m.all_teachers || 0} багш`)}
      ${donutCard("Хандалт — хэсгээр", sections, String(secTotal), "удаа орсон")}
    </div>${trend}</div>`;
}
function renderUsage(){
  const body = document.getElementById("usage-body");
  const d = usage.data;
  if(!d || !d.days){ body.innerHTML = `<p class="hint">Мэдээлэл алга.</p>`; return; }
  const t = d.totals || {};
  const tile = (n, label) => `<div class="u-tile"><b>${n}</b><span>${label}</span></div>`;
  body.innerHTML = usageGroupsHtml(d.groups) + `
    ${usage.group ? `<h4 class="u-sel-title">${escapeHtml((d.groups || []).find(g=>g.id===usage.group)?.name || "")}</h4>` : ""}
    <div class="u-tiles">
      ${tile(t.logins || 0, "Нэвтрэлт")}
      ${tile(`${t.teachers || 0}<small> / ${t.all_teachers || 0}</small>`, "Нэвтэрсэн багш")}
      ${tile(t.tis || 0, "🎲 Тогло Инээ Сур")}
      ${tile(t.qr || 0, "🔳 Дүрэм, журам (QR)")}
      ${tile(t.calendar || 0, "📅 Хуанли")}
    </div>
    <div class="u-charts">
      ${usageBarChart(d.days, "logins", "Нэвтрэлт", t.logins || 0)}
      ${usageBarChart(d.days, "tis", "🎲 Тогло Инээ Сур", t.tis || 0)}
      ${usageBarChart(d.days, "qr", "🔳 Дүрэм, журам (QR)", t.qr || 0)}
      ${usageBarChart(d.days, "calendar", "📅 Хичээлийн жилийн хуанли", t.calendar || 0)}
    </div>
    <div class="u-lists">
      ${usage.group ? `<div>${usageMembersHtml(d.members)}</div>` : `<div><h4>Хамгийн олон нэвтэрсэн багш</h4>${usageHBars(d.top_teachers, "name", "Энэ хугацаанд нэвтрэлт алга.", r=>` <small class="hint">· ${fmtDateTime(r.last)}</small>`)}</div>`}
      <div><h4>🎲 Тогло Инээ Сур — анги бүрээр</h4>${usageHBars(d.tis_items, "item", "Одоохондоо ороогүй байна.")}</div>
      <div><h4>🔳 Хамгийн олон татсан QR</h4>${usageHBars(d.qr_items, "item", "Одоохондоо QR татаагүй байна.")}</div>
    </div>`;
  body.insertAdjacentHTML("beforeend", usageMonthHtml(usage.mdata));
  const msel = document.getElementById("usage-month");
  if(msel) msel.addEventListener("change", ()=>{ usage.month = msel.value; loadUsage(true); });
  body.querySelectorAll("[data-usage-pick]").forEach(tr=> tr.addEventListener("click", ()=>{
    usage.group = usage.group === tr.dataset.usagePick ? "" : tr.dataset.usagePick;
    document.getElementById("usage-group").value = usage.group;
    loadUsage(true);
  }));
}

function renderStatsPanel(){
  const el = document.getElementById("registry-stats");
  const hasCheckin = t=> checkins.some(c=>c.teacher_id===t.id);
  const totalDone = teachers.filter(hasCheckin).length;
  const groupRows = groups.map(g=>{
    const groupTeachers = teachers.filter(t=>t.group_id===g.id);
    const done = groupTeachers.filter(hasCheckin).length;
    return `<div class="stat-row"><span class="stat-name">${escapeHtml(g.name)}</span><span class="stat-value">${done} / ${groupTeachers.length}</span></div>`;
  }).join("");
  const ungrouped = teachers.filter(t=>!t.group_id);
  const ungroupedRow = ungrouped.length>0
    ? `<div class="stat-row"><span class="stat-name">Бүлэггүй</span><span class="stat-value">${ungrouped.filter(hasCheckin).length} / ${ungrouped.length}</span></div>`
    : ``;
  el.innerHTML = `
    <div class="stat-row stat-total"><span class="stat-name">Нийт бүх багш</span><span class="stat-value">${totalDone} / ${teachers.length}</span></div>
    ${groupRows}
    ${ungroupedRow}
  `;
}

function populateGroupSelects(){
  const groupOpts = groups.map(g=> `<option value="${g.id}">${escapeHtml(g.name)}</option>`).join("");

  const addSel = document.getElementById("teacher-group-select");
  addSel.innerHTML = `<option value="">Бүлэггүй</option>` + groupOpts;

  const bulkSel = document.getElementById("teacher-bulk-group-select");
  bulkSel.innerHTML = `<option value="">Бүлэггүй</option>` + groupOpts;

  const filterSel = document.getElementById("teacher-filter-select");
  const keepFilter = filterSel.value;
  filterSel.innerHTML = `<option value="">Бүх бүлэг</option>` + groupOpts + `<option value="__none__">Бүлэггүй</option>`;
  filterSel.value = keepFilter;
}

function renderGroupList(){
  const list = document.getElementById("group-list");
  if(groups.length===0){
    list.innerHTML = `<p class="hint">Бүлэг алга байна. Дээрээс нэмнэ үү.</p>`;
    return;
  }
  list.innerHTML = groups.map(g=>{
    const count = teachers.filter(t=>t.group_id===g.id).length;
    return `<div class="group-row">
      <span class="group-name">${escapeHtml(g.name)}</span>
      <span class="group-count">${count} багш</span>
      ${perms.manageRegistry ? `<button class="icon-btn danger" title="Устгах" data-group-delete="${g.id}">✕</button>` : ``}
    </div>`;
  }).join("");
  list.querySelectorAll("[data-group-delete]").forEach(el=>
    el.addEventListener("click", ()=> deleteGroup(el.dataset.groupDelete)));
}

async function addGroup(){
  const nameInput = document.getElementById("group-name-input");
  const name = nameInput.value.trim();
  if(!name){ showToast("Бүлгийн нэрээ оруулна уу.", true); return; }
  const { error } = await supabase.from("dev_groups").insert({ id: uid(), name });
  if(error){ showToast("Нэмэхэд алдаа: " + error.message, true); return; }
  nameInput.value = "";
}
async function deleteGroup(id){
  const g = groups.find(x=>x.id===id);
  if(!g) return;
  const count = teachers.filter(t=>t.group_id===id).length;
  const msg = count>0
    ? `"${g.name}" бүлгийг устгах уу? Энэ бүлэгт байгаа ${count} багшийн бүлэг хоосорно (тэд устахгүй).`
    : `"${g.name}" бүлгийг устгах уу?`;
  if(!confirm(msg)) return;
  const { error } = await supabase.from("dev_groups").delete().eq("id", id);
  if(error){ showToast("Устгахад алдаа: " + error.message, true); return; }
}

function renderTeacherList(){
  const list = document.getElementById("teacher-list");
  const filterVal = document.getElementById("teacher-filter-select").value;
  let filtered = teachers;
  if(filterVal === "__none__") filtered = teachers.filter(t=>!t.group_id);
  else if(filterVal) filtered = teachers.filter(t=>t.group_id===filterVal);

  if(filtered.length===0){
    list.innerHTML = `<p class="hint">Багш алга байна.</p>`;
    return;
  }
  // checkins is already sorted newest-first, so the first match per teacher is their latest checkin.
  const doneCount = filtered.filter(t=> checkins.some(c=>c.teacher_id===t.id)).length;
  const summary = perms.viewStats
    ? `<p class="registry-stat"><strong>${doneCount}</strong> / ${filtered.length} багш танилцсан</p>` : ``;
  const rows = filtered.map(t=>{
    const group = t.group_id ? groups.find(g=>g.id===t.group_id) : null;
    const last = checkins.find(c=>c.teacher_id===t.id);
    const status = perms.viewStats ? (last
      ? `<span class="teacher-status done">✓ Танилцсан · ${fmtDateTime(last.checked_in_at)}</span>`
      : `<span class="teacher-status pending">Танилцаагүй</span>`) : ``;
    return `<div class="teacher-row">
      <span class="teacher-name">${escapeHtml(t.name)}</span>
      ${group ? `<span class="teacher-group">${escapeHtml(group.name)}</span>` : ``}
      ${status}
      ${perms.manageRegistry ? `<button class="icon-btn danger" title="Устгах" data-teacher-delete="${t.id}">✕</button>` : ``}
    </div>`;
  }).join("");
  list.innerHTML = summary + rows;
  list.querySelectorAll("[data-teacher-delete]").forEach(el=>
    el.addEventListener("click", ()=> deleteTeacher(el.dataset.teacherDelete)));
}

function renderCheckinList(){
  const list = document.getElementById("checkin-list");
  if(checkins.length===0){
    list.innerHTML = `<p class="hint">Нэвтрэлт хараахан бүртгэгдээгүй байна.</p>`;
    return;
  }
  list.innerHTML = checkins.slice(0, 300).map(c=>`
    <div class="checkin-row">
      <span class="checkin-name">${escapeHtml(c.teacher_name)}</span>
      <span class="checkin-time mono">${fmtDateTime(c.checked_in_at)}</span>
    </div>`).join("");
}

async function addTeacher(){
  const nameInput = document.getElementById("teacher-name-input");
  const groupSelect = document.getElementById("teacher-group-select");
  const name = nameInput.value.trim();
  if(!name){ showToast("Нэрээ оруулна уу.", true); return; }
  const { error } = await supabase.from("teachers").insert({ id: uid(), name, group_id: groupSelect.value || null });
  if(error){ showToast("Нэмэхэд алдаа: " + error.message, true); return; }
  nameInput.value = "";
}

async function addTeachersBulk(){
  const textarea = document.getElementById("teacher-bulk-input");
  const groupSelect = document.getElementById("teacher-bulk-group-select");
  const status = document.getElementById("teacher-bulk-status");
  const seen = new Set();
  const names = textarea.value.split("\n").map(s=>s.trim()).filter(Boolean).filter(n=>{
    const key = n.toLowerCase();
    if(seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if(names.length===0){ status.textContent = "Нэрсээ оруулна уу."; return; }
  status.textContent = `Нэмж байна… (${names.length})`;
  const groupId = groupSelect.value || null;
  const rows = names.map(name=> ({ id: uid(), name, group_id: groupId }));
  // Already-registered names are just skipped (unique on name), not an error —
  // pasting a list you're not sure is 100% new shouldn't fail the whole batch.
  const { error } = await supabase.from("teachers").upsert(rows, { onConflict: "name,group_id", ignoreDuplicates: true });
  if(error){ status.textContent = ""; showToast("Олноор нэмэхэд алдаа: " + error.message, true); return; }
  status.textContent = `${names.length} нэр боловсруулагдлаа (аль хэдийн бүртгэлтэй нэр алгассан).`;
  textarea.value = "";
  setTimeout(()=>{ status.textContent = ""; }, 5000);
}

async function deleteTeacher(id){
  const t = teachers.find(x=>x.id===id);
  if(!t) return;
  if(!confirm(`"${t.name}"-г бүртгэлээс устгах уу?`)) return;
  const { error } = await supabase.from("teachers").delete().eq("id", id);
  if(error){ showToast("Устгахад алдаа: " + error.message, true); return; }
}

/* ---------------- admin permission management (owner/unrestricted only) ---------------- */
// RLS only lets an unrestricted admin (no row for their own email) write to
// admin_permissions, so this UI is harmless to show only to them — a
// restricted admin's writes would be rejected server-side regardless.
async function loadAllPermRows(){
  if(!perms.unrestricted) return;
  const { data, error } = await supabase.from("admin_permissions").select("*").order("email", { ascending:true });
  if(error){ showToast("Эрхийн жагсаалт ачаалахад алдаа: " + error.message, true); return; }
  allPermRows = data || [];
  renderPermList();
}
function renderPermList(){
  const el = document.getElementById("perm-list");
  if(!el) return;
  if(allPermRows.length===0){ el.innerHTML = `<p class="hint">Хязгаарлагдсан админ алга байна.</p>`; return; }
  el.innerHTML = allPermRows.map(r=>`
    <div class="teacher-row">
      <span class="teacher-name">${escapeHtml(r.email)}${r.only_tis ? ` <span class="hint">· зөвхөн Тогло Инээ Сур</span>` : r.only_spark ? ` <span class="hint">· зөвхөн SPARK аргачлал</span>` : r.only_stats ? ` <span class="hint">· зөвхөн статистик харна</span>` : ""}</span>
      <button class="icon-btn" title="Засах" data-perm-edit="${escapeHtml(r.email)}">✎</button>
    </div>`).join("");
  el.querySelectorAll("[data-perm-edit]").forEach(b=>
    b.addEventListener("click", ()=>{
      document.getElementById("perm-email-input").value = b.dataset.permEdit;
      loadPermForEmail();
    }));
}
async function loadPermForEmail(){
  const email = document.getElementById("perm-email-input").value.trim().toLowerCase();
  if(!email){ showToast("Имэйл оруулна уу.", true); return; }
  currentPermEmail = email;
  const { data, error } = await supabase.from("admin_permissions").select("*").eq("email", email).maybeSingle();
  if(error){ showToast("Ачаалахад алдаа: " + error.message, true); return; }
  document.getElementById("perm-view-stats").checked = data ? !!data.can_view_stats : false;
  document.getElementById("perm-qr-order").checked = data ? !!data.can_manage_qr_order : false;
  document.getElementById("perm-manage-files").checked = data ? !!data.can_manage_files : false;
  document.getElementById("perm-manage-registry").checked = data ? !!data.can_manage_registry : false;
  document.getElementById("perm-only-tis").checked = data ? !!data.only_tis : false;
  document.getElementById("perm-only-spark").checked = data ? !!data.only_spark : false;
  document.getElementById("perm-only-stats").checked = data ? !!data.only_stats : false;
  document.getElementById("perm-switches").hidden = false;
}
async function savePermForEmail(){
  if(!currentPermEmail) return;
  const { error } = await supabase.from("admin_permissions").upsert({
    email: currentPermEmail,
    can_manage_qr_order: document.getElementById("perm-qr-order").checked,
    can_manage_files: document.getElementById("perm-manage-files").checked,
    can_manage_registry: document.getElementById("perm-manage-registry").checked,
    only_tis: document.getElementById("perm-only-tis").checked,
    only_spark: document.getElementById("perm-only-spark").checked && !document.getElementById("perm-only-tis").checked,
    only_stats: document.getElementById("perm-only-stats").checked && !document.getElementById("perm-only-tis").checked && !document.getElementById("perm-only-spark").checked,
    can_view_stats: document.getElementById("perm-view-stats").checked || document.getElementById("perm-only-stats").checked,
    updated_at: new Date().toISOString(),
  });
  if(error){ showToast("Хадгалахад алдаа: " + error.message, true); return; }
  showToast("Эрх хадгалагдлаа.");
  loadAllPermRows();
}
async function removePermForEmail(){
  if(!currentPermEmail) return;
  if(!confirm(`"${currentPermEmail}" хаягийн хязгаарлалтыг арилгаж, бүх эрх өгөх үү?`)) return;
  const { error } = await supabase.from("admin_permissions").delete().eq("email", currentPermEmail);
  if(error){ showToast("Устгахад алдаа: " + error.message, true); return; }
  document.getElementById("perm-switches").hidden = true;
  showToast("Хязгаарлалт арилгагдлаа.");
  loadAllPermRows();
}

/* ---------------- modals ---------------- */
function openModal(id){ document.getElementById(id).classList.add("show"); }
function closeModal(id){ document.getElementById(id).classList.remove("show"); }

/* ---------------- folder create ---------------- */
async function createFolder(){
  const input = document.getElementById("new-folder-name");
  const name = input.value.trim();
  if(!name) return;
  const parentId = currentFolderId();
  const nextPosition = childFolders(parentId).reduce((max,f)=> Math.max(max, f.position ?? 0), -1) + 1;
  const { error } = await supabase.from("folders").insert({ id: uid(), name, parent_id: parentId, position: nextPosition });
  if(error){ showToast("Фолдер үүсгэхэд алдаа: " + error.message, true); return; }
  input.value = "";
  closeModal("modal-folder");
}

/* ---------------- upload ---------------- */
async function doUpload(){
  const input = document.getElementById("file-input");
  const status = document.getElementById("upload-status");
  const selected = Array.from(input.files || []);
  if(selected.length===0) return;
  const btn = document.getElementById("upload-go");
  btn.disabled = true;
  const folderId = currentFolderId();

  for(let i=0;i<selected.length;i++){
    const f = selected[i];
    status.textContent = `(${i+1}/${selected.length}) ${f.name} хуулж байна…`;
    const id = uid();
    const ext = extOf(f.name);
    // «Тогло Инээ Сур»-ын файлууд tis/ хавтаст хадгалагдана (засварлагчийн эрх үүгээр шалгагдана).
    const path = `${tisChainOf(folderId) ? "tis/" : sparkChainOf(folderId) ? "spark/" : ""}${id}.${ext || "bin"}`;
    const mime = f.type || mimeFor(ext);
    const { error: upErr } = await supabase.storage.from(BUCKET).upload(path, f, { contentType: mime, upsert: false });
    if(upErr){
      status.textContent = `Алдаа (${f.name}): ${upErr.message}`;
      btn.disabled = false;
      return;
    }
    const { error: dbErr } = await supabase.from("files").insert({
      id, name: f.name, folder_id: folderId, ext, mime, storage_path: path, size: f.size,
    });
    if(dbErr){
      await supabase.storage.from(BUCKET).remove([path]);
      status.textContent = `Алдаа (${f.name}): ${dbErr.message}`;
      btn.disabled = false;
      return;
    }
  }
  status.textContent = "";
  btn.disabled = false;
  input.value = "";
  closeModal("modal-upload");
}

/* ---------------- rename (shared: file or qr item) / delete ---------------- */
let renameTarget = null; // { type: "file" | "qr", id }
function openRename(type, id){
  renameTarget = { type, id };
  const item = type === "qr" ? qrItemById(id) : type === "folder" ? folderById(id) : fileById(id);
  if(!item) return;
  document.getElementById("rename-input").value = item.name;
  document.getElementById("rename-status").textContent = "";
  openModal("modal-rename");
}
async function doRename(){
  const val = document.getElementById("rename-input").value.trim();
  if(!val || !renameTarget) return closeModal("modal-rename");
  const table = renameTarget.type === "qr" ? "qr_items" : renameTarget.type === "folder" ? "folders" : "files";
  const { error } = await supabase.from(table).update({ name: val }).eq("id", renameTarget.id);
  if(error){ showToast("Нэр солиход алдаа: " + error.message, true); return; }
  closeModal("modal-rename");
  if(renameTarget.type !== "qr") loadData();
}
async function deleteFile(id){
  const f = fileById(id);
  if(!f) return;
  if(!confirm(`"${f.name}" файлыг устгах уу?`)) return;
  const { error: rmErr } = await supabase.storage.from(BUCKET).remove([f.storage_path]);
  if(rmErr){ showToast("Устгахад алдаа: " + rmErr.message, true); return; }
  const { error: dbErr } = await supabase.from("files").delete().eq("id", f.id);
  if(dbErr){ showToast("Устгахад алдаа: " + dbErr.message, true); return; }
  if(currentFileId() === f.id) location.hash = "f=" + encodeURIComponent(f.folder_id || "root");
  showToast("Устгалаа.");
  loadData();
}

// Засварласан файлаар солих: шинэ файлыг хуулж, мөрийг шинэчлээд хуучин файлыг устгана.
async function replaceFile(id, nf){
  const f = fileById(id);
  if(!f || !nf) return;
  if(!confirm(`"${f.name}" файлыг "${nf.name}" файлаар солих уу? Хуучин файл устна.`)) return;
  const ext = extOf(nf.name);
  const path = `${tisChainOf(f.folder_id) ? "tis/" : sparkChainOf(f.folder_id) ? "spark/" : ""}${uid()}.${ext || "bin"}`;
  const mime = nf.type || mimeFor(ext);
  showToast("Солиж байна…");
  const { error: upErr } = await supabase.storage.from(BUCKET).upload(path, nf, { contentType: mime, upsert: false });
  if(upErr){ showToast("Солиход алдаа: " + upErr.message, true); return; }
  const { error: dbErr } = await supabase.from("files").update({ name: nf.name, ext, mime, storage_path: path, size: nf.size, added_at: new Date().toISOString() }).eq("id", f.id);
  if(dbErr){ await supabase.storage.from(BUCKET).remove([path]); showToast("Солиход алдаа: " + dbErr.message, true); return; }
  await supabase.storage.from(BUCKET).remove([f.storage_path]);
  showToast("Файлыг солилоо ✓");
  loadData();
}

// Deleting a folder cascades (DB-level) to all its subfolders and the files
// inside them, but that only removes the *rows* — the underlying storage
// blobs would be orphaned unless removed explicitly first, so this walks the
// whole subtree to collect every file that needs its storage object cleaned up.
function collectFolderSubtreeIds(id){
  const ids = [id];
  childFolders(id).forEach(f=> ids.push(...collectFolderSubtreeIds(f.id)));
  return ids;
}
async function deleteFolder(id){
  const f = folderById(id);
  if(!f) return;
  const subtreeIds = collectFolderSubtreeIds(id);
  const subFolderCount = subtreeIds.length - 1;
  const filesToDelete = files.filter(x=> subtreeIds.includes(x.folder_id));
  let msg = `"${f.name}" фолдерыг устгах уу?`;
  if(subFolderCount>0 || filesToDelete.length>0){
    msg += ` Дотор нь ${subFolderCount} дэд фолдер, ${filesToDelete.length} файл байгаа бөгөөд ТЭД БҮГД хамт устна.`;
  }
  if(!confirm(msg)) return;
  if(filesToDelete.length>0){
    const { error: rmErr } = await supabase.storage.from(BUCKET).remove(filesToDelete.map(x=>x.storage_path));
    if(rmErr){ showToast("Файл устгахад алдаа: " + rmErr.message, true); return; }
  }
  const { error: dbErr } = await supabase.from("folders").delete().eq("id", id);
  if(dbErr){ showToast("Устгахад алдаа: " + dbErr.message, true); return; }
  if(subtreeIds.includes(currentFolderId())){
    location.hash = "f=" + encodeURIComponent(f.parent_id || "root");
  }
}

/* ---------------- QR board ---------------- */
const QR_LOGO_ASPECT = 0.6024; // combined school+ISO logo width/height

// Draws a plain logo-branded QR (no text) into #qr-gen-canvas — the name is
// shown separately on the site (as HTML text under the image) and is only
// baked into an image at download time, in downloadQrItemImage().
function drawGeneratedQr(url){
  return new Promise((resolve)=>{
    const canvas = document.getElementById("qr-gen-canvas");
    const ctx = canvas.getContext("2d");
    const qr = window.qrcode(0, "H");
    qr.addData(url);
    qr.make();
    const moduleCount = qr.getModuleCount();

    const CSS_SIZE = 240;
    const DPR = Math.max(window.devicePixelRatio || 1, 3);
    canvas.width = CSS_SIZE * DPR;
    canvas.height = CSS_SIZE * DPR;
    canvas.style.width = CSS_SIZE + "px";
    canvas.style.height = CSS_SIZE + "px";
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    const cell = CSS_SIZE / moduleCount;
    ctx.clearRect(0, 0, CSS_SIZE, CSS_SIZE);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, CSS_SIZE, CSS_SIZE);
    ctx.fillStyle = "#068A50";
    for(let r=0; r<moduleCount; r++){
      for(let c=0; c<moduleCount; c++){
        if(qr.isDark(r,c)){
          ctx.fillRect(Math.round(c*cell), Math.round(r*cell), Math.ceil(cell)+0.5, Math.ceil(cell)+0.5);
        }
      }
    }

    const logoImg = new Image();
    logoImg.onload = ()=>{
      const logoHeight = CSS_SIZE * 0.44;
      const logoWidth = logoHeight * QR_LOGO_ASPECT;
      ctx.drawImage(logoImg, (CSS_SIZE-logoWidth)/2, (CSS_SIZE-logoHeight)/2, logoWidth, logoHeight);
      resolve();
    };
    logoImg.onerror = ()=> resolve();
    logoImg.src = "./assets/qr/logo-combined.png";
  });
}

async function generateQrPreview(){
  const status = document.getElementById("qr-add-status");
  const name = document.getElementById("qr-item-name").value.trim();
  const url = document.getElementById("qr-item-url").value.trim();
  if(!name){ status.textContent = "Нэр оруулна уу."; return; }
  if(!url){ status.textContent = "Холбоосоо оруулна уу."; return; }
  try{ new URL(url); } catch(e){ status.textContent = "Зөв холбоос (URL) оруулна уу."; return; }
  status.textContent = "";
  await drawGeneratedQr(url);
  document.getElementById("qr-gen-placeholder").hidden = true;
  document.getElementById("qr-gen-canvas").hidden = false;
  document.getElementById("qr-add-go").disabled = false;
}

function addGeneratedQrToBoard(){
  const nameInput = document.getElementById("qr-item-name");
  const status = document.getElementById("qr-add-status");
  const name = nameInput.value.trim();
  const targetUrl = document.getElementById("qr-item-url").value.trim();
  const categoryId = document.getElementById("qr-item-category").value || null;
  if(!name){ status.textContent = "Нэр оруулна уу."; return; }
  const canvas = document.getElementById("qr-gen-canvas");
  status.textContent = "Хадгалж байна…";
  canvas.toBlob(async (blob)=>{
    if(!blob){ status.textContent = "QR зураг бэлдэхэд алдаа гарлаа."; return; }
    const id = uid();
    const path = `qr/${id}.png`;
    const { error: upErr } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: "image/png" });
    if(upErr){ status.textContent = "Алдаа: " + upErr.message; return; }
    const nextPosition = qrItems.reduce((max,x)=> Math.max(max, x.position ?? 0), -1) + 1;
    const { error: dbErr } = await supabase.from("qr_items")
      .insert({ id, name, storage_path: path, position: nextPosition, target_url: targetUrl, category_id: categoryId });
    if(dbErr){
      await supabase.storage.from(BUCKET).remove([path]);
      status.textContent = "Алдаа: " + dbErr.message;
      return;
    }
    status.textContent = "";
    closeModal("modal-qr-add");
  }, "image/png");
}

// Shortcut from the file viewer: pre-fill name/link with the open file's and
// generate the preview immediately, so admin only has to hit "Самбарт нэмэх".
async function openQrGenFromViewer(){
  if(!viewerQrTarget) return;
  document.getElementById("qr-item-name").value = viewerQrTarget.name;
  document.getElementById("qr-item-url").value = viewerQrTarget.url;
  document.getElementById("qr-add-status").textContent = "";
  document.getElementById("qr-gen-canvas").hidden = true;
  document.getElementById("qr-gen-placeholder").hidden = false;
  document.getElementById("qr-add-go").disabled = true;
  populateQrCategorySelect();
  openModal("modal-qr-add");
  await generateQrPreview();
}
async function deleteQrItem(id){
  const item = qrItemById(id);
  if(!item) return;
  if(!confirm(`"${item.name}" QR-г устгах уу?`)) return;
  const { error: rmErr } = await supabase.storage.from(BUCKET).remove([item.storage_path]);
  if(rmErr){ showToast("Устгахад алдаа: " + rmErr.message, true); return; }
  const { error: dbErr } = await supabase.from("qr_items").delete().eq("id", id);
  if(dbErr){ showToast("Устгахад алдаа: " + dbErr.message, true); return; }
}

/* ---------------- QR categories ---------------- */
function populateQrCategorySelect(){
  const sel = document.getElementById("qr-item-category");
  sel.innerHTML = `<option value="">Ангилалгүй</option>` +
    qrCategories.map(c=> `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("");
}
function openQrCategoryManager(){
  document.getElementById("qr-category-name-input").value = "";
  renderQrCategoryManagerList();
  openModal("modal-qr-category");
}
function renderQrCategoryManagerList(){
  const list = document.getElementById("qr-category-list");
  if(qrCategories.length===0){
    list.innerHTML = `<p class="hint">Ангилал алга байна. Дээрээс нэмнэ үү.</p>`;
    return;
  }
  list.innerHTML = qrCategories.map(c=>{
    const count = qrItems.filter(x=>x.category_id===c.id).length;
    return `<div class="group-row">
      <span class="group-name">${escapeHtml(c.name)}</span>
      <span class="group-count">${count} QR</span>
      <button class="icon-btn danger" title="Устгах" data-qr-cat-delete="${c.id}">✕</button>
    </div>`;
  }).join("");
  list.querySelectorAll("[data-qr-cat-delete]").forEach(el=>
    el.addEventListener("click", ()=> deleteQrCategory(el.dataset.qrCatDelete)));
}
async function addQrCategory(){
  const input = document.getElementById("qr-category-name-input");
  const name = input.value.trim();
  if(!name){ showToast("Ангиллын нэрээ оруулна уу.", true); return; }
  const nextPosition = qrCategories.reduce((max,c)=> Math.max(max, c.position ?? 0), -1) + 1;
  const { error } = await supabase.from("qr_categories").insert({ id: uid(), name, position: nextPosition });
  if(error){ showToast("Нэмэхэд алдаа: " + error.message, true); return; }
  input.value = "";
  renderQrCategoryManagerList();
}
async function deleteQrCategory(id){
  const c = qrCategories.find(x=>x.id===id);
  if(!c) return;
  const count = qrItems.filter(x=>x.category_id===id).length;
  const msg = count>0
    ? `"${c.name}" ангиллыг устгах уу? Энэ ангилалд байгаа ${count} QR-ийн ангилал хоосорно (тэд устахгүй).`
    : `"${c.name}" ангиллыг устгах уу?`;
  if(!confirm(msg)) return;
  const { error } = await supabase.from("qr_categories").delete().eq("id", id);
  if(error){ showToast("Устгахад алдаа: " + error.message, true); return; }
  renderQrCategoryManagerList();
}

/* ---------------- file viewer ---------------- */
function closeViewer(){
  const f = fileById(currentFileId());
  location.hash = "f=" + encodeURIComponent(f ? f.folder_id : "root");
}

let viewerQrTarget = null; // { name, url } of the file currently open in the viewer, for the "QR үүсгэх" shortcut
async function openViewer(fileId){
  const f = fileById(fileId);
  const body = document.getElementById("viewer-body");
  const meta = typeMeta(f ? f.ext : "");
  document.getElementById("viewer-badge").innerHTML = `<span class="badge" style="background:${meta.bg}">${meta.label}</span>`;
  document.getElementById("viewer-name").textContent = f ? f.name : "Файл олдсонгүй";
  body.innerHTML = `<div class="center-card">Ачааллаж байна…</div>`;
  viewerQrTarget = f ? { name: f.name, url: publicUrlFor(f.storage_path) } : null;
  document.getElementById("viewer-qr-btn").hidden = !fullAdmin() || !f;
  const dl = document.getElementById("viewer-dl-btn");
  dl.hidden = !f;
  if(f) dl.href = supabase.storage.from(BUCKET).getPublicUrl(f.storage_path, { download: f.name }).data.publicUrl;
  document.getElementById("viewer-move-btn").hidden = !canMoveFile(f);
  ["viewer-rename-btn", "viewer-replace-btn", "viewer-del-btn"].forEach(b=> document.getElementById(b).hidden = !canEditFile(f));
  if(!f){ body.innerHTML = `<div class="center-card">Энэ файл олдсонгүй. Устгагдсан байж магадгүй.</div>`; return; }

  const url = publicUrlFor(f.storage_path);
  try{
    if(["png","jpg","jpeg","gif","webp","svg"].includes(f.ext)){
      body.innerHTML = `<img class="preview" src="${url}" alt="${escapeHtml(f.name)}" />`;
      return;
    }
    if(f.ext==="pdf"){
      body.innerHTML = `<embed class="pdf-frame" src="${url}" type="application/pdf" />`;
      return;
    }
    if(["docx","doc","xlsx","xls","pptx","ppt"].includes(f.ext)){
      const officeUrl = "https://view.officeapps.live.com/op/embed.aspx?src=" + encodeURIComponent(url);
      body.innerHTML = `<div style="display:flex;flex-direction:column;align-items:center;gap:10px;width:100%;">
        <iframe class="office-frame" src="${officeUrl}" frameborder="0"></iframe>
        <p class="hint">Дэлгэц дээр гарахгүй бол <a href="${url}" target="_blank" rel="noopener">шинэ tab-аар нээх</a>.</p>
      </div>`;
      return;
    }
    if(f.ext==="drawio"){
      const openUrl = "https://app.diagrams.net/#U" + encodeURIComponent(url);
      body.innerHTML = `<div class="center-card">
        <div class="badge" style="background:${meta.bg}">${meta.label}</div>
        <div style="font-weight:700;margin-bottom:6px;">${escapeHtml(f.name)}</div>
        <p class="hint" style="margin-bottom:18px;">draw.io диаграм. Шинэ tab дээр diagrams.net ашиглан нээнэ.</p>
        <a class="btn-primary" style="justify-content:center;text-decoration:none;" target="_blank" rel="noopener" href="${openUrl}">Diagrams.net дээр нээх ↗</a>
      </div>`;
      return;
    }
    body.innerHTML = `<div class="center-card">
      <div class="badge" style="background:${meta.bg}">${meta.label}</div>
      <div style="font-weight:700;margin-bottom:6px;">${escapeHtml(f.name)}</div>
      <p class="hint" style="margin-bottom:18px;">Энэ төрлийг сайт дээр урьдчилан харах дэмжлэггүй.</p>
      <a class="btn-ghost" style="text-decoration:none;" target="_blank" rel="noopener" href="${url}">Шинэ tab-аар нээх ↗</a>
    </div>`;
  }catch(err){
    body.innerHTML = `<div class="center-card">
      <div style="font-weight:700;margin-bottom:6px;color:var(--danger);">Нээхэд алдаа гарлаа</div>
      <p class="hint">${escapeHtml(String((err && err.message) || err))}</p>
    </div>`;
  }
}

/* ---------------- static event wiring ---------------- */
function wireStaticEvents(){
  document.getElementById("gate-btn").addEventListener("click", tryUnlock);
  document.getElementById("gate-input").addEventListener("keydown", e=>{ if(e.key==="Enter") tryUnlock(); });
  document.getElementById("gate-admin-btn").addEventListener("click", ()=> openModal("modal-admin"));
  document.getElementById("teacher-logout-btn").addEventListener("click", teacherLogout);
  document.getElementById("teacher-add-go").addEventListener("click", addTeacher);
  document.getElementById("teacher-bulk-go").addEventListener("click", addTeachersBulk);
  document.getElementById("teacher-filter-select").addEventListener("change", renderTeacherList);
  document.getElementById("group-add-go").addEventListener("click", addGroup);
  document.getElementById("gate-code-save").addEventListener("click", saveGateCode);
  document.getElementById("att-code-save").addEventListener("click", saveAttCode);
  document.getElementById("gate-att-open").addEventListener("click", ()=> showGateMode("att"));
  document.getElementById("gate-att-back").addEventListener("click", ()=> showGateMode("main"));
  document.getElementById("gate-att-btn").addEventListener("click", tryAttendanceUnlock);
  document.getElementById("gate-att-code").addEventListener("keydown", e=>{ if(e.key==="Enter") tryAttendanceUnlock(); });
  document.getElementById("perm-load-go").addEventListener("click", loadPermForEmail);
  document.getElementById("perm-save-go").addEventListener("click", savePermForEmail);
  document.getElementById("perm-delete-go").addEventListener("click", removePermForEmail);

  document.getElementById("search-input").addEventListener("input", render);

  document.getElementById("admin-btn").addEventListener("click", async ()=>{
    if(session){ await supabase.auth.signOut(); }
    else { openModal("modal-admin"); }
  });
  document.getElementById("admin-login-go").addEventListener("click", adminLogin);

  document.getElementById("new-folder-btn").addEventListener("click", ()=>{
    document.getElementById("new-folder-name").value = "";
    openModal("modal-folder");
  });
  document.getElementById("create-folder-go").addEventListener("click", createFolder);

  document.getElementById("upload-btn").addEventListener("click", ()=>{
    document.getElementById("file-input").value = "";
    document.getElementById("upload-status").textContent = "";
    openModal("modal-upload");
  });
  document.getElementById("upload-go").addEventListener("click", doUpload);

  document.getElementById("qr-add-btn").addEventListener("click", ()=>{
    document.getElementById("qr-item-name").value = "";
    document.getElementById("qr-item-url").value = "";
    document.getElementById("qr-add-status").textContent = "";
    document.getElementById("qr-gen-canvas").hidden = true;
    document.getElementById("qr-gen-placeholder").hidden = false;
    document.getElementById("qr-add-go").disabled = true;
    populateQrCategorySelect();
    openModal("modal-qr-add");
  });
  document.getElementById("qr-category-manage-btn").addEventListener("click", openQrCategoryManager);
  document.getElementById("qr-category-add-go").addEventListener("click", addQrCategory);
  document.getElementById("qr-gen-go").addEventListener("click", generateQrPreview);
  document.getElementById("qr-add-go").addEventListener("click", addGeneratedQrToBoard);

  document.getElementById("qr-schedule-edit-btn").addEventListener("click", ()=>{
    document.getElementById("qr-sched-title").value = qrSchedule?.title || "";
    document.getElementById("qr-sched-subtitle").value = qrSchedule?.subtitle || "";
    const targetInput = document.getElementById("qr-sched-target");
    if(qrSchedule?.target_at){
      const d = new Date(qrSchedule.target_at);
      const pad = n=> String(n).padStart(2,"0");
      targetInput.value = `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } else {
      targetInput.value = "";
    }
    openModal("modal-qr-schedule");
  });
  document.getElementById("qr-sched-save").addEventListener("click", saveQrSchedule);

  document.getElementById("rename-go").addEventListener("click", doRename);
  document.getElementById("move-go").addEventListener("click", doMoveFile);
  document.getElementById("viewer-close-btn").addEventListener("click", closeViewer);
  document.getElementById("viewer-qr-btn").addEventListener("click", openQrGenFromViewer);
  document.getElementById("viewer-move-btn").addEventListener("click", ()=> openMoveModal("file", currentFileId()));
  document.getElementById("viewer-rename-btn").addEventListener("click", ()=> openRename("file", currentFileId()));
  document.getElementById("viewer-del-btn").addEventListener("click", ()=> deleteFile(currentFileId()));
  document.getElementById("viewer-replace-btn").addEventListener("click", ()=> document.getElementById("viewer-replace-input").click());
  document.getElementById("viewer-replace-input").addEventListener("change", async (e)=>{
    const nf = e.target.files && e.target.files[0]; e.target.value = "";
    if(nf) await replaceFile(currentFileId(), nf);
  });

  document.getElementById("cal-add-category-btn").addEventListener("click", openCalCategoryManager);
  document.getElementById("cal-year-input").addEventListener("change", async (e)=>{
    const v = parseInt(e.target.value,10);
    if(!isNaN(v)){ calState.startYear = v; await saveCalendarState(); renderCalendar(); }
  });
  document.getElementById("cal-image-btn").addEventListener("click", exportCalImage);
  document.getElementById("cal-print-btn").addEventListener("click", ()=> window.print());
  document.getElementById("cal-mode-months").addEventListener("click", ()=>{
    calViewMode = "months"; renderCalMonths(fullAdmin());
  });
  document.getElementById("cal-mode-quarters").addEventListener("click", ()=>{
    calViewMode = "quarters"; renderCalMonths(fullAdmin());
  });
  document.getElementById("cal-zoom-png-btn").addEventListener("click", exportCalMonthImage);

  document.querySelectorAll("[data-close]").forEach(el=>
    el.addEventListener("click", ()=> closeModal(el.dataset.close)));
}

boot();
