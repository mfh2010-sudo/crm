import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { supabase } from "./supabase.js";

const STAGES = [
  { id: "lead",            label: "Lead",            color: "#6B7FD4", bg: "#EEEDFE", text: "#3C3489" },
  { id: "qualification",   label: "Qualification",   color: "#1D9E75", bg: "#E1F5EE", text: "#085041" },
  { id: "send_demo",       label: "Send Demo",       color: "#185FA5", bg: "#E6F1FB", text: "#0C447C" },
  { id: "meeting",         label: "Meeting",         color: "#BA7517", bg: "#FAEEDA", text: "#633806" },
  { id: "negotiation",     label: "Negotiation",     color: "#D85A30", bg: "#FAECE7", text: "#4A1B0C" },
  { id: "closing",         label: "Closing",         color: "#3B6D11", bg: "#EAF3DE", text: "#173404" },
  { id: "no_current_need", label: "No Current Need", color: "#9CA3AF", bg: "#F3F4F6", text: "#374151", hidden: true },
];

const PROJECT_COLORS = ["#D4537E","#1D9E75","#BA7517","#185FA5","#6B7FD4","#D85A30","#3B6D11","#8B5CF6","#0891B2","#DC2626"];

// مراحل مرئية افتراضياً (بدون No Current Need)
const VISIBLE_STAGES = STAGES.filter(s => !s.hidden);

function stageInfo(id) { return STAGES.find(s => s.id === id) || STAGES[0]; }

function todayStr() { return new Date().toISOString().split("T")[0]; }
function tomorrowStr() { const d = new Date(); d.setDate(d.getDate() + 1); return d.toISOString().split("T")[0]; }
function endOfWeekStr() { const d = new Date(); d.setDate(d.getDate() + (7 - d.getDay())); return d.toISOString().split("T")[0]; }
function offsetDateStr(n) { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().split("T")[0]; }
function dateAddStr(base, n) { const [y, m, dd] = base.split("-").map(Number); const d = new Date(y, m - 1, dd + n); const p = v => String(v).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; }

function alertLabel(dateStr) {
  if (!dateStr) return null;
  const today = todayStr();
  const tmrw = tomorrowStr();
  if (dateStr < today) return { text: "متأخر", color: "#DC2626", bg: "#FEE2E2" };
  if (dateStr === today) return { text: "اليوم", color: "#D97706", bg: "#FEF3C7" };
  if (dateStr === tmrw) return { text: "غداً", color: "#2563EB", bg: "#DBEAFE" };
  return { text: new Date(dateStr).toLocaleDateString("ar-EG", { day: "numeric", month: "short" }), color: "#555", bg: "#f0f0f0" };
}

function sortByAlert(a, b) {
  const da = a.alert_date || "9999-12-31";
  const db = b.alert_date || "9999-12-31";
  if (da < db) return -1;
  if (da > db) return 1;
  return 0;
}

function buildMessage(body, lead) {
  const nick = (lead?.nickname || "").trim();
  const greeting = nick ? `مرحبا ${nick}` : "مرحبا";
  const cleaned = (body || "").replace(/{اسم}/g, nick);
  return `${greeting}\n\n${cleaned}`;
}

// اتصال هاتفي: نحوّل أي صيغة مخزّنة لصيغة دولية صريحة (+20...) عشان الموبايل يتصل من أول مرة
function callPhone(phone) {
  let d = (phone || "").replace(/[^\d+]/g, "");
  if (d.startsWith("+")) d = d.slice(1);
  else if (d.startsWith("00")) d = d.slice(2);
  else if (d.startsWith("0")) d = "20" + d.slice(1);            // 010xxxxxxxx → 2010xxxxxxxx
  else if (d.length === 10 && d.startsWith("1")) d = "20" + d;  // 10xxxxxxxx  → 2010xxxxxxxx
  if (!d) return;
  window.location.href = "tel:+" + d;
}

// تصدير تنبيه كملف تقويم (.ics) بتذكير على الموبايل — يرن حتى لو الموقع مقفول
function icsEscape(t) { return (t || "").replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;"); }
function downloadICS({ title, date, time, note }) {
  if (!date || !time) return;
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const pad = n => String(n).padStart(2, "0");
  const fmt = dt => `${dt.getFullYear()}${pad(dt.getMonth() + 1)}${pad(dt.getDate())}T${pad(dt.getHours())}${pad(dt.getMinutes())}00`;
  const start = new Date(y, m - 1, d, hh, mm);
  const end = new Date(y, m - 1, d, hh, mm + 30);
  const alarm = (trigger) => ["BEGIN:VALARM", `TRIGGER:${trigger}`, "ACTION:DISPLAY", `DESCRIPTION:${icsEscape(title)}`, "END:VALARM"];
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//HeroTec CRM//AR", "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${Date.now()}${Math.random().toString(36).slice(2, 8)}@herotec-crm`,
    `DTSTAMP:${fmt(new Date())}`,
    `DTSTART:${fmt(start)}`, `DTEND:${fmt(end)}`,
    `SUMMARY:${icsEscape(title)}`,
    ...(note ? [`DESCRIPTION:${icsEscape(note)}`] : []),
    ...alarm("PT0M"), ...alarm("-PT10M"),
    "END:VEVENT", "END:VCALENDAR",
  ];
  const blob = new Blob([lines.join("\r\n")], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "reminder.ics";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// منبّه صوتي (WebAudio) — يعمل والموقع مفتوح بعد تفعيله بضغطة
let _audioCtx = null;
function unlockAudio() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    if (!_audioCtx) _audioCtx = new AC();
    if (_audioCtx.state === "suspended") _audioCtx.resume();
    return true;
  } catch { return false; }
}
function playAlarm() {
  if (!unlockAudio() || !_audioCtx) return;
  const ctx = _audioCtx;
  for (let i = 0; i < 6; i++) {
    const osc = ctx.createOscillator(); const gain = ctx.createGain();
    osc.type = "sine"; osc.frequency.value = i % 2 ? 880 : 660;
    const t0 = ctx.currentTime + i * 0.35;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(0.4, t0 + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.3);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(t0); osc.stop(t0 + 0.32);
  }
  try { navigator.vibrate?.([300, 150, 300]); } catch {}
}

const USERNAME_DOMAIN = "crm.herotec.net";
const PW_KEY = "crm_last_password_login";
const PW_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
function toEmail(u) { const v = (u || "").trim().toLowerCase(); return v.includes("@") ? v : `${v}@${USERNAME_DOMAIN}`; }
function pwExpired() {
  try {
    const t = Number(localStorage.getItem(PW_KEY));
    if (!t) { localStorage.setItem(PW_KEY, String(Date.now())); return false; }
    return Date.now() - t > PW_MAX_AGE_MS;
  } catch { return false; }
}
function stableStr(v) {
  if (Array.isArray(v)) return "[" + v.map(stableStr).join(",") + "]";
  if (v && typeof v === "object") return "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + stableStr(v[k])).join(",") + "}";
  return JSON.stringify(v === undefined ? null : v);
}
function userTaskPayload(p) {
  const { report, status, alert_note, alert_date, alert_time, alert_done } = p;
  return { report, status, alert_note, alert_date, alert_time, alert_done };
}

function openWhatsAppRaw(phone, text) {
  const clean = (phone || "").replace(/[^\d+]/g, "");
  const num = clean.startsWith("0") ? "2" + clean.substring(1) : clean;
  window.open(`https://wa.me/${num}?text=${encodeURIComponent(text)}`, "_blank");
}

// رسالة أكواد التفعيل: نعوّض {الاكواد} بكل كود في سطر، وبعدين نضيف التحية زي أي رسالة
function buildCodesMessage(body, lead, codes) {
  const codesText = codes.map(c => c.code).join("\n");
  const withCodes = (body || "").replace(/{الاكواد}/g, codesText);
  return buildMessage(withCodes, lead);
}

function sendWA(phone, body, lead, onStageAdvance) {
  const text = buildMessage(body, lead);
  openWhatsAppRaw(phone, text);
  // تحويل تلقائي لـ Send Demo لو المرحلة الحالية Lead أو Qualification
  if (onStageAdvance && (lead?.stage === "lead" || lead?.stage === "qualification")) {
    onStageAdvance(lead.id, "send_demo");
  }
}

function projColor(proj) {
  return proj?.color || PROJECT_COLORS[(proj?.id || 0) % PROJECT_COLORS.length];
}
function projBg(proj) {
  const c = projColor(proj);
  return c + "18";
}

const S = {
  inputBase: { width: "100%", padding: "8px 10px", fontSize: 13, border: "1px solid #ddd", borderRadius: 8, background: "#fafafa", color: "#1a1a1a", fontFamily: "inherit", direction: "rtl", outline: "none" },
  btnPrimary: { padding: "8px 18px", fontSize: 13, fontWeight: 600, background: "#4F5BD5", color: "#fff", border: "none", borderRadius: 8, cursor: "pointer" },
  btnSecondary: { padding: "8px 18px", fontSize: 13, border: "1px solid #ddd", borderRadius: 8, background: "#fff", color: "#444", cursor: "pointer" },
  btnWA: { display: "inline-flex", alignItems: "center", gap: 5, padding: "5px 11px", fontSize: 12, fontWeight: 600, background: "#25d366", color: "#fff", border: "none", borderRadius: 7, cursor: "pointer" },
  card: { background: "#fff", border: "1px solid #eee", borderRadius: 12, padding: "14px 16px" },
};

function Spinner() {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", padding: "3rem", color: "#aaa", flexDirection: "column", gap: 12 }}>
      <div style={{ width: 32, height: 32, border: "3px solid #eee", borderTop: "3px solid #4F5BD5", borderRadius: "50%", animation: "spin 0.8s linear infinite" }} />
      <span style={{ fontSize: 13 }}>جاري التحميل...</span>
      <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
    </div>
  );
}

function Toast({ msg, type }) {
  if (!msg) return null;
  const bg = type === "error" ? "#fee" : "#f0fff8";
  const color = type === "error" ? "#c00" : "#0a6640";
  const border = type === "error" ? "#fcc" : "#b7f0d8";
  return (
    <div style={{ position: "fixed", top: 20, left: "50%", transform: "translateX(-50%)", background: bg, border: `1px solid ${border}`, color, borderRadius: 10, padding: "10px 20px", fontSize: 13, fontWeight: 600, zIndex: 999, boxShadow: "0 4px 16px rgba(0,0,0,.1)" }}>{msg}</div>
  );
}

function Modal({ title, onClose, children }) {
  return (
    <div onClick={e => e.target === e.currentTarget && onClose()} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.45)", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center", padding: "1rem", boxSizing: "border-box", overflow: "hidden" }}>
      <div style={{ background: "#fff", borderRadius: 14, padding: "1.5rem", width: "100%", maxWidth: 500, maxHeight: "92vh", overflowY: "auto", overflowX: "hidden", boxSizing: "border-box", direction: "rtl" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "1rem" }}>
          <h3 style={{ fontSize: 16, fontWeight: 700, color: "#1a1a1a" }}>{title}</h3>
          <button onClick={onClose} style={{ background: "none", border: "none", fontSize: 22, cursor: "pointer", color: "#aaa" }}>×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

function Field({ label, required, children }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <label style={{ display: "block", fontSize: 12, color: "#555", fontWeight: 600, marginBottom: 4 }}>
        {label} {required && <span style={{ color: "#c00" }}>*</span>}
      </label>
      {children}
    </div>
  );
}

function InterestPicker({ interests, selected, onChange, onManage }) {
  return (
    <div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 6 }}>
        {interests.length === 0 && <span style={{ fontSize: 12, color: "#aaa" }}>لا توجد مجالات</span>}
        {interests.map(it => {
          const on = selected.includes(it.id);
          return (
            <button key={it.id} type="button" onClick={() => onChange(on ? selected.filter(x => x !== it.id) : [...selected, it.id])}
              style={{ fontSize: 12, padding: "5px 12px", borderRadius: 16, cursor: "pointer", border: on ? "1.5px solid #4F5BD5" : "1px solid #ddd", background: on ? "#EEEDFE" : "#fafafa", color: on ? "#3C3489" : "#666", fontWeight: on ? 700 : 500 }}>
              {on && "✓ "}{it.name}
            </button>
          );
        })}
      </div>
      {onManage && <button type="button" onClick={onManage} style={{ fontSize: 11, color: "#4F5BD5", background: "none", border: "none", cursor: "pointer", textDecoration: "underline", padding: 0 }}>+ إدارة الكتب / المجالات</button>}
    </div>
  );
}

function ManageListModal({ title, items, onAdd, onDelete, onClose, saving, showColor, onUpdateColor }) {
  const [newName, setNewName] = useState("");
  function submit() { const v = newName.trim(); if (!v) return; onAdd(v); setNewName(""); }
  return (
    <Modal title={title} onClose={onClose}>
      <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
        <input style={{ ...S.inputBase, flex: 1 }} value={newName} onChange={e => setNewName(e.target.value)} placeholder="اسم جديد..." onKeyDown={e => { if (e.key === "Enter") submit(); }} />
        <button style={S.btnPrimary} disabled={saving || !newName.trim()} onClick={submit}>إضافة</button>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 320, overflowY: "auto" }}>
        {items.length === 0 && <div style={{ fontSize: 13, color: "#aaa", textAlign: "center", padding: "1rem" }}>القائمة فاضية</div>}
        {items.map(it => (
          <div key={it.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", background: "#fafafa", border: "1px solid #eee", borderRadius: 8, padding: "8px 12px", gap: 8 }}>
            {showColor && (
              <input type="color" value={it.color || PROJECT_COLORS[it.id % PROJECT_COLORS.length]} onChange={e => onUpdateColor(it.id, e.target.value)}
                style={{ width: 28, height: 28, border: "none", borderRadius: 6, cursor: "pointer", padding: 0 }} />
            )}
            <span style={{ fontSize: 13, color: "#1a1a1a", flex: 1 }}>{it.name}</span>
            <button style={{ ...S.btnSecondary, padding: "3px 10px", fontSize: 12, color: "#c00" }} onClick={() => { if (confirm(`حذف "${it.name}"؟`)) onDelete(it.id); }}>حذف</button>
          </div>
        ))}
      </div>
      <div style={{ marginTop: 14, textAlign: "left" }}><button style={S.btnSecondary} onClick={onClose}>إغلاق</button></div>
    </Modal>
  );
}

// ── كارت إدارة قائمة مضمّن (بدون modal) — لصفحة الإعدادات ───────────
function LookupManagerCard({ title, items, onAdd, onDelete, saving, showColor, onUpdateColor }) {
  const [newName, setNewName] = useState("");
  function submit() { const v = newName.trim(); if (!v) return; onAdd(v); setNewName(""); }
  return (
    <div style={{ background: "#fff", border: "1px solid #eee", borderRadius: 12, padding: 16 }}>
      <h4 style={{ fontSize: 14, fontWeight: 700, marginBottom: 10, color: "#1a1a1a" }}>{title}</h4>
      <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
        <input style={{ ...S.inputBase, flex: 1 }} value={newName} onChange={e => setNewName(e.target.value)} placeholder="اسم جديد..." onKeyDown={e => { if (e.key === "Enter") submit(); }} />
        <button style={S.btnPrimary} disabled={saving || !newName.trim()} onClick={submit}>إضافة</button>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 260, overflowY: "auto" }}>
        {items.length === 0 && <div style={{ fontSize: 12, color: "#aaa", textAlign: "center", padding: "0.5rem" }}>القائمة فاضية</div>}
        {items.map(it => (
          <div key={it.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", background: "#fafafa", border: "1px solid #eee", borderRadius: 8, padding: "6px 10px", gap: 8 }}>
            {showColor && (
              <input type="color" value={it.color || PROJECT_COLORS[it.id % PROJECT_COLORS.length]} onChange={e => onUpdateColor(it.id, e.target.value)}
                style={{ width: 24, height: 24, border: "none", borderRadius: 6, cursor: "pointer", padding: 0 }} />
            )}
            <span style={{ fontSize: 13, color: "#1a1a1a", flex: 1 }}>{it.name}</span>
            <button style={{ ...S.btnSecondary, padding: "2px 8px", fontSize: 11, color: "#c00" }} onClick={() => { if (confirm(`حذف "${it.name}"؟`)) onDelete(it.id); }}>حذف</button>
          </div>
        ))}
      </div>
    </div>
  );
}

function UsersCard({ profiles, assignees, meId, onUpdate }) {
  const sel = { ...S.inputBase, height: 34, fontSize: 12 };
  return (
    <div style={{ background: "#fff", border: "1px solid #eee", borderRadius: 12, padding: 16, gridColumn: "1 / -1" }}>
      <h4 style={{ fontSize: 14, fontWeight: 700, marginBottom: 6, color: "#1a1a1a" }}>المستخدمين والصلاحيات</h4>
      <div style={{ fontSize: 11, color: "#888", lineHeight: 1.7, marginBottom: 12 }}>
        لإضافة مستخدم جديد: Supabase ← Authentication ← Users ← Add user، والبريد بالشكل <b style={{ direction: "ltr", display: "inline-block" }}>username@crm.herotec.net</b> مع تفعيل Auto Confirm. بعدها هيظهر هنا تلقائياً.
        "ربط بمنفّذ مهام" بيحدد المهام اللي بتظهر للمستخدم في تاب المهام.
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {profiles.length === 0 && <div style={{ fontSize: 12, color: "#aaa" }}>لا يوجد مستخدمين</div>}
        {profiles.map(p => (
          <div key={p.id} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8, alignItems: "end", background: "#fafafa", border: "1px solid #eee", borderRadius: 10, padding: 10 }}>
            <div>
              <div style={{ fontSize: 11, color: "#999", direction: "ltr", textAlign: "right", marginBottom: 3 }}>{p.username}{p.id === meId ? " (أنت)" : ""}</div>
              <input style={sel} defaultValue={p.display_name || ""} placeholder="اسم العرض"
                onBlur={e => { const v = e.target.value.trim(); if (v !== (p.display_name || "")) onUpdate(p.id, { display_name: v || null }); }} />
            </div>
            <select style={sel} value={p.role} disabled={p.id === meId} title={p.id === meId ? "لا يمكن تغيير صلاحيتك أنت" : ""}
              onChange={e => onUpdate(p.id, { role: e.target.value })}>
              <option value="user">مستخدم عادي</option>
              <option value="admin">أدمن</option>
            </select>
            <select style={sel} value={p.assignee_id ?? ""} onChange={e => onUpdate(p.id, { assignee_id: e.target.value ? Number(e.target.value) : null })}>
              <option value="">بدون ربط بمنفّذ مهام</option>
              {assignees.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </div>
        ))}
      </div>
    </div>
  );
}

function SettingsView({ regions, jobs, specialties, activities, interests, assignees, saving, onAddLookup, onDeleteLookup, onUpdateInterestColor, onAddAssignee, onDeleteAssignee, profiles, meId, onUpdateProfile }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(270px, 1fr))", gap: 16 }}>
      <UsersCard profiles={profiles} assignees={assignees} meId={meId} onUpdate={onUpdateProfile} />
      <LookupManagerCard title="المناطق" items={regions} saving={saving}
        onAdd={n => onAddLookup("regions", n)} onDelete={id => onDeleteLookup("regions", id)} />
      <LookupManagerCard title="الوظائف" items={jobs} saving={saving}
        onAdd={n => onAddLookup("jobs", n)} onDelete={id => onDeleteLookup("jobs", id)} />
      <LookupManagerCard title="التخصصات" items={specialties} saving={saving}
        onAdd={n => onAddLookup("specialties", n)} onDelete={id => onDeleteLookup("specialties", id)} />
      <LookupManagerCard title="نشاط الشركة" items={activities} saving={saving}
        onAdd={n => onAddLookup("activities", n)} onDelete={id => onDeleteLookup("activities", id)} />
      <LookupManagerCard title="الكتب / المجالات" items={interests} saving={saving} showColor
        onAdd={n => onAddLookup("interests", n)} onDelete={id => onDeleteLookup("interests", id)} onUpdateColor={onUpdateInterestColor} />
      <LookupManagerCard title="المنفذين (المهام)" items={assignees} saving={saving}
        onAdd={onAddAssignee} onDelete={onDeleteAssignee} />
    </div>
  );
}

function AlertBadge({ date, note, done, time }) {
  const info = alertLabel(date);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    function onDocClick(e) { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); }
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, [open]);

  if (!info) return <span style={{ color: "#ccc" }}>—</span>;
  const hasNote = note && note.trim();
  const shownNote = hasNote ? (note.trim().length > 160 ? note.trim().slice(0, 160) + "…" : note.trim()) : "";
  const bg = done ? "#f0f0f0" : info.bg;
  const color = done ? "#999" : info.color;

  return (
    <span ref={wrapRef} style={{ position: "relative", display: "inline-block" }}
      onMouseEnter={() => hasNote && setOpen(true)}
      onMouseLeave={() => hasNote && setOpen(false)}>
      <span onClick={e => { if (hasNote) { e.stopPropagation(); setOpen(v => !v); } }}
        style={{
          fontSize: 10, padding: "2px 8px", borderRadius: 10, fontWeight: 700,
          background: bg, color, whiteSpace: "nowrap",
          cursor: hasNote ? "pointer" : "default", display: "inline-flex", alignItems: "center", gap: 3,
          textDecoration: done ? "line-through" : "none", opacity: done ? 0.7 : 1,
        }}>
        {done ? "✅" : "🔔"} {info.text}{time ? ` · ${time}` : ""}
        {hasNote && !done && <span style={{ width: 4, height: 4, borderRadius: "50%", background: color, display: "inline-block" }} />}
      </span>
      {open && hasNote && (
        <span style={{
          position: "absolute", bottom: "calc(100% + 6px)", right: 0, zIndex: 50,
          background: "#1a1a1a", color: "#fff", fontSize: 11, lineHeight: 1.5,
          padding: "7px 10px", borderRadius: 8, whiteSpace: "normal", width: 180,
          boxShadow: "0 4px 12px rgba(0,0,0,.25)",
        }}>
          {shownNote}
          <span style={{ position: "absolute", top: "100%", right: 10, width: 0, height: 0, borderLeft: "5px solid transparent", borderRight: "5px solid transparent", borderTop: "5px solid #1a1a1a" }} />
        </span>
      )}
    </span>
  );
}

// ── Lookup select (قائمة من جدول + إضافة سريعة) ────────────────────
function LookupSelect({ items, value, onChange, onQuickAdd, placeholder = "اختر..." }) {
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);

  // لو القيمة الحالية مش موجودة في القائمة (بيانات قديمة) نعرضها برضه
  const names = items.map(i => i.name);
  const options = value && !names.includes(value) ? [value, ...names] : names;

  async function submit() {
    const v = newName.trim();
    if (!v) return;
    const existing = items.find(i => i.name === v);
    if (existing) { onChange(existing.name); setAdding(false); setNewName(""); return; }
    setBusy(true);
    const created = await onQuickAdd(v);
    setBusy(false);
    if (created) { onChange(created.name); setAdding(false); setNewName(""); }
  }

  if (adding) {
    return (
      <div style={{ display: "flex", gap: 4 }}>
        <input autoFocus style={{ ...S.inputBase, flex: 1 }} value={newName} onChange={e => setNewName(e.target.value)}
          placeholder="اسم جديد..."
          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); submit(); } if (e.key === "Escape") { setAdding(false); setNewName(""); } }} />
        <button type="button" style={{ ...S.btnPrimary, padding: "0 10px" }} disabled={busy || !newName.trim()} onClick={submit}>{busy ? "…" : "✓"}</button>
        <button type="button" style={{ ...S.btnSecondary, padding: "0 10px" }} onClick={() => { setAdding(false); setNewName(""); }}>×</button>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", gap: 4 }}>
      <select style={{ ...S.inputBase, flex: 1 }} value={value} onChange={e => onChange(e.target.value)}>
        <option value="">{placeholder}</option>
        {options.map(n => <option key={n} value={n}>{n}</option>)}
      </select>
      <button type="button" title="إضافة جديد" style={{ ...S.btnSecondary, padding: "0 10px", fontSize: 15, fontWeight: 700, color: "#4F5BD5" }} onClick={() => setAdding(true)}>+</button>
    </div>
  );
}

// ── Generic multi-select dropdown ─────────────────────────────────
function MultiSelectPicker({ label: defaultLabel, options, selected, onChange, activeColor = "#4F5BD5", activeBg = "#EEEDFE", activeText = "#3C3489" }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    function h(e) { if (ref.current && !ref.current.contains(e.target)) setOpen(false); }
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [open]);

  const selCount = selected.length;
  const btnLabel = selCount === 0 ? defaultLabel
    : selCount === 1 ? (options.find(o => o.id === selected[0])?.label || defaultLabel)
    : `${selCount} محدد`;

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button onClick={() => setOpen(v => !v)}
        style={{ height: 36, padding: "0 12px", fontSize: 13, border: "1px solid #ddd", borderRadius: 8, background: selCount ? activeBg : "#fafafa", color: selCount ? activeText : "#444", cursor: "pointer", whiteSpace: "nowrap", fontWeight: selCount ? 700 : 400, display: "flex", alignItems: "center", gap: 6 }}>
        {btnLabel} <span style={{ fontSize: 10, color: "#888" }}>▾</span>
      </button>
      {open && (
        <div style={{ position: "absolute", top: "calc(100% + 4px)", right: 0, background: "#fff", border: "1px solid #ddd", borderRadius: 10, boxShadow: "0 4px 16px rgba(0,0,0,.12)", zIndex: 100, minWidth: 190, padding: 6, maxHeight: 280, overflowY: "auto" }}>
          {options.map(o => {
            const on = selected.includes(o.id);
            return (
              <div key={o.id} onClick={() => onChange(on ? selected.filter(x => x !== o.id) : [...selected, o.id])}
                style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 10px", borderRadius: 7, cursor: "pointer", background: on ? (o.bg || activeBg) : "transparent" }}>
                <span style={{ width: 14, height: 14, borderRadius: 3, border: `2px solid ${o.color || activeColor}`, background: on ? (o.color || activeColor) : "transparent", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                  {on && <span style={{ color: "#fff", fontSize: 9, fontWeight: 900 }}>✓</span>}
                </span>
                <span style={{ fontSize: 13, fontWeight: on ? 700 : 400, color: on ? (o.text || activeText) : "#444" }}>{o.label}</span>
              </div>
            );
          })}
          {selCount > 0 && (
            <div onClick={() => { onChange([]); setOpen(false); }} style={{ fontSize: 11, color: "#c00", textAlign: "center", padding: "6px 0 2px", cursor: "pointer", borderTop: "1px solid #eee", marginTop: 4 }}>مسح الاختيار</div>
          )}
        </div>
      )}
    </div>
  );
}

// ── لوحة الفلاتر الموحّدة ──────────────────────────────────────────
function FilterRow({ label, children }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 5 }}>
      <span style={{ fontSize: 12, color: "#666", fontWeight: 600 }}>{label}</span>
      {children}
    </div>
  );
}

function FiltersPanel({
  stageFilters, setStageFilters,
  interests, interestFilters, setInterestFilters,
  alertFilters, setAlertFilters,
  regions, regionFilters, setRegionFilters,
  jobs, jobFilters, setJobFilters,
  specialties, specialtyFilters, setSpecialtyFilters,
  activities, activityFilters, setActivityFilters,
  owners, ownerFilters, setOwnerFilters,
  showDupes, setShowDupes, dupCount,
  dateField, setDateField, dateFrom, setDateFrom, dateTo, setDateTo,
  activeCount, onClear, sortConfig, setSortConfig,
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    function h(e) { if (ref.current && !ref.current.contains(e.target)) setOpen(false); }
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [open]);

  return (
    <div ref={ref}>
      <button onClick={() => setOpen(v => !v)}
        style={{ height: 36, padding: "0 14px", fontSize: 13, border: "1px solid #ddd", borderRadius: 8, cursor: "pointer", display: "flex", alignItems: "center", gap: 6, fontWeight: activeCount > 0 ? 700 : 500, background: activeCount > 0 ? "#EEEDFE" : "#fafafa", color: activeCount > 0 ? "#3C3489" : "#444" }}>
        🔍 فلاتر
        {activeCount > 0 && <span style={{ background: "#4F5BD5", color: "#fff", borderRadius: 10, fontSize: 11, padding: "1px 7px", fontWeight: 700 }}>{activeCount}</span>}
        <span style={{ fontSize: 10, color: "#888" }}>▾</span>
      </button>
      {open && (
        <div style={{ position: "absolute", top: "calc(100% + 6px)", right: 0, zIndex: 60, background: "#fff", border: "1px solid #ddd", borderRadius: 12, boxShadow: "0 8px 24px rgba(0,0,0,.14)", padding: 16, width: "min(340px, 100%)", boxSizing: "border-box", maxHeight: "75vh", overflowY: "auto" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <FilterRow label="المرحلة">
              <MultiSelectPicker label="كل المراحل" options={STAGES.map(s => ({ id: s.id, label: s.label, color: s.color, bg: s.bg, text: s.text }))} selected={stageFilters} onChange={setStageFilters} />
              {stageFilters.length === 0 && <span style={{ fontSize: 11, color: "#999" }}>الافتراضي: بدون Closing و No Current Need</span>}
            </FilterRow>
            <FilterRow label="المجالات">
              <MultiSelectPicker label="كل المجالات" options={interests.map(i => ({ id: String(i.id), label: i.name, color: "#6B7FD4", bg: "#EEEDFE", text: "#3C3489" }))} selected={interestFilters} onChange={setInterestFilters} activeColor="#6B7FD4" activeBg="#EEEDFE" activeText="#3C3489" />
            </FilterRow>
            <FilterRow label="التنبيهات">
              <MultiSelectPicker label="كل التنبيهات" options={ALERT_OPTIONS} selected={alertFilters} onChange={setAlertFilters} activeColor="#D97706" activeBg="#FEF3C7" activeText="#92400E" />
            </FilterRow>
            <FilterRow label="المنطقة">
              <MultiSelectPicker label="كل المناطق" options={regions.map(r => ({ id: r.name, label: r.name, color: "#0891B2", bg: "#E0F2FE", text: "#0C4A6E" }))} selected={regionFilters} onChange={setRegionFilters} activeColor="#0891B2" activeBg="#E0F2FE" activeText="#0C4A6E" />
            </FilterRow>
            <FilterRow label="الوظيفة">
              <MultiSelectPicker label="كل الوظائف" options={jobs.map(j => ({ id: j.name, label: j.name, color: "#8B5CF6", bg: "#F3E8FF", text: "#4C1D95" }))} selected={jobFilters} onChange={setJobFilters} activeColor="#8B5CF6" activeBg="#F3E8FF" activeText="#4C1D95" />
            </FilterRow>
            {specialties.length > 0 && (
              <FilterRow label="التخصص">
                <MultiSelectPicker label="كل التخصصات" options={specialties.map(s => ({ id: s.name, label: s.name, color: "#059669", bg: "#D1FAE5", text: "#065F46" }))} selected={specialtyFilters} onChange={setSpecialtyFilters} activeColor="#059669" activeBg="#D1FAE5" activeText="#065F46" />
              </FilterRow>
            )}
            {activities.length > 0 && (
              <FilterRow label="نشاط الشركة">
                <MultiSelectPicker label="كل الأنشطة" options={activities.map(a => ({ id: a.name, label: a.name, color: "#D4537E", bg: "#FCE7EF", text: "#831843" }))} selected={activityFilters} onChange={setActivityFilters} activeColor="#D4537E" activeBg="#FCE7EF" activeText="#831843" />
              </FilterRow>
            )}
            {owners && owners.length > 0 && (
              <FilterRow label="المسؤول">
                <MultiSelectPicker label="كل المستخدمين"
                  options={[...owners.map(o => ({ id: o.id, label: o.display_name || o.username, color: "#0F766E", bg: "#CCFBF1", text: "#134E4A" })), { id: "__none", label: "غير معيّن", color: "#9CA3AF", bg: "#F3F4F6", text: "#374151" }]}
                  selected={ownerFilters} onChange={setOwnerFilters} activeColor="#0F766E" activeBg="#CCFBF1" activeText="#134E4A" />
              </FilterRow>
            )}
            <FilterRow label="التاريخ">
              <select style={{ ...S.inputBase, width: "auto", height: 34, fontSize: 12 }} value={dateField} onChange={e => { setDateField(e.target.value); setDateFrom(""); setDateTo(""); }}>
                <option value="">بدون</option>
                <option value="created_at">الإضافة</option>
                <option value="updated_at">آخر تعديل</option>
                <option value="alert_date">التنبيه</option>
              </select>
            </FilterRow>
            {dateField && (
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <input type="date" style={{ ...S.inputBase, flex: 1, height: 32, fontSize: 12 }} value={dateFrom} onChange={e => setDateFrom(e.target.value)} title="من تاريخ" />
                <span style={{ fontSize: 11, color: "#888" }}>←</span>
                <input type="date" style={{ ...S.inputBase, flex: 1, height: 32, fontSize: 12 }} value={dateTo} onChange={e => setDateTo(e.target.value)} title="إلى تاريخ" />
              </div>
            )}
            <FilterRow label="ترتيب الجدول">
              <select style={{ ...S.inputBase, height: 34, fontSize: 12 }} value={`${sortConfig.key}:${sortConfig.dir}`}
                onChange={e => { const [key, dir] = e.target.value.split(":"); setSortConfig({ key, dir }); }}>
                <option value="created_at:desc">الأحدث إضافة</option>
                <option value="created_at:asc">الأقدم إضافة</option>
                <option value="updated_at:desc">آخر تعديل (الأحدث)</option>
                <option value="updated_at:asc">آخر تعديل (الأقدم)</option>
                <option value="alert_date:asc">التنبيه الأقرب</option>
                <option value="name:asc">الاسم (أ ← ي)</option>
                <option value="stage:asc">المرحلة</option>
              </select>
            </FilterRow>
            <FilterRow label="الأرقام المكررة">
              <button onClick={() => setShowDupes(v => !v)}
                style={{ height: 32, padding: "0 10px", fontSize: 12, border: "1px solid #ddd", borderRadius: 8, cursor: "pointer", fontWeight: showDupes ? 700 : 400, background: showDupes ? "#FEE2E2" : "#fafafa", color: showDupes ? "#DC2626" : "#444" }}>
                🔁 {showDupes ? `مكررة (${dupCount})` : "إظهار المكرر"}
              </button>
            </FilterRow>
          </div>
          {activeCount > 0 && (
            <button style={{ ...S.btnSecondary, width: "100%", marginTop: 14, color: "#c00" }} onClick={onClear}>مسح كل الفلاتر</button>
          )}
        </div>
      )}
    </div>
  );
}

// ── Alert filter options ───────────────────────────────────────────
const ALERT_OPTIONS = [
  { id: "yesterday",   label: "أمس",            color: "#9CA3AF", bg: "#F3F4F6", text: "#374151" },
  { id: "daybefore",   label: "أول أمس",        color: "#9CA3AF", bg: "#F3F4F6", text: "#374151" },
  { id: "today",   label: "اليوم",         color: "#D97706", bg: "#FEF3C7", text: "#92400E" },
  { id: "tomorrow",label: "غداً",          color: "#2563EB", bg: "#DBEAFE", text: "#1E3A8A" },
  { id: "dayafter",    label: "بعد غد",         color: "#2563EB", bg: "#DBEAFE", text: "#1E3A8A" },
  { id: "week",    label: "هذا الأسبوع",   color: "#6B7FD4", bg: "#EEEDFE", text: "#3C3489" },
  { id: "prevweek",    label: "الأسبوع السابق", color: "#6B7FD4", bg: "#EEEDFE", text: "#3C3489" },
  { id: "overdue", label: "متأخرة",        color: "#DC2626", bg: "#FEE2E2", text: "#7F1D1D" },
  { id: "has",     label: "لها تنبيه",     color: "#555",   bg: "#f0f0f0", text: "#333"    },
  { id: "done",    label: "تم التنبيه",    color: "#3B6D11", bg: "#EAF3DE", text: "#173404" },
  { id: "notdone", label: "لم يتم بعد",   color: "#BA7517", bg: "#FAEEDA", text: "#633806" },
];

// ── قسم أكواد التفعيل داخل كارت العميل ──────────────────────────────
function ActivationCodesSection({ lead, interests, leadInterestIds, bookNames, stockByBook, issuedCodes, onIssue, messages, projects, codesReady }) {
  const leadBookNames = (leadInterestIds || [])
    .map(id => interests.find(i => i.id === id)?.name)
    .filter(n => n && bookNames.includes(n));

  const [book, setBook] = useState(leadBookNames[0] || "");
  const [qty, setQty] = useState(2);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [preview, setPreview] = useState(null); // { text, noMsg, book }

  const available = book ? (stockByBook[book]?.available || 0) : 0;

  function findCodesMessage(bookName) {
    const proj = projects.find(p => p.name === bookName);
    if (!proj) return null;
    return messages.find(m => m.tag === "كود تفعيل" && m.project_id === proj.id) || null;
  }

  async function handleIssue() {
    if (!book) return;
    setBusy(true);
    const issued = await onIssue(book, Number(qty) || 1);
    setBusy(false);
    if (!issued || issued.length === 0) return;
    const msg = findCodesMessage(book);
    if (msg) {
      setPreview({ text: buildCodesMessage(msg.body, lead, issued), noMsg: false, book });
    } else {
      setPreview({ text: null, noMsg: true, book });
    }
  }

  function copyAll() {
    const text = issuedCodes.map(c => c.code).join("\n");
    navigator.clipboard?.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <Field label="أكواد التفعيل">
      {issuedCodes.length > 0 && (
        <div style={{ background: "#F0FFF8", border: "1px solid #c8ecd8", borderRadius: 8, padding: "8px 10px", marginBottom: 8 }}>
          <div style={{ fontSize: 11, color: "#0a6640", fontWeight: 700, marginBottom: 5 }}>أكواد مُسلَّمة لهذا العميل ({issuedCodes.length})</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
            {issuedCodes.map(c => (
              <span key={c.id} style={{ fontSize: 12, fontFamily: "monospace", background: "#fff", border: "1px solid #c8ecd8", borderRadius: 6, padding: "3px 8px", direction: "ltr" }}>{c.code}</span>
            ))}
          </div>
          <button type="button" onClick={copyAll} style={{ marginTop: 6, fontSize: 11, color: "#0a6640", background: "none", border: "none", cursor: "pointer", textDecoration: "underline", padding: 0 }}>
            {copied ? "تم النسخ ✓" : "نسخ كل الأكواد"}
          </button>
        </div>
      )}
      {bookNames.length === 0 ? (
        <div style={{ fontSize: 12, color: "#aaa" }}>لا توجد كتب في المخزون بعد</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <select style={S.inputBase} value={book} onChange={e => { setBook(e.target.value); setPreview(null); }}>
            <option value="">اختر الكتاب...</option>
            {bookNames.map(b => <option key={b} value={b}>{b} — متاح {stockByBook[b]?.available || 0}</option>)}
          </select>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input type="number" min={1} style={{ ...S.inputBase, width: 70, flexShrink: 0, textAlign: "center" }} value={qty} onChange={e => setQty(e.target.value)} />
            <button type="button" style={{ ...S.btnPrimary, flex: 1, padding: "8px 14px", whiteSpace: "nowrap", opacity: busy || !book ? 0.6 : 1 }} disabled={busy || !book || !codesReady} onClick={handleIssue}>
              {busy ? "..." : !codesReady ? "جاري التحميل..." : "إصدار"}
            </button>
          </div>
        </div>
      )}
      {book && available === 0 && (
        <div style={{ marginTop: 6, fontSize: 11, color: "#DC2626" }}>⚠️ لا يوجد مخزون متاح لهذا الكتاب — استورد أكواد جديدة من شاشة "مخزون الأكواد"</div>
      )}
      {book && available > 0 && available < Number(qty) && (
        <div style={{ marginTop: 6, fontSize: 11, color: "#D97706" }}>⚠️ المتاح {available} فقط من أصل {qty} مطلوبة</div>
      )}

      {preview?.noMsg && (
        <div style={{ marginTop: 8, fontSize: 11, color: "#92400E", background: "#FEF3C7", border: "1px solid #fde8a8", borderRadius: 8, padding: "8px 10px" }}>
          ⚠️ تم إصدار الأكواد، لكن لا توجد رسالة مخصّصة لكتاب "{preview.book}" بعد. من مكتبة الرسائل، أضف رسالة بمشروع "{preview.book}" وتصنيف "كود تفعيل" فيها <b>{"{الاكواد}"}</b>، وفي المرة القادمة ستظهر الرسالة جاهزة تلقائياً. دلوقتي تقدر تنسخ الأكواد يدوياً من فوق.
        </div>
      )}
      {preview?.text && (
        <div style={{ marginTop: 8 }}>
          <div style={{ background: "#e9fce9", borderRadius: 10, padding: 12, fontSize: 12, color: "#1a3a1a", whiteSpace: "pre-wrap", lineHeight: 1.6, marginBottom: 6 }}>{preview.text}</div>
          <button type="button" style={S.btnWA} onClick={() => openWhatsAppRaw(lead.phone, preview.text)}>إرسال عبر واتساب</button>
        </div>
      )}
    </Field>
  );
}

// ── شاشة مخزون الأكواد ───────────────────────────────────────────────
function StockView({ bookNames, stockByBook, thresholdFor, onSetThreshold, onImport, onClearAvailable }) {
  if (bookNames.length === 0) {
    return <div style={{ textAlign: "center", color: "#aaa", padding: "3rem" }}>لا توجد كتب بعد — استورد أول ملف أكواد لتبدأ</div>;
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {bookNames.map(b => {
        const s = stockByBook[b] || { available: 0, issued: 0 };
        const th = thresholdFor(b);
        const low = s.available <= th;
        return (
          <div key={b} style={{ ...S.card, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", ...(low ? { borderColor: "#FCA5A5", background: "#FEF8F8" } : {}) }}>
            <div style={{ minWidth: 140, fontWeight: 700, fontSize: 14 }}>{b}</div>
            <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
              <div style={{ textAlign: "center" }}>
                <div style={{ fontSize: 20, fontWeight: 800, color: low ? "#DC2626" : "#1a9e75" }}>{s.available}</div>
                <div style={{ fontSize: 10, color: "#888" }}>متاح</div>
              </div>
              <div style={{ textAlign: "center" }}>
                <div style={{ fontSize: 20, fontWeight: 800, color: "#888" }}>{s.issued}</div>
                <div style={{ fontSize: 10, color: "#888" }}>مُسلَّم</div>
              </div>
              {low && <span style={{ fontSize: 11, background: "#FEE2E2", color: "#DC2626", padding: "3px 9px", borderRadius: 10, fontWeight: 700 }}>⚠️ مخزون منخفض</span>}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <label style={{ fontSize: 11, color: "#888" }}>حد التنبيه</label>
              <input type="number" min={0} defaultValue={th} style={{ ...S.inputBase, width: 56, textAlign: "center" }}
                onBlur={e => onSetThreshold(b, e.target.value)} />
              <button style={{ ...S.btnSecondary, padding: "6px 12px", fontSize: 12 }} onClick={() => onImport(b)}>استيراد أكواد</button>
              <button style={{ ...S.btnSecondary, padding: "6px 12px", fontSize: 12, color: s.available > 0 ? "#c00" : "#bbb" }}
                disabled={s.available === 0} title="يحذف الأكواد المتاحة فقط — المُسلَّمة للعملاء لا تتأثر"
                onClick={() => onClearAvailable(b, s.available)}>🗑 حذف المتاح</button>
            </div>
          </div>
        );
      })}
      <div>
        <button style={{ ...S.btnSecondary, padding: "8px 14px", fontSize: 12 }} onClick={() => onImport("")}>+ استيراد لكتاب جديد</button>
      </div>
    </div>
  );
}

// ── Modal استيراد أكواد من ملف Excel ────────────────────────────────
function ImportCodesModal({ book: initialBook, bookNames, saving, onImport, onClose }) {
  const [book, setBook] = useState(initialBook || "");
  const [customBook, setCustomBook] = useState("");
  const [codes, setCodes] = useState([]);
  const [fileName, setFileName] = useState("");

  const finalBook = book === "__new__" ? customBook.trim() : book;

  function handleFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = async evt => {
      try {
        const mod = await import("xlsx");
        const XLSX = mod.read ? mod : mod.default;
        const wb = XLSX.read(evt.target.result, { type: "array" });
        const sheet = wb.Sheets[wb.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(sheet, { header: 1 });
        const flat = rows.map(r => r[0]).filter(v => v !== undefined && v !== null && String(v).trim() !== "");
        setCodes(flat);
      } catch {
        setCodes([]);
      }
    };
    reader.readAsArrayBuffer(file);
  }

  function handleImport() {
    if (!finalBook) { alert("اختر أو اكتب اسم الكتاب"); return; }
    if (codes.length === 0) { alert("اختر ملف فيه أكواد أولاً"); return; }
    onImport(finalBook, codes);
    onClose();
  }

  return (
    <Modal title="استيراد أكواد تفعيل" onClose={onClose}>
      <Field label="الكتاب" required>
        <select style={S.inputBase} value={book} onChange={e => setBook(e.target.value)}>
          <option value="">اختر الكتاب...</option>
          {bookNames.map(b => <option key={b} value={b}>{b}</option>)}
          <option value="__new__">+ كتاب جديد...</option>
        </select>
        {book === "__new__" && (
          <input style={{ ...S.inputBase, marginTop: 6 }} value={customBook} onChange={e => setCustomBook(e.target.value)} placeholder="اسم الكتاب الجديد" />
        )}
      </Field>
      <Field label="ملف الأكواد (Excel)" required>
        <input type="file" accept=".xlsx,.xls,.csv" onChange={handleFile} style={{ fontSize: 13 }} />
        {fileName && <div style={{ fontSize: 11, color: "#888", marginTop: 5 }}>{fileName} — {codes.length} كود تم اكتشافه</div>}
      </Field>
      <div style={{ fontSize: 11, color: "#888", marginBottom: 8 }}>يُفترض أن يحتوي العمود الأول في أول ورقة على كود واحد في كل سطر.</div>
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 12 }}>
        <button style={S.btnSecondary} onClick={onClose}>إلغاء</button>
        <button style={{ ...S.btnPrimary, opacity: saving ? 0.7 : 1 }} disabled={saving || codes.length === 0 || !finalBook} onClick={handleImport}>
          {saving ? "جاري الاستيراد..." : `استيراد ${codes.length || ""} كود`}
        </button>
      </div>
    </Modal>
  );
}

// ── Modal التعديل الجماعي لحقل واحد ─────────────────────────────────
const BULK_EDIT_FIELDS = [
  { id: "stage",     label: "المرحلة" },
  { id: "region",    label: "المنطقة" },
  { id: "job",       label: "الوظيفة" },
  { id: "specialty", label: "التخصص" },
  { id: "activity",  label: "نشاط الشركة" },
];

function BulkEditModal({ leads, regions, jobs, specialties, activities, owners, initialField, saving, onApply, onClose }) {
  const [field, setField] = useState(initialField || "stage");
  const fields = owners ? [...BULK_EDIT_FIELDS, { id: "owner_id", label: "المسؤول (تعيين لمستخدم)" }] : BULK_EDIT_FIELDS;
  const [value, setValue] = useState("");

  function handleField(f) { setField(f); setValue(""); }

  const valueOptions =
    field === "stage"     ? STAGES.map(s => ({ id: s.id, label: s.label })) :
    field === "region"    ? regions.map(r => ({ id: r.name, label: r.name })) :
    field === "job"       ? jobs.map(j => ({ id: j.name, label: j.name })) :
    field === "specialty" ? specialties.map(s => ({ id: s.name, label: s.name })) :
                             field === "owner_id" ? (owners || []).map(o => ({ id: o.id, label: o.display_name || o.username })) :
                             activities.map(a => ({ id: a.name, label: a.name }));

  return (
    <Modal title={`تعديل جماعي — ${leads.length} عميل`} onClose={onClose}>
      <Field label="الحقل المطلوب تعديله">
        <select style={S.inputBase} value={field} onChange={e => handleField(e.target.value)}>
          {fields.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
        </select>
      </Field>
      <Field label="القيمة الجديدة">
        <select style={S.inputBase} value={value} onChange={e => setValue(e.target.value)}>
          <option value="">اختر...</option>
          {valueOptions.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
      </Field>
      <div style={{ fontSize: 12, color: "#888", marginBottom: 14, background: "#FFF8E1", border: "1px solid #FDE68A", borderRadius: 8, padding: "8px 10px" }}>
        ⚠️ سيتم استبدال قيمة هذا الحقل لكل العملاء المحددين ({leads.length}) بالقيمة المختارة.
      </div>
      <button style={{ ...S.btnPrimary, width: "100%" }} disabled={saving || !value} onClick={() => onApply(field, value)}>
        {saving ? "جاري التطبيق..." : `تطبيق على ${leads.length} عميل`}
      </button>
    </Modal>
  );
}

// ── Modal الإرسال الجماعي ────────────────────────────────────────────
function BulkSendModal({ leads, messages, projects, onStageAdvance, onDone, onClose }) {
  const [selectedMsg, setSelectedMsg] = useState(null);
  const [projFilter, setProjFilter] = useState("");
  const [sentIds, setSentIds] = useState(() => new Set());

  const filtered = projFilter ? messages.filter(m => String(m.project_id) === projFilter) : messages;

  function send(lead) {
    sendWA(lead.phone, selectedMsg.body, lead, onStageAdvance);
    setSentIds(prev => new Set(prev).add(lead.id));
    onDone(lead.id);
  }

  if (!selectedMsg) {
    return (
      <Modal title={`إرسال جماعي لـ ${leads.length} عميل`} onClose={onClose}>
        <div style={{ fontSize: 12, color: "#888", marginBottom: 10 }}>اختر الرسالة اللي عايز تبعتها، وبعدين تقدر تفتحها لكل عميل بضغطة واحدة.</div>
        {projects.length > 0 && (
          <select style={{ ...S.inputBase, marginBottom: 10 }} value={projFilter} onChange={e => setProjFilter(e.target.value)}>
            <option value="">كل المشروعات</option>
            {projects.map(p => <option key={p.id} value={String(p.id)}>{p.name}</option>)}
          </select>
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 360, overflowY: "auto" }}>
          {filtered.length === 0 && <div style={{ fontSize: 13, color: "#aaa", textAlign: "center", padding: "1rem" }}>لا توجد رسائل</div>}
          {filtered.map(m => {
            const proj = projects.find(p => p.id === m.project_id);
            return (
              <div key={m.id} onClick={() => setSelectedMsg(m)} style={{ cursor: "pointer", background: "#f8f9fa", border: "1px solid #eee", borderRadius: 10, padding: "10px 12px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 3, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 13, fontWeight: 700 }}>{m.title}</span>
                  {proj && <span style={{ fontSize: 10, padding: "1px 7px", borderRadius: 8, background: projBg(proj), color: projColor(proj), fontWeight: 600 }}>{proj.name}</span>}
                </div>
                <div style={{ fontSize: 11, color: "#777", lineHeight: 1.5 }}>{m.body.substring(0, 80)}…</div>
              </div>
            );
          })}
        </div>
        <div style={{ marginTop: 12, textAlign: "left" }}><button style={S.btnSecondary} onClick={onClose}>إغلاق</button></div>
      </Modal>
    );
  }

  const remaining = leads.filter(l => !sentIds.has(l.id)).length;

  return (
    <Modal title={`إرسال: ${selectedMsg.title}`} onClose={onClose}>
      <div style={{ fontSize: 11, color: "#185FA5", background: "#E6F1FB", borderRadius: 8, padding: "6px 10px", marginBottom: 10 }}>
        ℹ️ اضغط "إرسال" لكل عميل على حدة — واتساب هيفتح برسالة جاهزة، وإنت تأكد الإرسال من جوه واتساب.
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 360, overflowY: "auto" }}>
        {leads.map(l => {
          const sent = sentIds.has(l.id);
          return (
            <div key={l.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, background: sent ? "#F0FFF8" : "#f8f9fa", border: "1px solid " + (sent ? "#c8ecd8" : "#eee"), borderRadius: 10, padding: "8px 12px" }}>
              <div style={{ fontSize: 13, fontWeight: 700, textDecoration: sent ? "line-through" : "none", color: sent ? "#aaa" : "#1a1a1a" }}>
                {l.nickname || l.name || l.phone}
                <span style={{ fontSize: 11, fontWeight: 400, color: "#999", marginRight: 6 }}> — {l.phone}</span>
              </div>
              {sent
                ? <span style={{ fontSize: 11, color: "#0a6640", fontWeight: 700 }}>تم الفتح ✓</span>
                : <button style={S.btnWA} onClick={() => send(l)}>إرسال</button>}
            </div>
          );
        })}
      </div>
      <div style={{ marginTop: 12, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span style={{ fontSize: 12, color: "#888" }}>{remaining > 0 ? `باقي ${remaining}` : "تم إرسال الكل ✓"}</span>
        <div style={{ display: "flex", gap: 8 }}>
          <button style={S.btnSecondary} onClick={() => setSelectedMsg(null)}>تغيير الرسالة</button>
          <button style={S.btnPrimary} onClick={onClose}>إغلاق</button>
        </div>
      </div>
    </Modal>
  );
}

// ── Lead Modal ─────────────────────────────────────────────────────
function LeadModal({ lead, messages, projects, interests, regions, jobs, specialties, activities, onQuickAddRegion, onQuickAddJob, onQuickAddSpecialty, onQuickAddActivity, onSave, onClose, loading, onManageInterests, onStageAdvance, bookNames, stockByBook, issuedCodes, onIssueCodes, codesReady, me, owners, notes, notesLoading, onAddNote, onDeleteNote }) {
  const isEdit = !!lead?.id;

  // تاريخ تنبيه تلقائي بعد يومين من اليوم للـ leads الجدد (بالتوقيت المحلي)
  const defaultAlertDate = (() => {
    if (isEdit) return lead?.alert_date || "";
    const d = new Date(); d.setDate(d.getDate() + 2);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  })();

  const [form, setForm] = useState({
    nickname:  lead?.nickname  || "",
    phone:     lead?.phone     || "",
    email:     lead?.email     || "",
    name:      lead?.name      || "",
    job:       lead?.job       || "",
    specialty: lead?.specialty || "",
    activity:  lead?.activity  || "",
    company:   lead?.company   || "",
    region:    lead?.region    || "",
    address:   lead?.address   || "",
    phone2:    lead?.phone2    || "",
    website:   lead?.website   || "",
    owner_id:  lead ? (lead.owner_id || "") : (me?.id || ""),
    firstNote: "",
    stage:     lead?.stage     || "lead",
    comment:   lead?.comment   || "",
    alert_date: defaultAlertDate,
    alert_time: lead?.alert_time || "",
    alert_note: lead?.alert_note || "",
    alert_done: lead?.alert_done || false,
    interests:  lead?.interests  || [],
  });
  const [selectedMsg, setSelectedMsg] = useState(() => !isEdit ? (messages.find(m => m.tag === "Lead") || messages[0] || null) : null);
  const [showPicker, setShowPicker] = useState(!isEdit);

  // ── طرق الإدخال (إضافة جديدة فقط): يدوي / صورة / لصق ذكي ──
  const [method, setMethod] = useState("manual");
  const [busy, setBusy] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [quick, setQuick] = useState(null);   // { source, flags }
  const [inputErr, setInputErr] = useState("");
  const imgRef = useRef(null);
  const listOptions = () => ({
    jobs: (jobs || []).map(x => x.name), specialties: (specialties || []).map(x => x.name),
    activities: (activities || []).map(x => x.name), regions: (regions || []).map(x => x.name),
  });
  function applyExtracted(fields, source, flags = []) {
    const patch = {};
    ["nickname", "name", "phone", "phone2", "email", "job", "specialty", "activity", "company", "region", "address", "website"].forEach(k => {
      const v = typeof fields?.[k] === "string" ? fields[k].trim() : "";
      if (v) patch[k] = v;
    });
    if (!Object.keys(patch).length) { setInputErr("ملقتش بيانات واضحة — جرّب صورة أو نص أوضح."); return false; }
    setForm(f => ({ ...f, ...patch }));
    setQuick({ source, flags }); setInputErr("");
    return true;
  }
  function applyQR(qr) {
    const jobHit = qr.jobText ? (jobs || []).find(j => j.name.trim().toLowerCase() === qr.jobText.trim().toLowerCase()) : null;
    applyExtracted({ ...qr, job: jobHit?.name || "" }, "qr", qr.phone ? [] : ["phone_missing"]);
  }
  async function runAI(payload) {
    const { data, error } = await supabase.functions.invoke("card-extract", { body: { ...payload, options: listOptions() } });
    if (error) {
      let detail = error.message || "";
      try { const b = await error.context?.json?.(); if (b?.error) detail = b.error; } catch { /* ignore */ }
      throw new Error((error.context?.status ? `[${error.context.status}] ` : "") + detail);
    }
    if (data?.error) throw new Error(data.error);
    return data;
  }
  async function handleImageFile(e) {
    const file = e.target.files?.[0]; e.target.value = "";
    if (!file) return;
    setInputErr("");
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) { setInputErr("نوع الملف غير مدعوم — المسموح JPG أو PNG أو WebP فقط (صور HEIC حوّلها لـ JPG الأول)."); return; }
    if (file.size > 10 * 1024 * 1024) { setInputErr("الصورة أكبر من 10 ميجا — صغّرها أو صوّرها بدقة أقل."); return; }
    setBusy(true);
    try {
      const { canvas, base64 } = await prepareImage(file);          // لو الملف مش صورة سليمة بيفشل هنا
      const qrText = await decodeQR(canvas, true);                  // QR الأول (مجاني ومن غير إرسال)
      const qr = qrText ? parseContactQR(qrText) : null;
      if (qr && (qr.phone || qr.email || qr.name)) { applyQR(qr); return; }
      const data = await runAI({ image_base64: base64, mime: "image/jpeg" });
      applyExtracted(data.fields, "card", data.flags);
    } catch (err) {
      console.error(err);
      setInputErr("تعذّرت قراءة الصورة: " + (err?.message || err));
    } finally { setBusy(false); }
  }
  function handleQRText(text) {
    setQrOpen(false);
    const qr = parseContactQR(text);
    if (qr && (qr.phone || qr.email || qr.name)) { applyQR(qr); return; }
    if (/^https?:\/\/\S+$/i.test(text.trim())) {
      applyExtracted({ website: text.trim() }, "qr", ["website"]);
      setInputErr("الـ QR فيه رابط بس — ضفته في خانة الموقع، والباقي كمّله بصورة الكارت أو يدوي.");
      return;
    }
    setInputErr("الـ QR ده مش بيانات اتصال (المدعوم: vCard / MECARD / رابط واتساب).");
  }
  async function extractPaste(mode) {
    const text = pasteText.trim();
    if (!text) return;
    setInputErr(""); setBusy(true);
    try {
      if (mode === "ai") {
        try {
          const data = await runAI({ text });
          applyExtracted(data.fields, "ai", data.flags);
          return;
        } catch (err) {
          console.error(err);
          const r = extractFromText(text, listOptions());
          if (applyExtracted(r.fields, "local", r.flags)) setInputErr("الاستخراج الذكي مش متاح دلوقتي (" + (err?.message || err).toString().slice(0, 80) + ") — اتعمل استخراج محلي بدله، راجع الحقول.");
          return;
        }
      }
      const r = extractFromText(text, listOptions());
      applyExtracted(r.fields, "local", r.flags);
    } finally { setBusy(false); }
  }
  const [projFilter, setProjFilter] = useState("");
  const set = k => e => setForm(f => ({ ...f, [k]: e.target.value }));

  function handleSave(noSend) {
    if (!form.nickname.trim() || !form.phone.trim()) { alert("اسم الشهرة ورقم الموبايل مطلوبين"); return; }
    onSave(form, noSend === true ? null : selectedMsg);
  }

  const filteredMsgs = projFilter ? messages.filter(m => String(m.project_id) === projFilter) : messages;
  const preview = selectedMsg ? buildMessage(selectedMsg.body, form) : "";
  // آخر رسالة في المتابعة هي اللي بتظهر مكان الملاحظة القصيرة القديمة
  const lastNote = (notes && notes.length ? notes[notes.length - 1].body : (isEdit ? lead?.last_note : form.firstNote)) || "";

  return (
    <Modal title={isEdit ? "تعديل العميل" : "إضافة Lead جديد"} onClose={onClose}>
      {!isEdit && (
        <div style={{ border: "1px solid #E5E7EB", borderRadius: 10, padding: 10, marginBottom: 12, background: "#FAFAFA" }}>
          <div style={{ fontSize: 12, color: "#6B7280", marginBottom: 6 }}>طريقة الإدخال</div>
          <div style={{ display: "flex", gap: 6 }}>
            {[["manual", "✍️ يدوي"], ["image", "🖼️ صورة"], ["paste", "📋 لصق ذكي"]].map(([id, label]) => (
              <button key={id} type="button" onClick={() => { setMethod(id); setInputErr(""); setQrOpen(false); }}
                style={{ flex: 1, padding: "8px 6px", borderRadius: 8, fontSize: 13, cursor: "pointer", fontFamily: "inherit",
                  border: method === id ? "1.5px solid #4F5BD5" : "1px solid #D1D5DB", background: method === id ? "#EEF0FF" : "#fff",
                  color: method === id ? "#3730A3" : "#374151", fontWeight: method === id ? 600 : 400 }}>{label}</button>
            ))}
          </div>

          {method === "manual" && <div style={{ fontSize: 12, color: "#9CA3AF", marginTop: 8 }}>اكتب البيانات في الحقول تحت.</div>}

          {method === "image" && (
            <div style={{ marginTop: 10 }}>
              {qrOpen ? (
                <QRScanner onResult={handleQRText} onCancel={() => setQrOpen(false)} onError={msg => { setQrOpen(false); setInputErr(msg); }} />
              ) : (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                    <button type="button" style={{ ...S.btnSecondary, opacity: busy ? 0.6 : 1 }} disabled={busy} onClick={() => imgRef.current?.click()}>📎 رفع صورة</button>
                    <button type="button" style={{ ...S.btnSecondary, opacity: busy ? 0.6 : 1 }} disabled={busy} onClick={() => { setInputErr(""); setQrOpen(true); }}>🔳 مسح QR</button>
                  </div>
                  <input ref={imgRef} type="file" accept="image/jpeg,image/png,image/webp" style={{ display: "none" }} onChange={handleImageFile} />
                  <div style={{ fontSize: 11, color: "#9CA3AF", marginTop: 6, lineHeight: 1.7 }}>
                    الصيغ: JPG / PNG / WebP — حتى 10 ميجا. صورة الكارت بتتقرا بالذكاء الاصطناعي، وأي QR جواها بيتقرا الأول من غير إرسال أي حاجة.
                  </div>
                  {busy && <div style={{ fontSize: 12, color: "#4F5BD5", marginTop: 6 }}>⏳ جاري القراءة…</div>}
                </>
              )}
            </div>
          )}

          {method === "paste" && (
            <div style={{ marginTop: 10 }}>
              <textarea style={{ ...S.inputBase, minHeight: 130, resize: "vertical", boxSizing: "border-box" }} maxLength={8000} value={pasteText}
                onChange={e => setPasteText(e.target.value)} placeholder="الصق هنا أي نص فيه بيانات الشخص: تذكرة دعم، رسالة، توقيع إيميل…" />
              <div style={{ fontSize: 11, color: "#9CA3AF", textAlign: "left", direction: "ltr" }}>{pasteText.length} / 8000</div>
              <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                <button type="button" style={{ ...S.btnPrimary, flex: 1, opacity: busy || !pasteText.trim() ? 0.6 : 1 }} disabled={busy || !pasteText.trim()} onClick={() => extractPaste("ai")}>{busy ? "⏳ جاري…" : "✨ استخراج ذكي"}</button>
                <button type="button" style={{ ...S.btnSecondary, flex: 1, opacity: busy || !pasteText.trim() ? 0.6 : 1 }} disabled={busy || !pasteText.trim()} onClick={() => extractPaste("local")}>⚙️ استخراج محلي</button>
              </div>
              <div style={{ fontSize: 11, color: "#9CA3AF", marginTop: 6, lineHeight: 1.7 }}>
                «الذكي» بيبعت النص لخدمة Gemini وبيفهم النص الحر. «المحلي» بيشتغل في المتصفح بدون إرسال أي حاجة (بيلقط الأرقام والإيميل والموقع والسطور اللي لها عنوان). لو النص فيه بيانات حساسة استخدم المحلي.
              </div>
            </div>
          )}

          {inputErr && <div style={{ marginTop: 8, fontSize: 12, color: "#B91C1C", lineHeight: 1.7 }}>⚠️ {inputErr}</div>}
          {quick && (
            <div style={{ marginTop: 8, background: "#FEF9C3", border: "1px solid #FDE047", borderRadius: 8, padding: "8px 12px", fontSize: 12, color: "#713F12", lineHeight: 1.7 }}>
              ⚡ تمت التعبئة من {({ qr: "الـ QR", card: "صورة الكارت", ai: "النص (ذكي)", local: "النص (محلي)" })[quick.source]} — <b>راجع الحقول قبل الحفظ</b>، خصوصاً الموبايل.
              {quick.flags?.length > 0 && <div>⚠️ محتاج مراجعة: {quick.flags.map(f => QUICK_FLAG_LABELS[f] || f).join("، ")}</div>}
            </div>
          )}
        </div>
      )}
      {/* ── بيانات أساسية ── */}
      <Field label="اسم الشهرة" required><input style={S.inputBase} value={form.nickname} onChange={set("nickname")} placeholder="مثال: أ. محمد" /></Field>
      <Field label="رقم الموبايل" required><input style={S.inputBase} value={form.phone} onChange={set("phone")} placeholder="01x xxxx xxxx" /></Field>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        <Field label="رقم تاني"><input style={{ ...S.inputBase, direction: "ltr", textAlign: "right" }} value={form.phone2} onChange={set("phone2")} placeholder="اختياري" /></Field>
        <Field label="الموقع الإلكتروني">
          <input style={{ ...S.inputBase, direction: "ltr", textAlign: "right" }} value={form.website} onChange={set("website")} placeholder="example.com" />
          {form.website.trim() && (
            <a href={/^https?:\/\//i.test(form.website.trim()) ? form.website.trim() : "https://" + form.website.trim()} target="_blank" rel="noopener noreferrer" style={{ fontSize: 11, color: "#4F5BD5" }}>فتح الموقع ↗</a>
          )}
        </Field>
      </div>
      <Field label="المرحلة">
        <select style={S.inputBase} value={form.stage} onChange={e => {
          const v = e.target.value;
          setForm(f => ({ ...f, stage: v, ...(v === "closing" && f.stage !== "closing" ? { alert_date: "", alert_time: "", alert_done: false } : {}) }));
        }}>
          {STAGES.map(s => <option key={s.id} value={s.id}>{s.label}{s.hidden ? " ◉" : ""}</option>)}
        </select>
        {form.stage === "no_current_need" && (
          <div style={{ marginTop: 6, fontSize: 11, color: "#6B7280", background: "#F3F4F6", border: "1px solid #e5e7eb", borderRadius: 7, padding: "6px 10px" }}>
            ⚠️ هذا العميل لن يظهر في العرض الافتراضي — يظهر فقط عند تحديده من فلتر المراحل
          </div>
        )}
      </Field>
      {owners && (
        <Field label="المسؤول عن العميل">
          <select style={S.inputBase} value={form.owner_id} onChange={set("owner_id")}>
            <option value="">غير معيّن</option>
            {owners.map(o => <option key={o.id} value={o.id}>{o.display_name || o.username}</option>)}
          </select>
        </Field>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        <Field label="الاسم الكامل"><input style={S.inputBase} value={form.name} onChange={set("name")} placeholder="اختياري" /></Field>
        <Field label="البريد الإلكتروني"><input type="email" style={{ ...S.inputBase, direction: "ltr", textAlign: "right" }} value={form.email} onChange={set("email")} placeholder="name@example.com" /></Field>
        <Field label="الوظيفة">
          <LookupSelect items={jobs} value={form.job} onChange={v => setForm(f => ({ ...f, job: v, specialty: v === "طبيب" ? f.specialty : "" }))} onQuickAdd={onQuickAddJob} placeholder="اختر الوظيفة" />
        </Field>
        <Field label="المنطقة">
          <LookupSelect items={regions} value={form.region} onChange={v => setForm(f => ({ ...f, region: v }))} onQuickAdd={onQuickAddRegion} placeholder="اختر المنطقة" />
        </Field>
      </div>
      {form.job === "طبيب" && (
        <Field label="التخصص">
          <LookupSelect items={specialties} value={form.specialty} onChange={v => setForm(f => ({ ...f, specialty: v }))} onQuickAdd={onQuickAddSpecialty} placeholder="اختر التخصص" />
        </Field>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        <Field label="اسم الشركة"><input style={S.inputBase} value={form.company} onChange={set("company")} placeholder="اختياري" /></Field>
        <Field label="نشاط الشركة">
          <LookupSelect items={activities} value={form.activity} onChange={v => setForm(f => ({ ...f, activity: v }))} onQuickAdd={onQuickAddActivity} placeholder="اختر النشاط" />
        </Field>
      </div>
      <Field label="العنوان"><input style={S.inputBase} value={form.address} onChange={set("address")} placeholder="اختياري" /></Field>
      <Field label="المتابعة">
        {isEdit ? (
          <NotesChat notes={notes || []} loading={notesLoading} meId={me?.id} isAdmin={me?.role === "admin"} onAdd={onAddNote} onDelete={onDeleteNote} />
        ) : (
          <textarea style={{ ...S.inputBase, height: 60, resize: "vertical" }} value={form.firstNote} onChange={set("firstNote")} placeholder="أول متابعة (اختياري) — هتظهر في المحادثة بعد الحفظ" />
        )}
      </Field>
      <Field label="مجالات الاهتمام">
        <InterestPicker interests={interests} selected={form.interests} onChange={v => setForm(f => ({ ...f, interests: v }))} onManage={onManageInterests} />
      </Field>
      {isEdit && (
        <ActivationCodesSection
          lead={lead} interests={interests} leadInterestIds={form.interests}
          bookNames={bookNames} stockByBook={stockByBook}
          issuedCodes={issuedCodes} onIssue={onIssueCodes} codesReady={codesReady}
          messages={messages} projects={projects} />
      )}
      <Field label="ملاحظات"><textarea style={{ ...S.inputBase, height: 60, resize: "vertical" }} value={form.comment} onChange={set("comment")} placeholder="اختياري" /></Field>
      <Field label="تاريخ التنبيه / المتابعة">
        <div style={{ display: "flex", gap: 8 }}>
          <input type="date" style={{ ...S.inputBase, flex: 1, minWidth: 0 }} value={form.alert_date} onChange={set("alert_date")} min={todayStr()} />
          <input type="time" style={{ ...S.inputBase, width: 110, flexShrink: 0 }} value={form.alert_time} onChange={set("alert_time")} title="وقت التنبيه (اختياري)" />
        </div>
        {form.alert_date && (
          <>
            <div style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 10 }}>
              <AlertBadge date={form.alert_date} time={form.alert_time} note={lastNote} done={form.alert_done} />
              <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", fontSize: 12, color: "#555" }}>
                <input type="checkbox" checked={!!form.alert_done}
                  onChange={e => setForm(f => ({ ...f, alert_done: e.target.checked }))}
                  style={{ width: 15, height: 15, cursor: "pointer", accentColor: "#3B6D11" }} />
                تم التنبيه
              </label>
            </div>
            {form.alert_time && (
              <button type="button" style={{ ...S.btnSecondary, marginTop: 8, fontSize: 12 }}
                onClick={() => downloadICS({ title: `متابعة: ${form.nickname || form.name || ""}`, date: form.alert_date, time: form.alert_time, note: [lastNote, form.phone && `موبايل: ${form.phone}`].filter(Boolean).join("\n") })}>
                📅 أضف لتقويم الموبايل (تذكير بصوت)
              </button>
            )}
          </>
        )}
      </Field>

      {!isEdit && (
        <div style={{ marginTop: 4, borderTop: "1px solid #eee", paddingTop: 12 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
            <span style={{ fontSize: 12, color: "#444", fontWeight: 700 }}>رسالة واتساب عند الحفظ</span>
            <button style={{ fontSize: 11, color: "#4F5BD5", background: "none", border: "none", cursor: "pointer", textDecoration: "underline" }} onClick={() => setShowPicker(v => !v)}>
              {showPicker ? "إخفاء" : "تغيير الرسالة"}
            </button>
          </div>
          {showPicker && (
            <>
              {projects.length > 0 && (
                <select style={{ ...S.inputBase, marginBottom: 8 }} value={projFilter} onChange={e => setProjFilter(e.target.value)}>
                  <option value="">كل المشروعات</option>
                  {projects.map(p => <option key={p.id} value={String(p.id)}>{p.name}</option>)}
                </select>
              )}
              <div style={{ display: "flex", flexDirection: "column", gap: 7, marginBottom: 10, maxHeight: 200, overflowY: "auto" }}>
                {filteredMsgs.length === 0 && <div style={{ fontSize: 12, color: "#aaa", textAlign: "center", padding: 10 }}>لا توجد رسائل</div>}
                {filteredMsgs.map(m => {
                  const sel = selectedMsg?.id === m.id;
                  const proj = projects.find(p => p.id === m.project_id);
                  return (
                    <div key={m.id} onClick={() => { setSelectedMsg(m); setShowPicker(false); }}
                      style={{ border: sel ? "2px solid #4F5BD5" : "1px solid #e0e0e0", borderRadius: 10, padding: "9px 12px", cursor: "pointer", background: sel ? "#f0f1ff" : "#fafafa" }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 3, gap: 6 }}>
                        <span style={{ fontSize: 13, fontWeight: 700, color: sel ? "#4F5BD5" : "#1a1a1a" }}>{m.title}</span>
                        <div style={{ display: "flex", gap: 4 }}>
                          {proj && <span style={{ fontSize: 10, padding: "2px 7px", borderRadius: 8, background: projBg(proj), color: projColor(proj), fontWeight: 600 }}>{proj.name}</span>}
                          <span style={{ fontSize: 10, padding: "2px 7px", borderRadius: 8, background: "#E6F1FB", color: "#185FA5", fontWeight: 600 }}>{m.tag}</span>
                        </div>
                      </div>
                      <div style={{ fontSize: 11, color: "#777", lineHeight: 1.5 }}>{m.body.substring(0, 80)}{m.body.length > 80 ? "…" : ""}</div>
                      {sel && <div style={{ marginTop: 4, fontSize: 11, color: "#4F5BD5", fontWeight: 700 }}>✓ محددة</div>}
                    </div>
                  );
                })}
                <div onClick={() => { setSelectedMsg(null); setShowPicker(false); }} style={{ border: !selectedMsg ? "2px solid #aaa" : "1px solid #e0e0e0", borderRadius: 10, padding: "9px 12px", cursor: "pointer", background: "#fafafa", fontSize: 12, color: "#888", textAlign: "center" }}>بدون رسالة واتساب</div>
              </div>
            </>
          )}
          {selectedMsg && !showPicker && (
            <div style={{ background: "#e9fce9", border: "1px solid #b7f0d8", borderRadius: 10, padding: "10px 13px", marginBottom: 10 }}>
              <div style={{ fontSize: 11, color: "#0a6640", fontWeight: 700, marginBottom: 5, display: "flex", justifyContent: "space-between" }}>
                <span>📱 معاينة: {selectedMsg.title}</span>
                <button style={{ fontSize: 10, color: "#4F5BD5", background: "none", border: "none", cursor: "pointer", textDecoration: "underline" }} onClick={() => setShowPicker(true)}>تغيير</button>
              </div>
              <div style={{ fontSize: 12, color: "#1a4a2a", lineHeight: 1.7, whiteSpace: "pre-wrap" }}>{preview}</div>
            </div>
          )}
        </div>
      )}
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 12, flexWrap: "wrap" }}>
        <button style={S.btnSecondary} onClick={onClose}>إلغاء</button>
        {!isEdit && selectedMsg && (
          <button style={{ ...S.btnSecondary, opacity: loading ? 0.7 : 1 }} onClick={() => handleSave(true)} disabled={loading}>💾 حفظ بدون إرسال</button>
        )}
        <button style={{ ...S.btnPrimary, opacity: loading ? 0.7 : 1 }} onClick={() => handleSave()} disabled={loading}>
          {loading ? "جاري الحفظ..." : isEdit ? "حفظ التعديلات" : selectedMsg ? "حفظ وإرسال WhatsApp" : "حفظ"}
        </button>
      </div>
    </Modal>
  );
}

function SendWAModal({ lead, messages, projects, onClose, onStageAdvance }) {
  const [projFilter, setProjFilter] = useState("");
  const filtered = projFilter ? messages.filter(m => String(m.project_id) === projFilter) : messages;
  return (
    <Modal title={`إرسال لـ ${lead.nickname || lead.name || lead.phone}`} onClose={onClose}>
      {projects.length > 0 && (
        <select style={{ ...S.inputBase, marginBottom: 10 }} value={projFilter} onChange={e => setProjFilter(e.target.value)}>
          <option value="">كل المشروعات</option>
          {projects.map(p => <option key={p.id} value={String(p.id)}>{p.name}</option>)}
        </select>
      )}
      {(lead.stage === "lead" || lead.stage === "qualification") && (
        <div style={{ fontSize: 11, color: "#185FA5", background: "#E6F1FB", borderRadius: 8, padding: "6px 10px", marginBottom: 10 }}>
          ℹ️ بعد الإرسال سيتحول العميل تلقائياً إلى <strong>Send Demo</strong>
        </div>
      )}
      <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 360, overflowY: "auto" }}>
        {filtered.length === 0 && <div style={{ fontSize: 13, color: "#aaa", textAlign: "center", padding: "1rem" }}>لا توجد رسائل</div>}
        {filtered.map(m => {
          const proj = projects.find(p => p.id === m.project_id);
          return (
            <div key={m.id} style={{ background: "#f8f9fa", border: "1px solid #eee", borderRadius: 10, padding: "10px 12px", display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10 }}>
              <div style={{ flex: 1 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 3, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 13, fontWeight: 700 }}>{m.title}</span>
                  {proj && <span style={{ fontSize: 10, padding: "1px 7px", borderRadius: 8, background: projBg(proj), color: projColor(proj), fontWeight: 600 }}>{proj.name}</span>}
                </div>
                <div style={{ fontSize: 11, color: "#777", lineHeight: 1.5 }}>{m.body.substring(0, 70)}…</div>
              </div>
              <button style={S.btnWA} onClick={() => {
                sendWA(lead.phone, m.body, lead, onStageAdvance);
                onClose();
              }}>إرسال</button>
            </div>
          );
        })}
      </div>
      <div style={{ marginTop: 12, textAlign: "left" }}><button style={S.btnSecondary} onClick={onClose}>إغلاق</button></div>
    </Modal>
  );
}

function MsgModal({ msg, projects, onSave, onClose, loading, onManageProjects }) {
  const [form, setForm] = useState({ title: msg?.title || "", tag: msg?.tag || "Lead", body: msg?.body || "", project_id: msg?.project_id ? String(msg.project_id) : "" });
  const [preview, setPreview] = useState("");
  const set = k => e => setForm(f => ({ ...f, [k]: e.target.value }));
  return (
    <Modal title={msg?.id ? "تعديل الرسالة" : "رسالة جديدة"} onClose={onClose}>
      <Field label="عنوان الرسالة" required><input style={S.inputBase} value={form.title} onChange={set("title")} placeholder="مثال: رسالة ترحيب" /></Field>
      <Field label="المشروع">
        <select style={S.inputBase} value={form.project_id} onChange={set("project_id")}>
          <option value="">بدون مشروع</option>
          {projects.map(p => <option key={p.id} value={String(p.id)}>{p.name}</option>)}
        </select>
        <button type="button" onClick={onManageProjects} style={{ fontSize: 11, color: "#4F5BD5", background: "none", border: "none", cursor: "pointer", textDecoration: "underline", padding: 0, marginTop: 5 }}>+ إدارة الكتب / المجالات</button>
      </Field>
      <Field label="التصنيف">
        <select style={S.inputBase} value={form.tag} onChange={set("tag")}>
          {["Lead","Qualification","Demo","Needs Analysis","Proposal","Negotiation","Closing","كود تفعيل","عام"].map(t => <option key={t}>{t}</option>)}
        </select>
        {form.tag === "كود تفعيل" && (
          <div style={{ marginTop: 6, fontSize: 11, color: "#185FA5", background: "#E6F1FB", borderRadius: 7, padding: "6px 10px" }}>
            ℹ️ هذه الرسالة هي رسالة الأكواد الخاصة بمشروع "{projects.find(p => String(p.id) === form.project_id)?.name || "—"}" — اختر المشروع فوق بحيث يطابق اسم الكتاب بالضبط.
          </div>
        )}
      </Field>
      <Field label="نص الرسالة" required>
        <textarea style={{ ...S.inputBase, height: 110, resize: "vertical" }} value={form.body} onChange={set("body")} placeholder="اكتب نص الرسالة..." />
        <div style={{ fontSize: 11, color: "#888", marginTop: 4 }}>💡 سطر "مرحبا [اسم الشهرة]" هيتضاف تلقائياً</div>
        {form.tag === "كود تفعيل" && (
          <div style={{ fontSize: 11, color: "#888", marginTop: 2 }}>💡 استخدم <b>{"{الاكواد}"}</b> في مكان الكود — هيتعوض بكل الأكواد الصادرة، كل كود في سطر</div>
        )}
      </Field>
      {preview && <div style={{ background: "#e9fce9", borderRadius: 10, padding: 12, fontSize: 12, color: "#1a3a1a", marginBottom: 10, whiteSpace: "pre-wrap", lineHeight: 1.6 }}>{preview}</div>}
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
        <button style={S.btnSecondary} onClick={() => setPreview(buildMessage(form.body, { nickname: "أ. محمد" }))}>معاينة</button>
        <button style={S.btnSecondary} onClick={onClose}>إلغاء</button>
        <button style={{ ...S.btnPrimary, opacity: loading ? 0.7 : 1 }} onClick={() => onSave(form)} disabled={loading}>{loading ? "جاري الحفظ..." : "حفظ"}</button>
      </div>
    </Modal>
  );
}

function HistoryModal({ lead, history, loading, onClose }) {
  return (
    <Modal title={`تاريخ ${lead.nickname || lead.name || lead.phone}`} onClose={onClose}>
      {loading && history.length === 0 ? <p style={{ color: "#aaa", fontSize: 13, textAlign: "center", padding: "1rem" }}>جاري التحميل...</p> : history.length === 0 ? <p style={{ color: "#aaa", fontSize: 13, textAlign: "center", padding: "1rem" }}>لا يوجد تاريخ بعد</p> : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {history.map((h, i) => { const si = stageInfo(h.stage); return (
            <div key={i} style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
              <div style={{ width: 10, height: 10, borderRadius: "50%", background: si.color, marginTop: 4, flexShrink: 0 }} />
              <div style={{ flex: 1 }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 2 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: si.color }}>{si.label}</span>
                  <span style={{ fontSize: 11, color: "#aaa" }}>{h.created_at ? new Date(h.created_at).toLocaleDateString("ar-EG") : ""}</span>
                </div>
                {h.comment && <div style={{ fontSize: 12, color: "#555" }}>{h.comment}</div>}
              </div>
            </div>
          ); })}
        </div>
      )}
      <div style={{ marginTop: 12, textAlign: "left" }}><button style={S.btnSecondary} onClick={onClose}>إغلاق</button></div>
    </Modal>
  );
}

function KanbanView({ leads, interests, dupPhones, onEdit, onDelete, onWA, onHistory, stageFilters, selectedIds, onToggleSelect }) {
  // الـ Kanban يعرض المراحل العادية دايماً + No Current Need لو اتحددت في الفلتر
  const visibleStages = stageFilters.length === 0
    ? VISIBLE_STAGES.filter(s => s.id !== "closing")
    : stageFilters.includes("no_current_need") ? STAGES : VISIBLE_STAGES;
  return (
    <div style={{ overflowX: "auto", paddingBottom: 8 }}>
      <div style={{ display: "flex", gap: 10, minWidth: 1000 }}>
        {visibleStages.map(s => {
          const cards = [...leads.filter(l => l.stage === s.id)].sort(sortByAlert);
          return (
            <div key={s.id} style={{ flex: "0 0 142px", background: s.hidden ? "#f9fafb" : "#f8f8f8", border: `1px solid ${s.hidden ? "#e5e7eb" : "#eee"}`, borderRadius: 12, padding: 10, opacity: s.hidden ? 0.85 : 1 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: s.color, marginBottom: 8, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  {s.label}
                  {s.hidden && <span style={{ fontSize: 9, background: "#e5e7eb", color: "#6B7280", padding: "1px 5px", borderRadius: 4 }}>مخفية</span>}
                </span>
                <span style={{ fontSize: 10, background: s.bg, color: s.text, padding: "1px 7px", borderRadius: 10, fontWeight: 700 }}>{cards.length}</span>
              </div>
              {cards.map(l => (
                <div key={l.id} onClick={() => onEdit(l)} style={{ background: "#fff", border: "1px solid " + (selectedIds?.has(l.id) ? "#4F5BD5" : "#e8e8e8"), borderRadius: 9, padding: "8px 9px", marginBottom: 8, cursor: "pointer" }}
                  onMouseEnter={e => e.currentTarget.style.borderColor = s.color} onMouseLeave={e => e.currentTarget.style.borderColor = selectedIds?.has(l.id) ? "#4F5BD5" : "#e8e8e8"}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: "#1a1a1a", marginBottom: 2, display: "flex", alignItems: "center", gap: 5 }}>
                    <input type="checkbox" checked={!!selectedIds?.has(l.id)} onClick={e => e.stopPropagation()} onChange={() => onToggleSelect?.(l.id)} style={{ cursor: "pointer" }} />
                    {l.nickname || l.name || l.phone}
                    {dupPhones.has((l.phone || "").replace(/\s/g, "")) && (
                      <span title="رقم مكرر" style={{ fontSize: 10, background: "#FEE2E2", color: "#DC2626", padding: "1px 5px", borderRadius: 6, fontWeight: 700 }}>مكرر</span>
                    )}
                  </div>
                  {l.job && <div style={{ fontSize: 11, color: "#888", marginBottom: 4 }}>{l.job}{l.specialty ? ` — ${l.specialty}` : ""}{l.activity ? ` · ${l.activity}` : ""}</div>}
                  {(l.interests || []).length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 3, marginBottom: 5 }}>
                      {(l.interests || []).slice(0, 2).map(iid => { const it = interests.find(x => x.id === iid); return it ? <span key={iid} style={{ fontSize: 9, padding: "1px 6px", borderRadius: 8, background: "#EEEDFE", color: "#3C3489" }}>{it.name}</span> : null; })}
                      {(l.interests || []).length > 2 && <span style={{ fontSize: 9, color: "#aaa" }}>+{l.interests.length - 2}</span>}
                    </div>
                  )}
                  <div style={{ display: "flex", gap: 3, flexWrap: "wrap" }}>
                    <button style={{ ...S.btnWA, padding: "3px 8px", fontSize: 11 }} onClick={e => { e.stopPropagation(); onWA(l); }}>WA</button>
                    <button style={{ ...S.btnSecondary, padding: "3px 7px", fontSize: 11 }} onClick={e => { e.stopPropagation(); callPhone(l.phone); }}>📞</button>
                    <button style={{ ...S.btnSecondary, padding: "3px 7px", fontSize: 11 }} onClick={e => { e.stopPropagation(); onHistory(l); }}>📋</button>
                    <button style={{ ...S.btnSecondary, padding: "3px 7px", fontSize: 11, color: "#c00" }} onClick={e => { e.stopPropagation(); if (confirm("حذف؟")) onDelete(l.id); }}>🗑</button>
                  </div>
                  {l.comment && <div style={{ fontSize: 10, color: "#999", marginTop: 5, paddingTop: 4, borderTop: "1px solid #f0f0f0", fontStyle: "italic" }}>{l.comment.substring(0, 50)}{l.comment.length > 50 ? "…" : ""}</div>}
                  {l.alert_date && <div style={{ marginTop: 4 }}><AlertBadge date={l.alert_date} time={l.alert_time} note={l.last_note} done={l.alert_done} /></div>}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TableView({ leads, interests, dupPhones, onEdit, onDelete, onWA, onHistory, sortConfig, onSort, selectedIds, onToggleSelect, showOwner, ownerNames }) {
  const sorted = useMemo(() => {
    const arr = [...leads];
    if (sortConfig.key === "alert_date") return arr.sort((a, b) => {
      const da = a.alert_date || "9999-12-31"; const db = b.alert_date || "9999-12-31";
      return sortConfig.dir === "asc" ? da.localeCompare(db) : db.localeCompare(da);
    });
    if (sortConfig.key === "created_at") return arr.sort((a, b) => {
      const da = a.created_at || ""; const db = b.created_at || "";
      return sortConfig.dir === "asc" ? da.localeCompare(db) : db.localeCompare(da);
    });
    if (sortConfig.key === "updated_at") return arr.sort((a, b) => {
      const da = a.updated_at || a.created_at || ""; const db = b.updated_at || b.created_at || "";
      return sortConfig.dir === "asc" ? da.localeCompare(db) : db.localeCompare(da);
    });
    if (sortConfig.key === "name") return arr.sort((a, b) => {
      const na = a.name || a.nickname || ""; const nb = b.name || b.nickname || "";
      return na.localeCompare(nb, "ar") * (sortConfig.dir === "asc" ? 1 : -1);
    });
    if (sortConfig.key === "stage") return arr.sort((a, b) => {
      const ai = STAGES.findIndex(s => s.id === a.stage);
      const bi = STAGES.findIndex(s => s.id === b.stage);
      return (ai - bi) * (sortConfig.dir === "asc" ? 1 : -1);
    });
    return arr;
  }, [leads, sortConfig]);

  const th = { padding: "8px 12px", textAlign: "right", fontSize: 12, color: "#666", fontWeight: 700, borderBottom: "2px solid #eee", cursor: "pointer", userSelect: "none", whiteSpace: "nowrap" };
  const td = { padding: "9px 12px", fontSize: 13, color: "#1a1a1a", borderBottom: "1px solid #f0f0f0", verticalAlign: "middle" };

  function SortIcon({ k }) {
    if (sortConfig.key !== k) return <span style={{ color: "#ccc", fontSize: 10 }}> ⇅</span>;
    return <span style={{ fontSize: 10, color: "#4F5BD5" }}>{sortConfig.dir === "asc" ? " ↑" : " ↓"}</span>;
  }

  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 850 }}>
        <thead><tr>
          <th style={{ ...th, cursor: "default" }}></th>
          <th style={th} onClick={() => onSort("name")}>الاسم الكامل<SortIcon k="name" /></th>
          <th style={{ ...th, cursor: "default" }}>الموبايل</th>
          {showOwner && <th style={{ ...th, cursor: "default" }}>المسؤول</th>}
          <th style={{ ...th, cursor: "default" }}>الوظيفة</th>
          <th style={{ ...th, cursor: "default" }}>النشاط</th>
          <th style={{ ...th, cursor: "default" }}>مجالات الاهتمام</th>
          <th style={th} onClick={() => onSort("stage")}>المرحلة<SortIcon k="stage" /></th>
          <th style={th} onClick={() => onSort("alert_date")}>تنبيه<SortIcon k="alert_date" /></th>
          <th style={th} onClick={() => onSort("created_at")}>تاريخ الإضافة<SortIcon k="created_at" /></th>
          <th style={{ ...th, cursor: "default" }}>إجراءات</th>
        </tr></thead>
        <tbody>
          {sorted.length === 0 && <tr><td colSpan={showOwner ? 11 : 10} style={{ ...td, textAlign: "center", color: "#ccc", padding: "2.5rem" }}>لا توجد نتائج</td></tr>}
          {sorted.map(l => { const si = stageInfo(l.stage); return (
            <tr key={l.id} onMouseEnter={e => e.currentTarget.style.background = "#fafafa"} onMouseLeave={e => e.currentTarget.style.background = "transparent"}>
              <td style={td}><input type="checkbox" checked={!!selectedIds?.has(l.id)} onChange={() => onToggleSelect?.(l.id)} style={{ cursor: "pointer" }} /></td>
              <td style={{ ...td, fontWeight: 700 }}>{l.name || l.nickname || "—"}</td>
              <td style={{ ...td, direction: "ltr", textAlign: "right" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 5, justifyContent: "flex-end" }}>
                  {dupPhones.has((l.phone || "").replace(/\s/g, "")) && (
                    <span style={{ fontSize: 10, background: "#FEE2E2", color: "#DC2626", padding: "1px 5px", borderRadius: 6, fontWeight: 700, direction: "rtl" }}>مكرر</span>
                  )}
                  {l.phone}
                </div>
                {l.phone2 && <div style={{ fontSize: 11, color: "#999", marginTop: 2 }}>{l.phone2}</div>}
              </td>
              {showOwner && <td style={{ ...td, fontSize: 12, color: "#0F766E", whiteSpace: "nowrap" }}>{ownerNames?.[l.owner_id] || "—"}</td>}
              <td style={{ ...td, color: "#666" }}>{l.job ? (l.specialty ? `${l.job} — ${l.specialty}` : l.job) : "—"}</td>
              <td style={{ ...td, color: "#666" }}>{l.activity || "—"}</td>
              <td style={td}>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 3 }}>
                  {(l.interests || []).map(iid => { const it = interests.find(x => x.id === iid); return it ? <span key={iid} style={{ fontSize: 10, padding: "2px 7px", borderRadius: 8, background: "#EEEDFE", color: "#3C3489", fontWeight: 600 }}>{it.name}</span> : null; })}
                  {(l.interests || []).length === 0 && <span style={{ color: "#ccc" }}>—</span>}
                </div>
              </td>
              <td style={td}><span style={{ fontSize: 11, padding: "3px 9px", borderRadius: 12, fontWeight: 700, background: si.bg, color: si.text }}>{si.label}</span></td>
              <td style={td}><AlertBadge date={l.alert_date} time={l.alert_time} note={l.last_note} done={l.alert_done} /></td>
              <td style={{ ...td, fontSize: 12, color: "#888", whiteSpace: "nowrap" }}>
                {l.created_at ? new Date(l.created_at).toLocaleDateString("ar-EG", { day: "numeric", month: "short", year: "numeric" }) : "—"}
              </td>
              <td style={td}>
                <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                  <button style={{ ...S.btnSecondary, padding: "4px 9px", fontSize: 12 }} onClick={() => onEdit(l)}>تعديل</button>
                  <button style={{ ...S.btnWA, padding: "4px 9px", fontSize: 12 }} onClick={() => onWA(l)}>WA</button>
                  <button style={{ ...S.btnSecondary, padding: "4px 9px", fontSize: 12 }} onClick={() => callPhone(l.phone)}>📞</button>
                  <button style={{ ...S.btnSecondary, padding: "4px 9px", fontSize: 12 }} onClick={() => onHistory(l)}>📋</button>
                  <button style={{ ...S.btnSecondary, padding: "4px 9px", fontSize: 12, color: "#c00" }} onClick={() => { if (confirm("حذف؟")) onDelete(l.id); }}>🗑</button>
                </div>
              </td>
            </tr>
          ); })}
        </tbody>
      </table>
    </div>
  );
}

// ── Task Modal (Add / Edit) ────────────────────────────────────────
// ── Task constants ─────────────────────────────────────────────────
const TASK_STATUSES = [
  { id: "Not Started",  label: "Not Started",  color: "#6B7FD4", bg: "#EEEDFE" },
  { id: "In Progress",  label: "In Progress",  color: "#185FA5", bg: "#E6F1FB" },
  { id: "Blocked",      label: "Blocked",      color: "#DC2626", bg: "#FEE2E2" },
  { id: "Completed",    label: "Completed",    color: "#3B6D11", bg: "#EAF3DE" },
  { id: "Cancelled",    label: "Cancelled",    color: "#9CA3AF", bg: "#F3F4F6" },
];
const TASK_PRIORITIES = [
  { id: "Critical", label: "Critical", color: "#DC2626", bg: "#FEE2E2" },
  { id: "High",     label: "High",     color: "#D85A30", bg: "#FAECE7" },
  { id: "Medium",   label: "Medium",   color: "#BA7517", bg: "#FAEEDA" },
  { id: "Low",      label: "Low",      color: "#3B6D11", bg: "#EAF3DE" },
];
function statusInfo(id)   { return TASK_STATUSES.find(s => s.id === id)   || TASK_STATUSES[0]; }
function priorityInfo(id) { return TASK_PRIORITIES.find(p => p.id === id) || TASK_PRIORITIES[2]; }

function TaskBadge({ val, items }) {
  const info = items.find(x => x.id === val);
  if (!info) return <span style={{ color: "#ccc" }}>—</span>;
  return <span style={{ fontSize: 11, padding: "3px 9px", borderRadius: 12, fontWeight: 700, background: info.bg, color: info.color, whiteSpace: "nowrap" }}>{info.label}</span>;
}

function TaskModal({ task, projects, assignees, onSave, onClose, loading, restricted }) {
  const [form, setForm] = useState({
    title:       task?.title       || "",
    project_id:  task?.project_id  ? String(task.project_id) : "",
    assignee_id: task?.assignee_id ? String(task.assignee_id) : "",
    description: task?.description || "",
    report:      task?.report      || "",
    status:      task?.status      || "Not Started",
    priority:    task?.priority    || "Medium",
    alert_note:  task?.alert_note  || "",
    alert_date:  task?.alert_date  || "",
    alert_time:  task?.alert_time  || "",
    alert_done:  task?.alert_done  || false,
  });
  const set = k => e => setForm(f => ({ ...f, [k]: e.target.value }));

  function handleSave() {
    if (!form.title.trim()) { alert("اسم المهمة مطلوب"); return; }
    onSave(form);
  }

  return (
    <Modal title={task?.id ? "تعديل المهمة" : "إضافة مهمة جديدة"} onClose={onClose}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 12 }}>
        <Field label="الحالة">
          <select style={S.inputBase} value={form.status} onChange={set("status")}>
            {TASK_STATUSES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </Field>
        <Field label="الأولوية">
          <select style={S.inputBase} disabled={restricted} value={form.priority} onChange={set("priority")}>
            {TASK_PRIORITIES.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </Field>
      </div>
      <Field label="اسم المهمة" required>
        <input style={S.inputBase} disabled={restricted} value={form.title} onChange={set("title")} placeholder="اسم المهمة..." />
      </Field>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        <Field label="المشروع">
          <select style={S.inputBase} disabled={restricted} value={form.project_id} onChange={set("project_id")}>
            <option value="">بدون مشروع</option>
            {projects.map(p => <option key={p.id} value={String(p.id)}>{p.name}</option>)}
          </select>
        </Field>
        <Field label="المنفذ">
          <select style={S.inputBase} disabled={restricted} value={form.assignee_id} onChange={set("assignee_id")}>
            <option value="">غير محدد</option>
            {assignees.map(a => <option key={a.id} value={String(a.id)}>{a.name}</option>)}
          </select>
        </Field>
      </div>
      <Field label="الوصف">
        <textarea style={{ ...S.inputBase, height: 70, resize: "vertical" }} disabled={restricted} value={form.description} onChange={set("description")} placeholder="تفاصيل المهمة..." />
      </Field>
      <Field label="تقرير المنفذ">
        <textarea style={{ ...S.inputBase, height: 70, resize: "vertical" }} value={form.report} onChange={set("report")} placeholder="تقرير أو ملاحظات المنفذ..." />
      </Field>
      <Field label="تاريخ التنبيه">
        <div style={{ display: "flex", gap: 8 }}>
          <input type="date" style={{ ...S.inputBase, flex: 1, minWidth: 0 }} value={form.alert_date} onChange={set("alert_date")} />
          <input type="time" style={{ ...S.inputBase, width: 110, flexShrink: 0 }} value={form.alert_time} onChange={set("alert_time")} title="وقت التنبيه (اختياري)" />
        </div>
        {form.alert_date && (
          <>
            <input style={{ ...S.inputBase, marginTop: 8 }} value={form.alert_note} onChange={set("alert_note")} placeholder="ملاحظة تظهر عند الاقتراب (اختياري)" />
            <div style={{ marginTop: 6, display: "flex", alignItems: "center", gap: 10 }}>
              <AlertBadge date={form.alert_date} time={form.alert_time} note={form.alert_note} done={form.alert_done} />
              <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", fontSize: 12, color: "#555" }}>
                <input type="checkbox" checked={!!form.alert_done}
                  onChange={e => setForm(f => ({ ...f, alert_done: e.target.checked }))}
                  style={{ width: 15, height: 15, cursor: "pointer", accentColor: "#3B6D11" }} />
                تم التنبيه
              </label>
            </div>
            {form.alert_time && (
              <button type="button" style={{ ...S.btnSecondary, marginTop: 8, fontSize: 12 }}
                onClick={() => downloadICS({ title: `مهمة: ${form.title || ""}`, date: form.alert_date, time: form.alert_time, note: form.alert_note })}>
                📅 أضف لتقويم الموبايل (تذكير بصوت)
              </button>
            )}
          </>
        )}
      </Field>
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 12 }}>
        <button style={S.btnSecondary} onClick={onClose}>إلغاء</button>
        <button style={{ ...S.btnPrimary, opacity: loading ? 0.7 : 1 }} onClick={handleSave} disabled={loading}>
          {loading ? "جاري الحفظ..." : task?.id ? "حفظ التعديلات" : "إضافة المهمة"}
        </button>
      </div>
    </Modal>
  );
}

// ── Tasks View ─────────────────────────────────────────────────────
function TasksView({ tasks, projects, assignees, onAdd, onEdit, onDelete, onManageAssignees, readOnly }) {
  const [projFilter,     setProjFilter]     = useState("");
  const [assigneeFilter, setAssigneeFilter] = useState("");
  const [statusFilters,  setStatusFilters]  = useState([]);
  const [priorityFilter, setPriorityFilter] = useState("");
  const [dateField,      setDateField]      = useState("");
  const [dateFrom,       setDateFrom]       = useState("");
  const [dateTo,         setDateTo]         = useState("");
  const [sortKey,        setSortKey]        = useState("created_at");
  const [sortDir,        setSortDir]        = useState("desc");
  const [hoveredId,      setHoveredId]      = useState(null); // for description tooltip
  const [hoveredReport,  setHoveredReport]  = useState(null); // for report tooltip

  function toggleSort(k) {
    if (sortKey === k) setSortDir(d => d === "asc" ? "desc" : "asc");
    else { setSortKey(k); setSortDir("asc"); }
  }

  const filtered = useMemo(() => tasks.filter(t => {
    if (projFilter     && String(t.project_id)  !== projFilter)     return false;
    if (assigneeFilter && String(t.assignee_id) !== assigneeFilter) return false;
    if (priorityFilter && t.priority !== priorityFilter)            return false;
    if (statusFilters.length > 0 && !statusFilters.includes(t.status)) return false;
    if (dateField && dateFrom) {
      const val = dateField === "created_at" ? (t.created_at || "").substring(0, 10)
                : dateField === "updated_at"  ? (t.updated_at  || t.created_at || "").substring(0, 10)
                :                               (t.alert_date   || "");
      if (!val || val < dateFrom) return false;
    }
    if (dateField && dateTo) {
      const val = dateField === "created_at" ? (t.created_at || "").substring(0, 10)
                : dateField === "updated_at"  ? (t.updated_at  || t.created_at || "").substring(0, 10)
                :                               (t.alert_date   || "");
      if (!val || val > dateTo) return false;
    }
    return true;
  }), [tasks, projFilter, assigneeFilter, statusFilters, priorityFilter, dateField, dateFrom, dateTo]);

  const sorted = useMemo(() => [...filtered].sort((a, b) => {
    const va = sortKey === "created_at" ? (a.created_at || "")
             : sortKey === "updated_at" ? (a.updated_at || a.created_at || "")
             : (a.alert_date || "9999");
    const vb = sortKey === "created_at" ? (b.created_at || "")
             : sortKey === "updated_at" ? (b.updated_at || b.created_at || "")
             : (b.alert_date || "9999");
    return sortDir === "asc" ? va.localeCompare(vb) : vb.localeCompare(va);
  }), [filtered, sortKey, sortDir]);

  function SortIcon({ k }) {
    if (sortKey !== k) return <span style={{ color: "#ccc", fontSize: 10 }}> ⇅</span>;
    return <span style={{ fontSize: 10, color: "#4F5BD5" }}>{sortDir === "asc" ? " ↑" : " ↓"}</span>;
  }

  const th = { padding: "8px 12px", textAlign: "right", fontSize: 12, color: "#666", fontWeight: 700, borderBottom: "2px solid #eee", cursor: "pointer", userSelect: "none", whiteSpace: "nowrap" };
  const td = { padding: "9px 12px", fontSize: 13, color: "#1a1a1a", borderBottom: "1px solid #f0f0f0", verticalAlign: "middle" };

  const hasFilters = projFilter || assigneeFilter || statusFilters.length > 0 || priorityFilter || dateFrom || dateTo;

  function clearFilters() { setProjFilter(""); setAssigneeFilter(""); setStatusFilters([]); setPriorityFilter(""); setDateField(""); setDateFrom(""); setDateTo(""); }

  return (
    <div>
      {/* Toolbar row 1 */}
      <div style={{ display: "flex", gap: 8, marginBottom: 8, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          {/* Project filter */}
          <select style={{ ...S.inputBase, width: "auto", minWidth: 160, height: 36 }} value={projFilter} onChange={e => setProjFilter(e.target.value)}>
            <option value="">كل المشروعات</option>
            {projects.map(p => <option key={p.id} value={String(p.id)}>{p.name}</option>)}
          </select>
          {/* Assignee filter */}
          <select style={{ ...S.inputBase, width: "auto", minWidth: 140, height: 36 }} value={assigneeFilter} onChange={e => setAssigneeFilter(e.target.value)}>
            <option value="">كل المنفذين</option>
            {assignees.map(a => <option key={a.id} value={String(a.id)}>{a.name}</option>)}
          </select>
          {/* Status multi-select */}
          <MultiSelectPicker
            label="كل الحالات"
            options={TASK_STATUSES.map(s => ({ id: s.id, label: s.label, color: s.color, bg: s.bg, text: s.color }))}
            selected={statusFilters} onChange={setStatusFilters}
            activeColor="#185FA5" activeBg="#E6F1FB" activeText="#0C447C"
          />
          {/* Priority filter */}
          <select style={{ ...S.inputBase, width: "auto", height: 36 }} value={priorityFilter} onChange={e => setPriorityFilter(e.target.value)}>
            <option value="">كل الأولويات</option>
            {TASK_PRIORITIES.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
          {hasFilters && <button style={{ ...S.btnSecondary, height: 36, padding: "0 12px", fontSize: 12 }} onClick={clearFilters}>مسح الفلاتر</button>}
          {!readOnly && <button style={{ ...S.btnSecondary, height: 36, padding: "0 12px", fontSize: 12 }} onClick={onManageAssignees}>إدارة المنفذين</button>}
        </div>
        {!readOnly && <button style={S.btnPrimary} onClick={onAdd}>+ مهمة جديدة</button>}
      </div>
      {/* Toolbar row 2 — date filter */}
      <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap", alignItems: "center" }}>
        <select style={{ ...S.inputBase, width: "auto", height: 34, fontSize: 12 }} value={dateField} onChange={e => { setDateField(e.target.value); setDateFrom(""); setDateTo(""); }}>
          <option value="">فلتر بالتاريخ</option>
          <option value="created_at">تاريخ الإضافة</option>
          <option value="updated_at">تاريخ آخر تعديل</option>
          <option value="alert_date">تاريخ التنبيه</option>
        </select>
        {dateField && (
          <>
            <input type="date" style={{ ...S.inputBase, width: "auto", height: 34, fontSize: 12 }} value={dateFrom} onChange={e => setDateFrom(e.target.value)} />
            <span style={{ fontSize: 12, color: "#888" }}>←</span>
            <input type="date" style={{ ...S.inputBase, width: "auto", height: 34, fontSize: 12 }} value={dateTo} onChange={e => setDateTo(e.target.value)} />
          </>
        )}
      </div>

      {/* Table */}
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 900 }}>
          <thead>
            <tr>
              <th style={th} onClick={() => toggleSort("title")}>اسم المهمة</th>
              <th style={{ ...th, cursor: "default" }}>الحالة</th>
              <th style={{ ...th, cursor: "default" }}>الأولوية</th>
              <th style={{ ...th, cursor: "default" }}>المشروع</th>
              <th style={{ ...th, cursor: "default" }}>المنفذ</th>
              <th style={th} onClick={() => toggleSort("created_at")}>تاريخ الإضافة<SortIcon k="created_at" /></th>
              <th style={th} onClick={() => toggleSort("updated_at")}>آخر تعديل<SortIcon k="updated_at" /></th>
              <th style={th} onClick={() => toggleSort("alert_date")}>تاريخ التنبيه<SortIcon k="alert_date" /></th>
              <th style={{ ...th, cursor: "default" }}>إجراءات</th>
            </tr>
          </thead>
          <tbody>
            {sorted.length === 0 && (
              <tr><td colSpan={9} style={{ ...td, textAlign: "center", color: "#ccc", padding: "2.5rem" }}>لا توجد مهام — اضغط "+ مهمة جديدة"</td></tr>
            )}
            {sorted.map(t => {
              const proj     = projects.find(p => p.id === t.project_id);
              const assignee = assignees.find(a => a.id === t.assignee_id);
              return (
                <tr key={t.id}
                  onMouseEnter={e => e.currentTarget.style.background = "#fafafa"}
                  onMouseLeave={e => e.currentTarget.style.background = "transparent"}>

                  {/* Task name + description tooltip + report tooltip */}
                  <td style={{ ...td, fontWeight: 700, maxWidth: 260 }}>
                    <span style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: 5 }}>
                      {/* description tooltip */}
                      <span style={{ position: "relative", display: "inline-block" }}
                        onMouseEnter={() => t.description && setHoveredId(t.id)}
                        onMouseLeave={() => setHoveredId(null)}>
                        <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                          {t.title}
                          {t.description && <span style={{ fontSize: 10, color: "#bbb" }}>●</span>}
                        </span>
                        {hoveredId === t.id && t.description && (
                          <span style={{ position: "absolute", top: "calc(100% + 6px)", right: 0, zIndex: 50, background: "#1a1a1a", color: "#fff", fontSize: 11, lineHeight: 1.6, padding: "8px 12px", borderRadius: 8, width: 240, whiteSpace: "pre-wrap", boxShadow: "0 4px 12px rgba(0,0,0,.25)", fontWeight: 400 }}>
                            {t.description}
                            <span style={{ position: "absolute", bottom: "100%", right: 10, width: 0, height: 0, borderLeft: "5px solid transparent", borderRight: "5px solid transparent", borderBottom: "5px solid #1a1a1a" }} />
                          </span>
                        )}
                      </span>
                      {/* report tooltip */}
                      {t.report && (
                        <span style={{ position: "relative", display: "inline-block" }}
                          onMouseEnter={() => setHoveredReport(t.id)}
                          onMouseLeave={() => setHoveredReport(null)}>
                          <span style={{ fontSize: 10, background: "#E6F1FB", color: "#185FA5", padding: "1px 6px", borderRadius: 6, fontWeight: 600, cursor: "default" }}>تقرير</span>
                          {hoveredReport === t.id && (
                            <span style={{ position: "absolute", top: "calc(100% + 6px)", right: 0, zIndex: 50, background: "#185FA5", color: "#fff", fontSize: 11, lineHeight: 1.6, padding: "8px 12px", borderRadius: 8, width: 260, whiteSpace: "pre-wrap", boxShadow: "0 4px 12px rgba(0,0,0,.25)", fontWeight: 400 }}>
                              {t.report}
                              <span style={{ position: "absolute", bottom: "100%", right: 10, width: 0, height: 0, borderLeft: "5px solid transparent", borderRight: "5px solid transparent", borderBottom: "5px solid #185FA5" }} />
                            </span>
                          )}
                        </span>
                      )}
                    </span>
                  </td>

                  <td style={td}><TaskBadge val={t.status}   items={TASK_STATUSES}   /></td>
                  <td style={td}><TaskBadge val={t.priority} items={TASK_PRIORITIES} /></td>
                  <td style={td}>
                    {proj ? <span style={{ fontSize: 11, padding: "3px 9px", borderRadius: 12, fontWeight: 700, background: projBg(proj), color: projColor(proj) }}>{proj.name}</span>
                          : <span style={{ color: "#ccc" }}>—</span>}
                  </td>
                  <td style={{ ...td, fontSize: 12, color: "#555" }}>{assignee?.name || <span style={{ color: "#ccc" }}>—</span>}</td>
                  <td style={{ ...td, fontSize: 12, color: "#888", whiteSpace: "nowrap" }}>
                    {t.created_at ? new Date(t.created_at).toLocaleDateString("ar-EG", { day: "numeric", month: "short", year: "numeric" }) : "—"}
                  </td>
                  <td style={{ ...td, fontSize: 12, color: "#888", whiteSpace: "nowrap" }}>
                    {t.updated_at && t.updated_at !== t.created_at
                      ? new Date(t.updated_at).toLocaleDateString("ar-EG", { day: "numeric", month: "short", year: "numeric" })
                      : "—"}
                  </td>
                  <td style={td}><AlertBadge date={t.alert_date} time={t.alert_time} note={t.alert_note} done={t.alert_done} /></td>
                  <td style={td}>
                    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                      <button style={{ ...S.btnSecondary, padding: "4px 9px", fontSize: 12 }} onClick={() => onEdit(t)}>{readOnly ? "تحديث" : "تعديل"}</button>
                      {!readOnly && <button style={{ ...S.btnSecondary, padding: "4px 9px", fontSize: 12, color: "#c00" }} onClick={() => { if (confirm("حذف المهمة؟")) onDelete(t.id); }}>حذف</button>}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}


function MsgsView({ messages, projects, onAdd, onEdit, onDelete, onManageProjects, onReorder, readOnly }) {
  const [projFilter, setProjFilter] = useState("");
  const [dragIdx, setDragIdx] = useState(null);
  const [overIdx, setOverIdx] = useState(null);
  const [reordering, setReordering] = useState(false);

  // when filtered, drag reorders within the filtered subset mapped back to full list
  const filtered = projFilter ? messages.filter(m => String(m.project_id) === projFilter) : messages;

  function handleDragStart(e, idx) {
    setDragIdx(idx);
    e.dataTransfer.effectAllowed = "move";
  }
  function handleDragOver(e, idx) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setOverIdx(idx);
  }
  function handleDrop(e, dropIdx) {
    e.preventDefault();
    if (dragIdx === null || dragIdx === dropIdx) { setDragIdx(null); setOverIdx(null); return; }

    // reorder within filtered subset, then rebuild full messages array
    const newFiltered = [...filtered];
    const [moved] = newFiltered.splice(dragIdx, 1);
    newFiltered.splice(dropIdx, 0, moved);

    if (!projFilter) {
      // no filter → full reorder
      onReorder(newFiltered);
    } else {
      // with filter → rebuild full list preserving non-filtered positions
      const filteredIds = new Set(newFiltered.map(m => m.id));
      const rest = messages.filter(m => !filteredIds.has(m.id));
      // interleave: keep non-filtered in their relative positions, insert filtered in new order
      let fi = 0;
      const result = messages.map(m => filteredIds.has(m.id) ? newFiltered[fi++] : m);
      // simpler: just put filtered in new order at their original positions in the full list
      const full = [...messages];
      const filteredPositions = messages.reduce((acc, m, i) => filteredIds.has(m.id) ? [...acc, i] : acc, []);
      filteredPositions.forEach((pos, i) => { full[pos] = newFiltered[i]; });
      onReorder(full);
    }
    setDragIdx(null);
    setOverIdx(null);
  }
  function handleDragEnd() { setDragIdx(null); setOverIdx(null); }

  return (
    <div>
      <div style={{ display: "flex", gap: 8, justifyContent: "space-between", marginBottom: 14, flexWrap: "wrap", alignItems: "center" }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <select style={{ ...S.inputBase, width: "auto", minWidth: 180 }} value={projFilter} onChange={e => setProjFilter(e.target.value)}>
            <option value="">كل المشروعات</option>
            {projects.map(p => <option key={p.id} value={String(p.id)}>{p.name}</option>)}
          </select>
          {!readOnly && <button style={S.btnSecondary} onClick={onManageProjects}>إدارة الكتب / المجالات</button>}
        </div>
        {!readOnly && <button style={S.btnPrimary} onClick={onAdd}>+ رسالة جديدة</button>}
      </div>

      {/* hint */}
      {!readOnly && (
        <div style={{ fontSize: 11, color: "#999", marginBottom: 10, display: "flex", alignItems: "center", gap: 5 }}>
          <span>⠿</span> اسحب البطاقات لإعادة الترتيب — يُحفظ تلقائياً
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 14 }}>
        {filtered.length === 0 && <div style={{ color: "#aaa", fontSize: 13, padding: "2rem", gridColumn: "1/-1", textAlign: "center" }}>لا توجد رسائل</div>}
        {filtered.map((m, idx) => {
          const proj = projects.find(p => p.id === m.project_id);
          const isDragging = dragIdx === idx;
          const isOver = overIdx === idx && dragIdx !== idx;
          return (
            <div key={m.id}
              draggable={!readOnly}
              onDragStart={e => handleDragStart(e, idx)}
              onDragOver={e => handleDragOver(e, idx)}
              onDrop={e => handleDrop(e, idx)}
              onDragEnd={handleDragEnd}
              style={{
                ...S.card,
                borderTop: proj ? `3px solid ${projColor(proj)}` : "1px solid #eee",
                opacity: isDragging ? 0.4 : 1,
                outline: isOver ? "2px dashed #4F5BD5" : "none",
                outlineOffset: 2,
                cursor: readOnly ? "default" : "grab",
                transition: "opacity .15s, outline .1s",
                userSelect: "none",
              }}>
              {/* drag handle */}
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6, gap: 6 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  {!readOnly && <span style={{ fontSize: 16, color: "#ccc", lineHeight: 1, cursor: "grab" }}>⠿</span>}
                  <span style={{ fontSize: 14, fontWeight: 700 }}>{m.title}</span>
                </div>
                <span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 10, background: "#E6F1FB", color: "#185FA5", fontWeight: 700, flexShrink: 0 }}>{m.tag}</span>
              </div>
              {proj && <div style={{ marginBottom: 6 }}><span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 10, background: projBg(proj), color: projColor(proj), fontWeight: 700 }}>{proj.name}</span></div>}
              <div style={{ fontSize: 12, color: "#666", lineHeight: 1.7, marginBottom: 10, whiteSpace: "pre-wrap", minHeight: 50 }}>
                {m.body.length > 110 ? m.body.substring(0, 110) + "…" : m.body}
              </div>
              {!readOnly && (
                <div style={{ display: "flex", gap: 6, justifyContent: "flex-end", borderTop: "1px solid #f0f0f0", paddingTop: 8 }}>
                  <button style={{ ...S.btnSecondary, padding: "4px 10px", fontSize: 12 }} onClick={() => onEdit(m)}>تعديل</button>
                  <button style={{ ...S.btnSecondary, padding: "4px 10px", fontSize: 12, color: "#c00" }} onClick={() => { if (confirm("حذف؟")) onDelete(m.id); }}>حذف</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Stats (filtered) ───────────────────────────────────────────────
function pct(n, d) { return d > 0 ? ((n / d) * 100).toFixed(2) + " %" : "0.00 %"; }
// ── الإضافة السريعة: QR (vCard/MECARD) + كارت شخصي ─────────────────
const AR_D = "٠١٢٣٤٥٦٧٨٩";
function normEgPhone(raw) {
  if (!raw) return "";
  let d = String(raw).replace(/[٠-٩]/g, c => AR_D.indexOf(c)).replace(/\D/g, "");
  if (d.startsWith("0020")) d = "0" + d.slice(4);
  else if (d.startsWith("20") && d.length >= 12) d = "0" + d.slice(2);
  else if (/^1[0125]\d{8}$/.test(d)) d = "0" + d;
  return d;
}
function parseContactQR(text) {
  const t = (text || "").trim();
  const out = {};
  if (/^BEGIN:VCARD/i.test(t)) {
    const tels = [];
    t.split(/\r?\n/).forEach(line => {
      const i = line.indexOf(":"); if (i < 0) return;
      const key = line.slice(0, i).split(";")[0].toUpperCase();
      const val = line.slice(i + 1).trim();
      if (key === "FN") out.name = val;
      else if (key === "N" && !out.name) out.name = val.split(";").filter(Boolean).reverse().join(" ");
      else if (key === "TEL") tels.push(val);
      else if (key === "EMAIL") out.email = val;
      else if (key === "ORG") out.company = val.replace(/;/g, " ").trim();
      else if (key === "TITLE") out.jobText = val;
      else if (key === "URL") out.website = val;
      else if (key === "ADR") out.address = val.split(";").filter(Boolean).join(" ").trim();
    });
    if (tels[0]) out.phone = normEgPhone(tels[0]);
    if (tels[1]) out.phone2 = normEgPhone(tels[1]);
    return out;
  }
  if (/^MECARD:/i.test(t)) {
    const tels = [];
    t.slice(7).split(";").forEach(part => {
      const i = part.indexOf(":"); if (i < 0) return;
      const key = part.slice(0, i).toUpperCase(), val = part.slice(i + 1).trim();
      if (key === "N") out.name = val.split(",").reverse().join(" ").trim();
      else if (key === "TEL") tels.push(val);
      else if (key === "EMAIL") out.email = val;
      else if (key === "URL") out.website = val;
      else if (key === "ORG") out.company = val;
      else if (key === "ADR") out.address = val.replace(/,/g, " ").trim();
    });
    if (tels[0]) out.phone = normEgPhone(tels[0]);
    if (tels[1]) out.phone2 = normEgPhone(tels[1]);
    return out;
  }
  const wa = t.match(/wa\.me\/(\d{8,15})/i) || t.match(/[?&]phone=(\d{8,15})/i);
  if (wa) return { phone: normEgPhone(wa[1]) };
  return null;
}
async function prepareImage(file, maxSide = 1280) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return { canvas: c, base64: c.toDataURL("image/jpeg", 0.8).split(",")[1] };
}
async function detectQR(canvas) {
  try {
    if (typeof window === "undefined" || !("BarcodeDetector" in window)) return null;
    const det = new window.BarcodeDetector({ formats: ["qr_code"] });
    const found = await det.detect(canvas);
    return found?.[0]?.rawValue || null;
  } catch { return null; }
}
let _jsqrPromise = null;
function loadJsQR() {
  if (typeof window !== "undefined" && window.jsQR) return Promise.resolve(window.jsQR);
  if (!_jsqrPromise) _jsqrPromise = new Promise((res, rej) => {
    const el = document.createElement("script");
    el.src = "https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js";
    el.onload = () => res(window.jsQR); el.onerror = () => rej(new Error("jsQR load failed"));
    document.head.appendChild(el);
  });
  return _jsqrPromise;
}
// thorough=true (صورة ثابتة): جرّب BarcodeDetector ثم jsQR. غير كده (كاميرا حيّة): واحد بس حسب المتاح.
async function decodeQR(canvas, thorough = false) {
  const viaNative = await detectQR(canvas);
  if (viaNative) return viaNative;
  const nativeSupported = typeof window !== "undefined" && "BarcodeDetector" in window;
  if (nativeSupported && !thorough) return null;
  try {
    const jsQR = await loadJsQR();
    const img = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(img.data, img.width, img.height)?.data || null;
  } catch { return null; }
}

// ── استخراج محلي من نص (بدون API): أرقام / إيميل / موقع / سطور بعناوين / مطابقة قوائمك ──
function extractFromText(raw, lists) {
  const text = String(raw || "").replace(/[٠-٩]/g, c => AR_D.indexOf(c));
  const out = {}; const flags = [];
  // إيميل
  const em = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  if (em) out.email = em[0].toLowerCase();
  const noEmail = text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, " ");
  // موبايلات
  const phones = [];
  (noEmail.match(/(?:\+|00)?\d[\d\s\-.()]{8,18}\d/g) || []).forEach(c => {
    const n = normEgPhone(c);
    if (/^01[0125]\d{8}$/.test(n) && !phones.includes(n)) phones.push(n);
  });
  if (phones[0]) out.phone = phones[0];
  if (phones[1]) out.phone2 = phones[1];
  if (!out.phone) flags.push("phone_missing");
  // موقع
  const web = noEmail.match(/\b(?:https?:\/\/)?(?:www\.)?[a-z0-9-]{2,}(?:\.[a-z0-9-]{2,})*\.(?:com|net|org|eg|io|co|info|biz|edu|gov)(?:\/[^\s]*)?/i);
  if (web) out.website = web[0].replace(/[.,;)]+$/, "");
  // سطور بعناوين  (الاسم: ... / Company - ...)
  const KEYS = [
    ["name", /^(?:الاسم|اسم العميل|العميل|مقدم الطلب|name|customer(?: name)?|client|requester)$/i],
    ["company", /^(?:الشركة|المنشأة|المستشفى|العيادة|company|organization|organisation|hospital|clinic)$/i],
    ["jobText", /^(?:الوظيفة|المسمى الوظيفي|job(?: title)?|title|position)$/i],
    ["address", /^(?:العنوان|address)$/i],
    ["regionText", /^(?:المنطقة|المدينة|المحافظة|region|area|city)$/i],
  ];
  const tmp = {};
  text.split(/\r?\n/).forEach(line => {
    const m = line.match(/^\s*[-•*]?\s*([^:：\-–]{2,30}?)\s*[:：\-–]\s*(.+?)\s*$/);
    if (!m) return;
    const key = KEYS.find(([, re]) => re.test(m[1].trim()));
    if (key && !tmp[key[0]]) tmp[key[0]] = m[2].trim();
  });
  if (tmp.name) out.name = tmp.name;
  if (tmp.company) out.company = tmp.company;
  if (tmp.address) out.address = tmp.address;
  // اسم احتياطي: أول سطر قصير بدون أرقام/إيميل/نقطتين
  if (!out.name) {
    const guess = text.split(/\r?\n/).map(l => l.trim()).find(l => l && l.length <= 40 && !/[\d@:：\/]/.test(l) && l.split(/\s+/).length <= 4);
    if (guess) out.name = guess;
  }
  // اسم الشهرة: لقب + أول اسم
  if (out.name) {
    const t = out.name.split(/\s+/);
    out.nickname = /^(?:د|دكتور|دكتورة|أ|أستاذ|أستاذة|م|مهندس|مهندسة|dr|mr|mrs|ms|eng)\.?$/i.test(t[0]) && t[1] ? `${t[0]} ${t[1]}` : t[0];
  }
  // مطابقة القوائم (أطول تطابق)
  const lower = text.toLowerCase();
  const pick = (arr, hint) => {
    const hay = (hint ? hint.toLowerCase() + " " : "") + lower;
    return [...(arr || [])].sort((a, b) => b.length - a.length).find(x => x && hay.includes(x.toLowerCase())) || "";
  };
  const job = pick(lists.jobs, tmp.jobText); if (job) out.job = job;
  const reg = pick(lists.regions, tmp.regionText); if (reg) out.region = reg;
  const spec = pick(lists.specialties); if (spec) out.specialty = spec;
  const act = pick(lists.activities); if (act) out.activity = act;
  flags.push("name", "nickname");
  return { fields: out, flags: [...new Set(flags)] };
}

// ── ماسح QR بالكاميرا ──
function QRScanner({ onResult, onCancel, onError }) {
  const videoRef = useRef(null);
  useEffect(() => {
    let stream = null, timer = null, stopped = false, working = false;
    const canvas = document.createElement("canvas");
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("no camera api");
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        if (stopped) { stream.getTracks().forEach(t => t.stop()); return; }
        const v = videoRef.current; v.srcObject = stream; await v.play();
        timer = setInterval(async () => {
          if (working || stopped || !v.videoWidth) return;
          working = true;
          const w = Math.min(640, v.videoWidth), h = Math.round(v.videoHeight * w / v.videoWidth);
          canvas.width = w; canvas.height = h;
          canvas.getContext("2d", { willReadFrequently: true }).drawImage(v, 0, 0, w, h);
          const txt = await decodeQR(canvas);
          working = false;
          if (txt && !stopped) { stopped = true; clearInterval(timer); onResult(txt); }
        }, 300);
      } catch { onError("مقدرتش أفتح الكاميرا — اسمح للمتصفح بالوصول للكاميرا، أو استخدم «رفع صورة»."); }
    })();
    return () => { stopped = true; clearInterval(timer); stream?.getTracks().forEach(t => t.stop()); };
  }, []); // eslint-disable-line
  return (
    <div>
      <video ref={videoRef} playsInline muted style={{ width: "100%", maxHeight: 260, borderRadius: 10, background: "#000", objectFit: "cover" }} />
      <div style={{ fontSize: 12, color: "#6B7280", margin: "6px 0" }}>وجّه الكاميرا ناحية الـ QR… هيتقرا تلقائياً.</div>
      <button type="button" style={S.btnSecondary} onClick={onCancel}>إلغاء</button>
    </div>
  );
}

const QUICK_FLAG_LABELS = { phone: "الموبايل", phone2: "الرقم التاني", phone_missing: "الموبايل (مش موجود)", email: "الإيميل", website: "الموقع", name: "الاسم", nickname: "اسم الشهرة", job: "الوظيفة", specialty: "التخصص", activity: "النشاط", region: "المنطقة" };

function StatsBar({ leads, messages, allLeads, closingCount, closingBase }) {
  const today = todayStr();
  const lateCount = leads.filter(l => l.alert_date && l.alert_date < today).length;
  const hiddenCount = allLeads.filter(l => l.stage === "no_current_need").length;
  const stats = [
    { label: "إجمالي Leads",   val: leads.length,                                    color: "#4F5BD5" },
    { label: "Closing",         val: closingCount, color: "#3B6D11" },
    { label: "تنبيهات نشطة",  val: leads.filter(l => l.alert_date && l.alert_date >= today).length, color: "#BA7517" },
    { label: "متأخرة",          val: lateCount, color: "#DC2626" },
    { label: "تحويل",           val: pct(closingCount, closingBase), color: "#3B6D11" },
    { label: "تأخير",           val: pct(lateCount, leads.length),   color: "#DC2626" },
  ];
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: 12, marginBottom: 20 }}>
      {stats.map(s => (
        <div key={s.label} style={{ ...S.card, padding: "12px 16px" }}>
          <div style={{ fontSize: 12, color: "#888", marginBottom: 4 }}>{s.label}</div>
          <div style={{ fontSize: 26, fontWeight: 800, color: s.color }}>{s.val}</div>
        </div>
      ))}
      {hiddenCount > 0 && (
        <div style={{ ...S.card, padding: "12px 16px", border: "1px dashed #d1d5db" }}>
          <div style={{ fontSize: 12, color: "#9CA3AF", marginBottom: 4 }}>No Current Need</div>
          <div style={{ fontSize: 26, fontWeight: 800, color: "#9CA3AF" }}>{hiddenCount}</div>
        </div>
      )}
    </div>
  );
}

// ── Main ───────────────────────────────────────────────────────────
function NotesChat({ notes, loading, meId, isAdmin, onAdd, onDelete }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const boxRef = useRef(null);
  useEffect(() => { if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight; }, [notes.length]);
  async function send() {
    if (!text.trim() || busy) return;
    setBusy(true);
    const ok = await onAdd(text);
    setBusy(false);
    if (ok) setText("");
  }
  const fmt = iso => iso ? new Date(iso).toLocaleDateString("ar-EG", { day: "numeric", month: "numeric", year: "numeric" }) : "";
  return (
    <div>
      <div ref={boxRef} style={{ maxHeight: 220, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6, marginBottom: 8, background: "#f7f7f9", border: "1px solid #eee", borderRadius: 10, padding: 8 }}>
        {loading && notes.length === 0 && <div style={{ fontSize: 12, color: "#aaa", textAlign: "center", padding: 8 }}>جاري التحميل...</div>}
        {!loading && notes.length === 0 && <div style={{ fontSize: 12, color: "#aaa", textAlign: "center", padding: 8 }}>لا توجد متابعات بعد</div>}
        {notes.map(n => {
          const mine = !!n.author_id && n.author_id === meId;
          return (
            <div key={n.id} style={{ alignSelf: mine ? "flex-start" : "flex-end", maxWidth: "88%", background: mine ? "#E6F1FB" : "#fff", border: "1px solid " + (mine ? "#c9defa" : "#e5e5e5"), borderRadius: 10, padding: "6px 10px" }}>
              <div style={{ fontSize: 11, color: "#666", fontWeight: 700, marginBottom: 2, display: "flex", gap: 10, justifyContent: "space-between", alignItems: "center" }}>
                <span>{n.author_name || "—"} · {fmt(n.created_at)}</span>
                {(isAdmin || mine) && (
                  <button type="button" title="حذف" onClick={() => { if (confirm("حذف الرسالة؟")) onDelete(n.id); }}
                    style={{ background: "none", border: "none", color: "#c00", cursor: "pointer", fontSize: 14, lineHeight: 1, padding: 0 }}>×</button>
                )}
              </div>
              <div style={{ fontSize: 13, color: "#1a1a1a", whiteSpace: "pre-wrap", lineHeight: 1.6 }}>{n.body}</div>
            </div>
          );
        })}
      </div>
      <div style={{ display: "flex", gap: 6, alignItems: "flex-end" }}>
        <textarea style={{ ...S.inputBase, flex: 1, height: 52, resize: "none" }} value={text} onChange={e => setText(e.target.value)} placeholder="اكتب متابعة جديدة..." />
        <button type="button" style={{ ...S.btnPrimary, height: 36, opacity: busy || !text.trim() ? 0.6 : 1 }} disabled={busy || !text.trim()} onClick={send}>إرسال</button>
      </div>
    </div>
  );
}

function LoginScreen({ notice, onLoggedIn }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function submit(e) {
    e.preventDefault();
    if (!username.trim() || !password) return;
    setBusy(true); setErr("");
    const { data, error } = await supabase.auth.signInWithPassword({ email: toEmail(username), password });
    setBusy(false);
    if (error || !data?.session) { setErr("اسم المستخدم أو كلمة المرور غير صحيحة"); return; }
    try { localStorage.setItem(PW_KEY, String(Date.now())); } catch {}
    onLoggedIn(data.session);
  }
  return (
    <div dir="rtl" style={{ fontFamily: "'Segoe UI', Tahoma, Arial, sans-serif", background: "#f5f5f7", minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: 16, boxSizing: "border-box" }}>
      <form onSubmit={submit} style={{ background: "#fff", borderRadius: 14, padding: "1.75rem", width: "100%", maxWidth: 360, boxShadow: "0 4px 24px rgba(0,0,0,.08)", boxSizing: "border-box" }}>
        <div style={{ textAlign: "center", marginBottom: 18 }}>
          <div style={{ fontSize: 22, fontWeight: 800 }}>Sales CRM</div>
          <div style={{ fontSize: 12, color: "#aaa" }}>بواسطة HeroTec</div>
        </div>
        {notice && <div style={{ fontSize: 12, color: "#92400E", background: "#FEF3C7", border: "1px solid #fde8a8", borderRadius: 8, padding: "8px 10px", marginBottom: 12 }}>{notice}</div>}
        <Field label="اسم المستخدم">
          <input id="username" name="username" autoComplete="username" autoCapitalize="none" autoCorrect="off" style={{ ...S.inputBase, direction: "ltr", textAlign: "right" }}
            value={username} onChange={e => setUsername(e.target.value)} autoFocus />
        </Field>
        <Field label="كلمة المرور">
          <input id="password" name="password" type="password" autoComplete="current-password" style={{ ...S.inputBase, direction: "ltr", textAlign: "right" }}
            value={password} onChange={e => setPassword(e.target.value)} />
        </Field>
        {err && <div style={{ fontSize: 12, color: "#DC2626", marginBottom: 10 }}>{err}</div>}
        <button type="submit" style={{ ...S.btnPrimary, width: "100%", opacity: busy ? 0.7 : 1 }} disabled={busy}>{busy ? "جاري الدخول..." : "دخول"}</button>
      </form>
    </div>
  );
}

function CRMApp({ me, onSignOut }) {
  const isAdmin = me.role === "admin";
  const [leads, setLeads] = useState([]);
  const [messages, setMessages] = useState([]);
  const [history, setHistory] = useState([]);
  const [interests, setInterests] = useState([]);
  const [tasks, setTasks] = useState([]);
  const [assignees, setAssignees] = useState([]);
  const [regions, setRegions] = useState([]);
  const [jobs, setJobs] = useState([]);
  const [specialties, setSpecialties] = useState([]);
  const [activities, setActivities] = useState([]);
  const [activationCodes, setActivationCodes] = useState([]);
  const [thresholds, setThresholds] = useState([]);
  const [stockCounts, setStockCounts] = useState([]);
  const [stockLoaded, setStockLoaded] = useState(false);
  const [profiles, setProfiles] = useState([]);
  const [notes, setNotes] = useState([]);
  const [notesLoading, setNotesLoading] = useState(false);
  const [codesLoadedFor, setCodesLoadedFor] = useState(null);
  const [pinned, setPinned] = useState(null);
  const [ownerFilters, setOwnerFilters] = useState([]);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState(null);
  const [tab, setTab] = useState("table");
  const [modal, setModal] = useState(null);

  const [q, setQ] = useState("");
  const [stageFilters, setStageFilters] = useState([]);
  const [interestFilters, setInterestFilters] = useState([]);
  const [alertFilters, setAlertFilters] = useState([]);
  const [regionFilters, setRegionFilters] = useState([]);
  const [jobFilters, setJobFilters] = useState([]);
  const [specialtyFilters, setSpecialtyFilters] = useState([]);
  const [activityFilters, setActivityFilters] = useState([]);
  const [dateField, setDateField] = useState(""); // "created_at" | "alert_date"
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [showDupes, setShowDupes] = useState(false);
  const [sortConfig, setSortConfig] = useState({ key: "created_at", dir: "desc" });

  function handleSort(key) {
    setSortConfig(prev => prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" });
  }

  const showToast = useCallback((msg, type = "success") => { setToast({ msg, type }); setTimeout(() => setToast(null), 3000); }, []);

  const refreshStock = useCallback(async () => {
    const { data } = await supabase.rpc("book_stock");
    setStockCounts((data || []).map(r => ({ book: r.book, available: Number(r.available), issued: Number(r.issued) })));
    setStockLoaded(true);
  }, []);

  const filterSnapshot = useMemo(() => ({
    stage: stageFilters, interest: interestFilters, alert: alertFilters, region: regionFilters, job: jobFilters,
    specialty: specialtyFilters, activity: activityFilters, owner: ownerFilters, dupes: showDupes,
    dateField, dateFrom, dateTo, sort: sortConfig,
  }), [stageFilters, interestFilters, alertFilters, regionFilters, jobFilters, specialtyFilters, activityFilters, ownerFilters, showDupes, dateField, dateFrom, dateTo, sortConfig]);

  function applyFilterSnapshot(f) {
    setStageFilters(f.stage || []); setInterestFilters(f.interest || []); setAlertFilters(f.alert || []);
    setRegionFilters(f.region || []); setJobFilters(f.job || []); setSpecialtyFilters(f.specialty || []);
    setActivityFilters(f.activity || []); setOwnerFilters(f.owner || []); setShowDupes(!!f.dupes);
    setDateField(f.dateField || ""); setDateFrom(f.dateFrom || ""); setDateTo(f.dateTo || "");
    if (f.sort?.key) setSortConfig(f.sort);
  }

  // تحميل تدريجي: الجدول يظهر أول ما العملاء يوصلوا، وباقي البيانات تيجي في الخلفية
  useEffect(() => {
    let alive = true;
    const load = (query, setter) => query.then(r => { if (alive) setter(r.data || []); });
    setLoading(true);
    supabase.from("leads").select("*").order("created_at", { ascending: false })
      .then(r => { if (!alive) return; setLeads(r.data || []); setLoading(false); });
    load(supabase.from("messages").select("*").order("sort_order", { ascending: true }), setMessages);
    load(supabase.from("interests").select("*").order("name"), setInterests);
    load(supabase.from("tasks").select("*").order("created_at", { ascending: false }), setTasks);
    load(supabase.from("assignees").select("*").order("name"), setAssignees);
    load(supabase.from("regions").select("*").order("name"), setRegions);
    load(supabase.from("jobs").select("*").order("name"), setJobs);
    load(supabase.from("specialties").select("*").order("name"), setSpecialties);
    load(supabase.from("activities").select("*").order("name"), setActivities);
    load(supabase.from("stock_alert_thresholds").select("*"), setThresholds);
    if (isAdmin) load(supabase.from("profiles").select("*").order("created_at", { ascending: true }), setProfiles);
    refreshStock();
    supabase.from("user_prefs").select("pinned_filters").eq("user_id", me.id).maybeSingle().then(r => {
      if (!alive) return;
      const pf = r.data?.pinned_filters;
      if (pf) { setPinned(pf); applyFilterSnapshot(pf); }
    });
    return () => { alive = false; };
  }, []);

  // ── تحميل كسول عند فتح كارت عميل: أكواده المُسلَّمة + محادثة المتابعة ──
  useEffect(() => {
    if (modal?.type !== "edit-lead" || !modal?.data?.id) return;
    const id = modal.data.id;
    let alive = true;
    setCodesLoadedFor(null); setNotesLoading(true); setNotes([]);
    supabase.from("activation_codes").select("*").eq("lead_id", id).order("id", { ascending: true }).then(r => {
      if (!alive) return;
      setActivationCodes(prev => [...prev.filter(c => c.lead_id !== id), ...(r.data || [])]);
      setCodesLoadedFor(id);
    });
    supabase.from("lead_notes").select("*").eq("lead_id", id)
      .order("created_at", { ascending: true }).order("id", { ascending: true }).then(r => {
        if (!alive) return;
        setNotes(r.data || []); setNotesLoading(false);
      });
    return () => { alive = false; };
  }, [modal]);

  // ── تحميل كسول: سجل تاريخ العميل (لما تفتح نافذة التاريخ) ──
  const [historyLoading, setHistoryLoading] = useState(false);
  useEffect(() => {
    if (modal?.type !== "history" || !modal?.data?.id) return;
    const id = modal.data.id;
    let alive = true;
    setHistoryLoading(true);
    supabase.from("lead_history").select("*").eq("lead_id", id).order("created_at", { ascending: true })
      .then(r => {
        if (!alive) return;
        setHistory(prev => [...prev.filter(h => h.lead_id !== id), ...(r.data || [])]);
        setHistoryLoading(false);
      });
    return () => { alive = false; };
  }, [modal]);

  // ── منبّه صوتي أثناء فتح الموقع ──────────────────────────────────
  const [alarmOn, setAlarmOn] = useState(() => { try { return localStorage.getItem("crm_alarm") === "1"; } catch { return false; } });
  const [ringing, setRinging] = useState([]);
  const firedRef = useRef(new Set());
  const dataRef = useRef({ leads: [], tasks: [] });
  dataRef.current = { leads, tasks };
  function toggleAlarm() {
    const next = !alarmOn;
    if (next) { unlockAudio(); playAlarm(); }
    setAlarmOn(next);
    try { localStorage.setItem("crm_alarm", next ? "1" : "0"); } catch {}
  }
  useEffect(() => {
    if (!alarmOn) return;
    const unlock = () => unlockAudio();
    window.addEventListener("pointerdown", unlock, { once: true });
    function check() {
      const now = new Date();
      const pad = n => String(n).padStart(2, "0");
      const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      const nowMin = now.getHours() * 60 + now.getMinutes();
      const found = [];
      const scan = (arr, kind) => arr.forEach(x => {
        if (!x.alert_date || x.alert_date !== today || !x.alert_time || x.alert_done) return;
        const [h, m] = x.alert_time.split(":").map(Number);
        const diff = nowMin - (h * 60 + m);
        const key = `${kind}-${x.id}-${x.alert_date}-${x.alert_time}`;
        if (diff >= 0 && diff <= 10 && !firedRef.current.has(key)) {
          firedRef.current.add(key);
          found.push({ key, time: x.alert_time, title: kind === "lead" ? `متابعة: ${x.nickname || x.name || x.phone}` : `مهمة: ${x.title}`, note: kind === "lead" ? x.last_note : x.alert_note });
        }
      });
      scan(dataRef.current.leads, "lead");
      scan(dataRef.current.tasks, "task");
      if (found.length) { setRinging(prev => [...prev, ...found]); playAlarm(); }
    }
    check();
    const id = setInterval(check, 20000);
    return () => { clearInterval(id); window.removeEventListener("pointerdown", unlock); };
  }, [alarmOn]);

  // حساب الأرقام المكررة
  const dupPhones = useMemo(() => {
    const counts = {};
    leads.forEach(l => {
      const p = (l.phone || "").replace(/\s/g, "");
      if (p) counts[p] = (counts[p] || 0) + 1;
    });
    return new Set(Object.keys(counts).filter(p => counts[p] > 1));
  }, [leads]);

  const baseLeads = useMemo(() => {
    const today = todayStr();
    const tmrw = tomorrowStr();
    const eow = endOfWeekStr();
    const yest = offsetDateStr(-1);
    const dayBefore = offsetDateStr(-2);
    const dayAfter = offsetDateStr(2);
    const prevWeekStart = dateAddStr(eow, -13);
    const prevWeekEnd = dateAddStr(eow, -7);
    return leads.filter(l => {
      const text = `${l.nickname || ""} ${l.name || ""} ${l.phone || ""} ${l.phone2 || ""} ${l.job || ""} ${l.specialty || ""} ${l.activity || ""} ${l.email || ""}`;
      if (q && !text.includes(q)) return false;
      if (stageFilters.length > 0 && !stageFilters.includes(l.stage)) return false;
      if (interestFilters.length > 0 && !interestFilters.some(id => (l.interests || []).includes(Number(id)))) return false;
      if (regionFilters.length > 0 && !regionFilters.includes(l.region || "")) return false;
      if (jobFilters.length > 0 && !jobFilters.includes(l.job || "")) return false;
      if (specialtyFilters.length > 0 && !specialtyFilters.includes(l.specialty || "")) return false;
      if (activityFilters.length > 0 && !activityFilters.includes(l.activity || "")) return false;
      if (ownerFilters.length > 0 && !ownerFilters.includes(l.owner_id || "__none")) return false;
      if (showDupes && !dupPhones.has((l.phone || "").replace(/\s/g, ""))) return false;
      if (alertFilters.length > 0) {
        const matchAlert = alertFilters.some(f => {
          if (f === "today")    return l.alert_date === today;
          if (f === "tomorrow") return l.alert_date === tmrw;
          if (f === "yesterday") return l.alert_date === yest;
          if (f === "daybefore") return l.alert_date === dayBefore;
          if (f === "dayafter")  return l.alert_date === dayAfter;
          if (f === "week")     return l.alert_date && l.alert_date >= today && l.alert_date <= eow;
          if (f === "prevweek") return l.alert_date && l.alert_date >= prevWeekStart && l.alert_date <= prevWeekEnd;
          if (f === "overdue")  return l.alert_date && l.alert_date < today;
          if (f === "has")      return !!l.alert_date;
          if (f === "done")     return !!l.alert_done;
          if (f === "notdone")  return l.alert_date && !l.alert_done;
          return false;
        });
        if (!matchAlert) return false;
      }
      if (dateField && dateFrom) {
        const val = dateField === "created_at"  ? (l.created_at  || "").substring(0, 10)
                  : dateField === "updated_at"  ? (l.updated_at  || "").substring(0, 10)
                  :                               (l.alert_date   || "");
        if (!val || val < dateFrom) return false;
      }
      if (dateField && dateTo) {
        const val = dateField === "created_at"  ? (l.created_at  || "").substring(0, 10)
                  : dateField === "updated_at"  ? (l.updated_at  || "").substring(0, 10)
                  :                               (l.alert_date   || "");
        if (!val || val > dateTo) return false;
      }
      return true;
    });
  }, [leads, q, stageFilters, interestFilters, alertFilters, regionFilters, jobFilters, specialtyFilters, activityFilters, ownerFilters, showDupes, dupPhones, dateField, dateFrom, dateTo]);

  // الشاشة الافتراضية (بدون فلتر مرحلة): كل المراحل ما عدا Closing و No Current Need
  const filteredLeads = useMemo(
    () => stageFilters.length > 0 ? baseLeads : baseLeads.filter(l => l.stage !== "closing" && l.stage !== "no_current_need"),
    [baseLeads, stageFilters]);

  const saveLead = useCallback(async (form, selectedMsg) => {
    setSaving(true);
    const editing = modal?.data;
    const payload = {
      nickname: form.nickname, phone: form.phone, name: form.name || null,
      email:     (form.email || "").trim() || null,
      job: form.job || null, specialty: form.job === "طبيب" ? (form.specialty || null) : null,
      activity: form.activity || null, comment: form.comment || null,
      company:   form.company   || null,
      region:    form.region    || null,
      address:   form.address   || null,
      phone2: (form.phone2 || "").trim() || null,
      website: (form.website || "").trim() || null,
      alert_date: form.alert_date || null, alert_time: form.alert_date ? (form.alert_time || null) : null,
      alert_done: !!form.alert_done, interests: form.interests,
    };
    if (editing?.id) {
      const stageChanged = form.stage !== editing.stage;
      const { data, error } = await supabase.from("leads").update({ ...payload, ...(isAdmin ? { owner_id: form.owner_id || null } : {}), stage: form.stage, updated_at: new Date().toISOString() }).eq("id", editing.id).select().single();
      if (error) { showToast("خطأ في الحفظ", "error"); setSaving(false); return; }
      setLeads(prev => prev.map(l => l.id === data.id ? data : l));
      if (stageChanged) {
        const { data: h } = await supabase.from("lead_history").insert({ lead_id: data.id, stage: form.stage, comment: form.comment }).select().single();
        if (h) setHistory(prev => [...prev, h]);
      }
      showToast("تم الحفظ ✓");
    } else {
      const initialStage = form.stage || "lead";
      const { data, error } = await supabase.from("leads").insert({ ...payload, owner_id: (isAdmin && form.owner_id) || me.id, stage: initialStage }).select().single();
      if (error) { showToast("خطأ في الإضافة", "error"); setSaving(false); return; }
      setLeads(prev => [data, ...prev]);
      const { data: h0 } = await supabase.from("lead_history").insert({ lead_id: data.id, stage: initialStage, comment: form.comment }).select().single();
      if (h0) setHistory(prev => [...prev, h0]);
      if ((form.firstNote || "").trim()) {
        const { error: noteErr } = await supabase.from("lead_notes").insert({ lead_id: data.id, body: form.firstNote.trim(), author_name: me.name });
        if (!noteErr) setLeads(prev => prev.map(l => l.id === data.id ? { ...l, last_note: form.firstNote.trim() } : l));
      }
      const canAdvance = initialStage === "lead" || initialStage === "qualification";
      if (selectedMsg && !canAdvance) {
        sendWA(form.phone, selectedMsg.body, data, null);
        showToast("تمت الإضافة وفُتح واتساب ✓");
      } else if (selectedMsg) {
        sendWA(form.phone, selectedMsg.body, data, null);
        // تحويل تلقائي لـ Send Demo بعد إرسال أول رسالة
        const { data: advanced } = await supabase.from("leads")
          .update({ stage: "send_demo", updated_at: new Date().toISOString() })
          .eq("id", data.id).select().single();
        if (advanced) {
          setLeads(prev => prev.map(l => l.id === advanced.id ? advanced : l));
          const { data: h1 } = await supabase.from("lead_history").insert({ lead_id: data.id, stage: "send_demo", comment: "تحويل تلقائي بعد إرسال واتساب" }).select().single();
          if (h1) setHistory(prev => [...prev, h1]);
          showToast("تمت الإضافة وتحويل لـ Send Demo ✓");
        } else {
          showToast("تمت الإضافة وفُتح واتساب ✓");
        }
      } else {
        showToast("تمت الإضافة ✓");
      }
    }
    setSaving(false); setModal(null);
  }, [modal, showToast, isAdmin, me.id, me.name]);

  const addNote = useCallback(async (leadId, body) => {
    const text = (body || "").trim();
    if (!text) return false;
    const { data, error } = await supabase.from("lead_notes").insert({ lead_id: leadId, body: text, author_name: me.name }).select().single();
    if (error) { showToast("تعذّر إضافة الرسالة", "error"); return false; }
    setNotes(prev => [...prev, data]);
    setLeads(prev => prev.map(l => l.id === leadId ? { ...l, last_note: data.body } : l));
    return true;
  }, [me.name, showToast]);

  const deleteNote = useCallback(async (leadId, id) => {
    const { error } = await supabase.from("lead_notes").delete().eq("id", id);
    if (error) { showToast("تعذّر الحذف", "error"); return; }
    const remaining = notes.filter(n => n.id !== id);
    setNotes(remaining);
    setLeads(prev => prev.map(l => l.id === leadId ? { ...l, last_note: remaining.length ? remaining[remaining.length - 1].body : null } : l));
  }, [showToast, notes]);

  const savePinned = useCallback(async (snap) => {
    const { error } = await supabase.from("user_prefs").upsert({ user_id: me.id, pinned_filters: snap, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
    if (error) { showToast("تعذّر حفظ التثبيت", "error"); return; }
    setPinned(snap);
    showToast(snap ? "تم تثبيت الفلتر ✓" : "تم إلغاء التثبيت");
  }, [me.id, showToast]);

  const updateProfile = useCallback(async (id, patch) => {
    const { data, error } = await supabase.from("profiles").update(patch).eq("id", id).select().single();
    if (error) { showToast("تعذّر التحديث", "error"); return; }
    setProfiles(prev => prev.map(p => p.id === id ? data : p));
    showToast("تم التحديث ✓");
  }, [showToast]);

  const deleteLead = useCallback(async (id) => {
    await supabase.from("lead_history").delete().eq("lead_id", id);
    await supabase.from("leads").delete().eq("id", id);
    setLeads(prev => prev.filter(l => l.id !== id));
    setHistory(prev => prev.filter(h => h.lead_id !== id));
    showToast("تم الحذف");
  }, [showToast]);

  const saveMsg = useCallback(async (form) => {
    if (!form.title.trim() || !form.body.trim()) { alert("العنوان والنص مطلوبين"); return; }
    setSaving(true);
    const editing = modal?.data;
    const payload = { title: form.title, tag: form.tag, body: form.body, project_id: form.project_id ? Number(form.project_id) : null };
    if (editing?.id) {
      const { data, error } = await supabase.from("messages").update(payload).eq("id", editing.id).select().single();
      if (error) { showToast("خطأ", "error"); setSaving(false); return; }
      setMessages(prev => prev.map(m => m.id === data.id ? data : m));
    } else {
      const maxOrder = messages.reduce((mx, m) => Math.max(mx, m.sort_order || 0), 0);
      const { data, error } = await supabase.from("messages").insert({ ...payload, sort_order: maxOrder + 1 }).select().single();
      if (error) { showToast("خطأ", "error"); setSaving(false); return; }
      setMessages(prev => [...prev, data]);
    }
    setSaving(false); setModal(null); showToast("تم الحفظ ✓");
  }, [modal, messages, showToast]);

  const deleteMsg = useCallback(async (id) => {
    await supabase.from("messages").delete().eq("id", id);
    setMessages(prev => prev.filter(m => m.id !== id));
    showToast("تم الحذف");
  }, [showToast]);

  const advanceStage = useCallback(async (leadId, newStage) => {
    const lead = leads.find(l => l.id === leadId);
    if (!lead || lead.stage === newStage) return;
    const { data } = await supabase.from("leads")
      .update({ stage: newStage, updated_at: new Date().toISOString(), ...(newStage === "closing" ? { alert_date: null, alert_time: null, alert_done: false } : {}) })
      .eq("id", leadId).select().single();
    if (data) {
      setLeads(prev => prev.map(l => l.id === leadId ? data : l));
      await supabase.from("lead_history").insert({ lead_id: leadId, stage: newStage, comment: "تحويل تلقائي بعد إرسال واتساب" });
      showToast(`تم التحويل إلى ${newStage === "send_demo" ? "Send Demo" : newStage} ✓`);
    }
  }, [leads, showToast]);

  const reorderMsgs = useCallback(async (newOrder) => {
    setMessages(newOrder);
    const updates = newOrder.map((m, i) =>
      supabase.from("messages").update({ sort_order: i + 1 }).eq("id", m.id)
    );
    await Promise.all(updates);
  }, []);

  const saveTask = useCallback(async (form) => {
    if (!form.title.trim()) { alert("اسم المهمة مطلوب"); return; }
    setSaving(true);
    const editing = modal?.data;
    const payload = {
      title:       form.title,
      project_id:  form.project_id  ? Number(form.project_id)  : null,
      assignee_id: form.assignee_id ? Number(form.assignee_id) : null,
      description: form.description || null,
      report:      form.report      || null,
      status:      form.status      || "Not Started",
      priority:    form.priority    || "Medium",
      alert_note:  form.alert_note  || null,
      alert_date:  form.alert_date  || null,
      alert_time:  form.alert_date ? (form.alert_time || null) : null,
      alert_done:  !!form.alert_done,
    };
    if (editing?.id) {
      const { data, error } = await supabase.from("tasks").update({ ...(isAdmin ? payload : userTaskPayload(payload)), updated_at: new Date().toISOString() }).eq("id", editing.id).select().single();
      if (error) { showToast("خطأ في الحفظ", "error"); setSaving(false); return; }
      setTasks(prev => prev.map(t => t.id === data.id ? data : t));
    } else {
      const { data, error } = await supabase.from("tasks").insert(payload).select().single();
      if (error) { showToast("خطأ في الإضافة", "error"); setSaving(false); return; }
      setTasks(prev => [data, ...prev]);
    }
    setSaving(false); setModal(null); showToast("تم الحفظ ✓");
  }, [modal, showToast, isAdmin]);

  const deleteTask = useCallback(async (id) => {
    await supabase.from("tasks").delete().eq("id", id);
    setTasks(prev => prev.filter(t => t.id !== id));
    showToast("تم الحذف");
  }, [showToast]);

  const addAssignee = useCallback(async (name) => {
    setSaving(true);
    const { data, error } = await supabase.from("assignees").insert({ name }).select().single();
    setSaving(false);
    if (error) { showToast("موجود أو خطأ", "error"); return; }
    setAssignees(prev => [...prev, data].sort((a, b) => a.name.localeCompare(b.name, "ar")));
    showToast("تمت الإضافة ✓");
  }, [showToast]);

  const deleteAssignee = useCallback(async (id) => {
    await supabase.from("assignees").delete().eq("id", id);
    setAssignees(prev => prev.filter(a => a.id !== id));
    showToast("تم الحذف");
  }, [showToast]);

  const addLookup = useCallback(async (table, name, setter) => {
    setSaving(true);
    const { data, error } = await supabase.from(table).insert({ name }).select().single();
    setSaving(false);
    if (error) { showToast("موجود أو خطأ", "error"); return null; }
    setter(prev => [...prev, data].sort((a, b) => a.name.localeCompare(b.name, "ar")));
    showToast("تمت الإضافة ✓");
    return data;
  }, [showToast]);

  const deleteLookup = useCallback(async (table, id, setter) => {
    await supabase.from(table).delete().eq("id", id);
    setter(prev => prev.filter(x => x.id !== id));
    showToast("تم الحذف");
  }, [showToast]);

  const updateInterestColor = useCallback(async (id, color) => {
    await supabase.from("interests").update({ color }).eq("id", id);
    setInterests(prev => prev.map(p => p.id === id ? { ...p, color } : p));
  }, []);

  // ── تحديد متعدد للإرسال الجماعي ───────────────────────────────────
  const toggleSelect = useCallback((id) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }, []);
  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);

  const bulkEditField = useCallback(async (field, value) => {
    setSaving(true);
    const ids = Array.from(selectedIds);
    const patch = { [field]: value, ...(field === "stage" && value === "closing" ? { alert_date: null, alert_time: null, alert_done: false } : {}) };
    const { error } = await supabase.from("leads").update(patch).in("id", ids);
    setSaving(false);
    if (error) { showToast("حدث خطأ أثناء التعديل الجماعي", "error"); return; }
    setLeads(prev => prev.map(l => ids.includes(l.id) ? { ...l, ...patch } : l));
    showToast(`تم تعديل ${ids.length} عميل ✓`);
    setSelectedIds(new Set());
    setModal(null);
  }, [selectedIds, showToast]);

  // ── مخزون أكواد التفعيل ────────────────────────────────────────────
  // قائمة أسماء الكتب: اتحاد مجالات الاهتمام + أي كتاب موجود فعلاً في المخزون
  const bookNames = useMemo(() => {
    const names = new Set(interests.map(i => i.name));
    stockCounts.forEach(c => names.add(c.book));
    thresholds.forEach(t => names.add(t.book));
    return [...names].sort((a, b) => a.localeCompare(b, "ar"));
  }, [interests, stockCounts, thresholds]);

  const stockByBook = useMemo(() => {
    const map = {};
    bookNames.forEach(b => { map[b] = { available: 0, issued: 0 }; });
    stockCounts.forEach(c => { map[c.book] = { available: c.available, issued: c.issued }; });
    return map;
  }, [bookNames, stockCounts]);

  const ownerNames = useMemo(() => Object.fromEntries(profiles.map(p => [p.id, p.display_name || p.username])), [profiles]);

  function thresholdFor(book) {
    const t = thresholds.find(x => x.book === book);
    return t ? t.threshold : 5;
  }

  const importCodes = useCallback(async (book, codes) => {
    const clean = [...new Set(codes.map(c => String(c).trim()).filter(Boolean))];
    if (clean.length === 0) { showToast("لا توجد أكواد صالحة في الملف", "error"); return; }
    setSaving(true);
    const rows = clean.map(code => ({ book, code, status: "available" }));
    const { data, error } = await supabase.from("activation_codes")
      .upsert(rows, { onConflict: "code", ignoreDuplicates: true })
      .select();
    setSaving(false);
    if (error) { showToast("خطأ في الاستيراد", "error"); return; }
    // أعد تحميل المخزون كامل لضمان دقة العدّادات (upsert مع ignoreDuplicates لا يرجّع المكرر)
    refreshStock();
    const added = (data || []).length;
    showToast(`تم استيراد ${added} كود جديد ✓${added < clean.length ? ` (${clean.length - added} موجود مسبقاً)` : ""}`);
  }, [showToast, refreshStock]);

  const clearAvailableCodes = useCallback(async (book, count) => {
    if (!confirm(`حذف ${count} كود متاح من "${book}"؟\nالأكواد المُسلَّمة للعملاء لن تتأثر. لا يمكن التراجع.`)) return;
    setSaving(true);
    const { error } = await supabase.from("activation_codes").delete().eq("book", book).eq("status", "available");
    setSaving(false);
    if (error) { showToast("خطأ في الحذف", "error"); return; }
    refreshStock();
    showToast(`تم حذف ${count} كود من "${book}"`);
  }, [showToast]);

  const setThreshold = useCallback(async (book, value) => {
    const n = Math.max(0, Number(value) || 0);
    const { data } = await supabase.from("stock_alert_thresholds")
      .upsert({ book, threshold: n }, { onConflict: "book" }).select().single();
    if (data) setThresholds(prev => [...prev.filter(t => t.book !== book), data]);
  }, []);

  const issueCodes = useCallback(async (lead, book, qty) => {
    setSaving(true);
    const { data, error } = await supabase.rpc("issue_activation_codes", { p_lead_id: lead.id, p_book: book, p_qty: qty });
    setSaving(false);
    if (error) { showToast("خطأ في إصدار الأكواد", "error"); return null; }
    if (!data || data.length === 0) { showToast(`لا يوجد مخزون متاح لكتاب ${book}`, "error"); return null; }
    setActivationCodes(prev => [...prev.filter(c => !data.some(d => d.id === c.id)), ...data]);
    refreshStock();
    await supabase.from("lead_history").insert({
      lead_id: lead.id, stage: lead.stage,
      comment: `تم إصدار ${data.length} كود تفعيل (${book}): ${data.map(c => c.code).join(", ")}`,
    });
    setHistory(prev => [...prev, { lead_id: lead.id, stage: lead.stage, comment: "إصدار أكواد", created_at: new Date().toISOString() }]);
    if (data.length < qty) showToast(`تم إصدار ${data.length} فقط من ${qty} — المخزون قارب على الانتهاء`, "error");
    else showToast(`تم إصدار ${data.length} كود ✓`);
    return data;
  }, [showToast, refreshStock]);

  const ALL_TABS = [
    { id: "table",    label: "جدول" },
    { id: "kanban",   label: "Kanban Board" },
    { id: "msgs",     label: "مكتبة الرسائل" },
    { id: "tasks",    label: "المهام" },
    { id: "stock",    label: "مخزون الأكواد" },
    { id: "settings", label: "الإعدادات" },
  ];
  const TABS = isAdmin ? ALL_TABS : ALL_TABS.filter(t => ["table", "kanban", "msgs", "tasks"].includes(t.id));
  const leadHistory = modal?.data?.id ? history.filter(h => h.lead_id === modal.data.id) : [];
  const hasFilters = q || stageFilters.length > 0 || interestFilters.length > 0 || alertFilters.length > 0 || regionFilters.length > 0 || jobFilters.length > 0 || specialtyFilters.length > 0 || activityFilters.length > 0 || ownerFilters.length > 0 || showDupes || dateFrom || dateTo;
  const activeFilterCount = [stageFilters, interestFilters, alertFilters, regionFilters, jobFilters, specialtyFilters, activityFilters, ownerFilters].filter(a => a.length > 0).length + (showDupes ? 1 : 0) + (dateField && (dateFrom || dateTo) ? 1 : 0);

  return (
    <div dir="rtl" style={{ fontFamily: "'Segoe UI', Tahoma, Arial, sans-serif", background: "#f5f5f7", minHeight: "100vh", paddingBottom: "2rem", overflowX: "hidden", maxWidth: "100vw" }}>
      {toast && <Toast msg={toast.msg} type={toast.type} />}
      {ringing.length > 0 && (
        <div style={{ position: "fixed", top: 10, left: 10, right: 10, zIndex: 300, display: "flex", flexDirection: "column", gap: 8 }}>
          {ringing.map(r => (
            <div key={r.key} style={{ background: "#FEF3C7", border: "1.5px solid #D97706", borderRadius: 12, padding: "12px 14px", display: "flex", alignItems: "center", gap: 10, boxShadow: "0 6px 20px rgba(0,0,0,.2)" }}>
              <span style={{ fontSize: 22 }}>⏰</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 14, color: "#92400E" }}>{r.title} — {r.time}</div>
                {r.note && <div style={{ fontSize: 12, color: "#78350F", marginTop: 2 }}>{r.note}</div>}
              </div>
              <button style={S.btnPrimary} onClick={() => setRinging(prev => prev.filter(x => x.key !== r.key))}>تمام</button>
            </div>
          ))}
        </div>
      )}
      <div style={{ background: "#fff", borderBottom: "1px solid #eee", padding: "14px 24px", display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 20 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 20, fontWeight: 800 }}>Sales CRM</span>
          <span style={{ fontSize: 12, color: "#aaa" }}>بواسطة HeroTec</span>
          <button onClick={toggleAlarm} title="المنبّه الصوتي يعمل والموقع مفتوح فقط"
            style={{ ...S.btnSecondary, padding: "3px 10px", fontSize: 12, marginInlineStart: 6, background: alarmOn ? "#EAF3DE" : "#fafafa", color: alarmOn ? "#173404" : "#666" }}>
            {alarmOn ? "🔔 المنبّه مفعّل" : "🔕 المنبّه مغلق"}
          </button>
          <span style={{ fontSize: 12, color: "#555" }}>👤 {me.name}{isAdmin ? " (أدمن)" : ""}</span>
          <button onClick={onSignOut} style={{ ...S.btnSecondary, padding: "3px 10px", fontSize: 12 }}>خروج</button>
        </div>
        {tab !== "settings" && tab !== "stock" && !(tab === "tasks" && !isAdmin) && (
          <button style={S.btnPrimary} onClick={() => setModal({ type: tab === "tasks" ? "add-task" : "add-lead" })}>
            {tab === "tasks" ? "+ مهمة جديدة" : "+ إضافة Lead"}
          </button>
        )}
      </div>

      <div style={{ padding: "0 24px" }}>
        {loading ? <Spinner /> : (
          <>
            {/* Stats now use filteredLeads */}
            <StatsBar leads={filteredLeads} messages={messages} allLeads={leads} closingCount={baseLeads.filter(l => l.stage === "closing").length} closingBase={stageFilters.length > 0 ? baseLeads.length : baseLeads.filter(l => l.stage !== "no_current_need").length} />

            <div style={{ display: "flex", gap: 6, marginBottom: 16, background: "#efefef", borderRadius: 10, padding: 4, width: "fit-content", maxWidth: "100%", overflowX: "auto" }}>
              {TABS.map(t => (
                <button key={t.id} onClick={() => setTab(t.id)}
                  style={{ padding: "7px 18px", fontSize: 13, fontWeight: tab === t.id ? 700 : 500, borderRadius: 8, border: "none", cursor: "pointer", background: tab === t.id ? "#fff" : "transparent", color: tab === t.id ? "#1a1a1a" : "#666", boxShadow: tab === t.id ? "0 1px 4px rgba(0,0,0,.08)" : "none" }}>
                  {t.label}
                </button>
              ))}
            </div>

            {(tab === "kanban" || tab === "table") && (
              <div style={{ marginBottom: 16, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", position: "relative" }}>
                <input style={{ ...S.inputBase, flex: 1, minWidth: 160, maxWidth: 260, height: 36 }} value={q} onChange={e => setQ(e.target.value)} placeholder="ابحث بالاسم أو الموبايل..." />
                <FiltersPanel
                  stageFilters={stageFilters} setStageFilters={setStageFilters}
                  interests={interests} interestFilters={interestFilters} setInterestFilters={setInterestFilters}
                  alertFilters={alertFilters} setAlertFilters={setAlertFilters}
                  regions={regions} regionFilters={regionFilters} setRegionFilters={setRegionFilters}
                  jobs={jobs} jobFilters={jobFilters} setJobFilters={setJobFilters}
                  specialties={specialties} specialtyFilters={specialtyFilters} setSpecialtyFilters={setSpecialtyFilters}
                  activities={activities} activityFilters={activityFilters} setActivityFilters={setActivityFilters}
                  owners={isAdmin ? profiles : null} ownerFilters={ownerFilters} setOwnerFilters={setOwnerFilters}
                  showDupes={showDupes} setShowDupes={setShowDupes} dupCount={dupPhones.size}
                  dateField={dateField} setDateField={setDateField} dateFrom={dateFrom} setDateFrom={setDateFrom} dateTo={dateTo} setDateTo={setDateTo}
                  activeCount={activeFilterCount} sortConfig={sortConfig} setSortConfig={setSortConfig}
                  onClear={() => { setQ(""); setStageFilters([]); setInterestFilters([]); setAlertFilters([]); setRegionFilters([]); setJobFilters([]); setSpecialtyFilters([]); setActivityFilters([]); setOwnerFilters([]); setShowDupes(false); setDateField(""); setDateFrom(""); setDateTo(""); }}
                />
                {!pinned && (
                  <button style={{ ...S.btnSecondary, height: 36, padding: "0 12px", fontSize: 13, opacity: activeFilterCount > 0 ? 1 : 0.5 }}
                    disabled={activeFilterCount === 0} title="يحفظ الفلاتر الحالية ويطبّقها تلقائياً كل ما تفتح الموقع"
                    onClick={() => savePinned(filterSnapshot)}>📌 تثبيت الفلتر</button>
                )}
                {pinned && stableStr(pinned) === stableStr(filterSnapshot) && (
                  <button style={{ ...S.btnSecondary, height: 36, padding: "0 12px", fontSize: 13, background: "#EEEDFE", color: "#3C3489", fontWeight: 700 }}
                    title="اضغط لإلغاء التثبيت" onClick={() => savePinned(null)}>📌 مثبّت — إلغاء</button>
                )}
                {pinned && stableStr(pinned) !== stableStr(filterSnapshot) && (
                  <>
                    <button style={{ ...S.btnSecondary, height: 36, padding: "0 12px", fontSize: 13 }} onClick={() => savePinned(filterSnapshot)}>📌 تحديث التثبيت</button>
                    <button style={{ ...S.btnSecondary, height: 36, padding: "0 10px", fontSize: 13, color: "#c00" }} title="إلغاء التثبيت" onClick={() => savePinned(null)}>✕</button>
                  </>
                )}
                {hasFilters && (
                  <button style={{ ...S.btnSecondary, height: 36, padding: "0 14px" }}
                    onClick={() => { setQ(""); setStageFilters([]); setInterestFilters([]); setAlertFilters([]); setRegionFilters([]); setJobFilters([]); setSpecialtyFilters([]); setActivityFilters([]); setOwnerFilters([]); setShowDupes(false); setDateField(""); setDateFrom(""); setDateTo(""); }}>
                    مسح الفلاتر
                  </button>
                )}
              </div>
            )}

            {(tab === "kanban" || tab === "table") && selectedIds.size > 0 && (
              <div style={{ position: "sticky", top: 0, zIndex: 5, display: "flex", alignItems: "center", gap: 10, background: "#EEEDFE", border: "1px solid #c7c2f5", borderRadius: 10, padding: "8px 14px", marginBottom: 12 }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: "#3C3489" }}>تم تحديد {selectedIds.size} عميل</span>
                <button style={{ ...S.btnPrimary, padding: "6px 14px", fontSize: 12 }} onClick={() => setModal({ type: "bulk-send" })}>📤 إرسال جماعي</button>
                {isAdmin && <button style={{ ...S.btnSecondary, padding: "6px 14px", fontSize: 12 }} onClick={() => setModal({ type: "bulk-edit", data: { field: "owner_id" } })}>👤 تعيين لمستخدم</button>}
                <button style={{ ...S.btnSecondary, padding: "6px 14px", fontSize: 12 }} onClick={() => setModal({ type: "bulk-edit" })}>✏️ تعديل جماعي</button>
                <button style={{ ...S.btnSecondary, padding: "6px 14px", fontSize: 12 }} onClick={clearSelection}>إلغاء التحديد</button>
              </div>
            )}

            {tab === "kanban"   && <KanbanView leads={filteredLeads} interests={interests} dupPhones={dupPhones} stageFilters={stageFilters} selectedIds={selectedIds} onToggleSelect={toggleSelect} onEdit={l => setModal({ type: "edit-lead", data: l })} onDelete={deleteLead} onWA={l => setModal({ type: "send-wa", data: l })} onHistory={l => setModal({ type: "history", data: l })} />}
            {tab === "table"    && <TableView  showOwner={isAdmin} ownerNames={ownerNames} leads={filteredLeads} interests={interests} dupPhones={dupPhones} selectedIds={selectedIds} onToggleSelect={toggleSelect} onEdit={l => setModal({ type: "edit-lead", data: l })} onDelete={deleteLead} onWA={l => setModal({ type: "send-wa", data: l })} onHistory={l => setModal({ type: "history", data: l })} sortConfig={sortConfig} onSort={handleSort} />}
            {tab === "msgs"     && <MsgsView messages={messages} projects={interests} onAdd={() => setModal({ type: "add-msg" })} onEdit={m => setModal({ type: "edit-msg", data: m })} onDelete={deleteMsg} onManageProjects={() => setModal({ type: "manage-interests" })} onReorder={reorderMsgs} readOnly={!isAdmin} />}
            {tab === "tasks"    && <TasksView tasks={tasks} projects={interests} assignees={assignees} onAdd={() => setModal({ type: "add-task" })} onEdit={t => setModal({ type: "edit-task", data: t })} onDelete={deleteTask} onManageAssignees={() => setModal({ type: "manage-assignees" })} readOnly={!isAdmin} />}
            {tab === "stock"    && isAdmin && !stockLoaded && <Spinner />}
            {tab === "stock"    && isAdmin && stockLoaded && <StockView bookNames={bookNames} stockByBook={stockByBook} thresholdFor={thresholdFor} onSetThreshold={setThreshold} onImport={book => setModal({ type: "import-codes", data: { book } })} onClearAvailable={clearAvailableCodes} />}
            {tab === "settings" && isAdmin && (
              <SettingsView
                regions={regions} jobs={jobs} specialties={specialties} activities={activities}
                interests={interests} assignees={assignees} saving={saving}
                onAddLookup={(table, name) => addLookup(table, name, { regions: setRegions, jobs: setJobs, specialties: setSpecialties, activities: setActivities, interests: setInterests }[table])}
                onDeleteLookup={(table, id) => deleteLookup(table, id, { regions: setRegions, jobs: setJobs, specialties: setSpecialties, activities: setActivities, interests: setInterests }[table])}
                onUpdateInterestColor={updateInterestColor}
                onAddAssignee={addAssignee} onDeleteAssignee={deleteAssignee}
                profiles={profiles} meId={me.id} onUpdateProfile={updateProfile}
              />
            )}
          </>
        )}
      </div>

      {(modal?.type === "add-lead" || modal?.type === "edit-lead") && (
        <LeadModal lead={modal.data} messages={messages} projects={interests} interests={interests}
          regions={regions} jobs={jobs} specialties={specialties} activities={activities}
          onQuickAddRegion={name => addLookup("regions", name, setRegions)}
          onQuickAddJob={name => addLookup("jobs", name, setJobs)}
          onQuickAddSpecialty={name => addLookup("specialties", name, setSpecialties)}
          onQuickAddActivity={name => addLookup("activities", name, setActivities)}
          onSave={saveLead} onClose={() => setModal(null)} loading={saving}
          onManageInterests={isAdmin ? () => setModal({ type: "manage-interests" }) : undefined}
          me={me} owners={isAdmin ? profiles : null} notes={notes} notesLoading={notesLoading}
          onAddNote={text => addNote(modal.data.id, text)} onDeleteNote={id => deleteNote(modal.data.id, id)}
          onStageAdvance={advanceStage}
          bookNames={bookNames} stockByBook={stockByBook}
          codesReady={codesLoadedFor === modal.data?.id}
          issuedCodes={modal.data ? activationCodes.filter(c => c.lead_id === modal.data.id) : []}
          onIssueCodes={(book, qty) => issueCodes(modal.data, book, qty)} />
      )}
      {modal?.type === "send-wa" && <SendWAModal lead={modal.data} messages={messages} projects={interests} onClose={() => setModal(null)} onStageAdvance={advanceStage} />}
      {(modal?.type === "add-msg" || modal?.type === "edit-msg") && (
        <MsgModal msg={modal.data} projects={interests} onSave={saveMsg} onClose={() => setModal(null)} loading={saving}
          onManageProjects={() => setModal({ type: "manage-interests" })} />
      )}
      {modal?.type === "history" && <HistoryModal lead={modal.data} history={leadHistory} loading={historyLoading} onClose={() => setModal(null)} />}
      {(modal?.type === "add-task" || modal?.type === "edit-task") && (
        <TaskModal restricted={!isAdmin} task={modal.data} projects={interests} assignees={assignees} onSave={saveTask} onClose={() => setModal(null)} loading={saving} />
      )}
      {modal?.type === "manage-assignees" && (
        <ManageListModal title="إدارة المنفذين" items={assignees} saving={saving}
          onAdd={addAssignee} onDelete={deleteAssignee} onClose={() => setModal(null)} />
      )}
      {modal?.type === "manage-interests" && (
        <ManageListModal title="إدارة الكتب / المجالات" items={interests} saving={saving} showColor
          onAdd={name => addLookup("interests", name, setInterests)}
          onDelete={id => deleteLookup("interests", id, setInterests)}
          onUpdateColor={updateInterestColor}
          onClose={() => setModal(null)} />
      )}
      {modal?.type === "bulk-send" && (
        <BulkSendModal
          leads={leads.filter(l => selectedIds.has(l.id))}
          messages={messages} projects={interests}
          onStageAdvance={advanceStage}
          onDone={id => setSelectedIds(prev => { const n = new Set(prev); n.delete(id); return n; })}
          onClose={() => setModal(null)} />
      )}
      {modal?.type === "bulk-edit" && (
        <BulkEditModal owners={isAdmin ? profiles : null} initialField={modal.data?.field}
          leads={leads.filter(l => selectedIds.has(l.id))}
          regions={regions} jobs={jobs} specialties={specialties} activities={activities}
          saving={saving} onApply={bulkEditField} onClose={() => setModal(null)} />
      )}
      {modal?.type === "import-codes" && (
        <ImportCodesModal book={modal.data.book} bookNames={bookNames} saving={saving}
          onImport={importCodes} onClose={() => setModal(null)} />
      )}
    </div>
  );
}

export default function App() {
  const [st, setSt] = useState({ status: "loading", me: null, notice: "" });

  const enter = useCallback(async (session) => {
    const { data: prof, error } = await supabase.from("profiles").select("*").eq("id", session.user.id).maybeSingle();
    if (error) { setSt({ status: "error", me: null, notice: "" }); return; }
    if (!prof) {
      await supabase.auth.signOut();
      setSt({ status: "out", me: null, notice: "الحساب غير مفعّل في النظام — تواصل مع الأدمن" });
      return;
    }
    setSt({ status: "in", me: { id: session.user.id, role: prof.role, name: prof.display_name || prof.username, username: prof.username }, notice: "" });
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!alive) return;
      if (!session) { setSt({ status: "out", me: null, notice: "" }); return; }
      if (pwExpired()) {
        await supabase.auth.signOut();
        if (alive) setSt({ status: "out", me: null, notice: "مرّ 30 يوم على آخر تسجيل دخول — اكتب كلمة المرور من جديد" });
        return;
      }
      enter(session);
    })();
    const { data: sub } = supabase.auth.onAuthStateChange(event => {
      if (event === "SIGNED_OUT") setSt(s0 => s0.status === "out" ? s0 : { status: "out", me: null, notice: "" });
    });
    return () => { alive = false; sub.subscription.unsubscribe(); };
  }, [enter]);

  useEffect(() => {
    if (st.status !== "in") return;
    async function check() {
      if (document.visibilityState === "visible" && pwExpired()) {
        await supabase.auth.signOut();
        setSt({ status: "out", me: null, notice: "مرّ 30 يوم على آخر تسجيل دخول — اكتب كلمة المرور من جديد" });
      }
    }
    document.addEventListener("visibilitychange", check);
    return () => document.removeEventListener("visibilitychange", check);
  }, [st.status]);

  const signOut = useCallback(async () => {
    try { localStorage.removeItem(PW_KEY); } catch {}
    await supabase.auth.signOut();
    setSt({ status: "out", me: null, notice: "" });
  }, []);

  if (st.status === "loading") return <div dir="rtl" style={{ minHeight: "100vh", background: "#f5f5f7", display: "flex", alignItems: "center", justifyContent: "center" }}><Spinner /></div>;
  if (st.status === "error") {
    return (
      <div dir="rtl" style={{ minHeight: "100vh", background: "#f5f5f7", display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 12, fontFamily: "'Segoe UI', Tahoma, Arial, sans-serif" }}>
        <div style={{ fontSize: 14, color: "#555" }}>تعذّر الاتصال بالخادم</div>
        <button style={S.btnPrimary} onClick={() => window.location.reload()}>إعادة المحاولة</button>
      </div>
    );
  }
  if (st.status === "out") return <LoginScreen notice={st.notice} onLoggedIn={enter} />;
  return <CRMApp key={st.me.id} me={st.me} onSignOut={signOut} />;
}
