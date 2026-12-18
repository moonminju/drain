import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, connectAuthEmulator,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  getDatabase, ref, onValue, set, remove, runTransaction, connectDatabaseEmulator,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-database.js";
import { firebaseConfig, SHARED_EMAIL } from "./config.js";

/*
  데이터 구조 (Realtime Database)
  icu/meta = { start: 시작시각(자정부터 분), ctdSteps: CTD 추가 칸("q"=15분, "h"=1시간),
               uoRows: U/O 줄 수, session: Clear 할 때마다 바뀌는 ID }
  icu/v/{session}/ctd/{행번호}/m   Mediastinal (mL)
  icu/v/{session}/ctd/{행번호}/p   Pericardial (mL)
  icu/v/{session}/uo/{시간번호}    U/O (mL)
  칸마다 경로가 따로라서 서로 다른 칸을 동시에 입력해도 덮어쓰지 않습니다.
*/
const ROOT = "icu";

const $ = (id) => document.getElementById(id);
const el = {
  banner: $("banner"), login: $("login"), loginForm: $("loginForm"), pw: $("pw"), loginMsg: $("loginMsg"),
  main: $("main"), start: $("start"), newBtn: $("newBtn"), hint: $("hint"), tables: $("tables"),
  ctdBody: document.querySelector("#ctd tbody"), uoBody: document.querySelector("#uo tbody"),
  ctd15Btn: $("ctd15Btn"), ctd60Btn: $("ctd60Btn"), uoBtn: $("uoBtn"), logoutBtn: $("logoutBtn"), totals: $("totals"), sumM: $("sumM"), sumP: $("sumP"),
};

if (String(firebaseConfig.apiKey).startsWith("여기에")) {
  document.body.innerHTML = '<p style="padding:20px;font-size:20px">config.js 에 Firebase 설정값을 먼저 넣어 주세요.</p>';
  throw new Error("config.js not set");
}

const app = initializeApp(firebaseConfig);
const auth = getAuth(app); // 기본값: 로그인 상태가 이 기기에 유지됨
const db = getDatabase(app);
const emu = window.__FIREBASE_EMULATOR__; // 테스트 전용 (실제 사용 시에는 없음)
if (emu) {
  connectAuthEmulator(auth, emu.auth, { disableWarnings: true });
  connectDatabaseEmulator(db, emu.dbHost, emu.dbPort);
}

/* ---------- 상태 ---------- */
let meta = null;            // icu/meta
let vals = {};              // icu/v/{현재 session}
let structKey = "";         // 표 구조(session/start/hours)가 바뀌었는지 판단
let unsubData = null, unsubConn = null;
let connected = false, connTimer = null;
let readError = "";
const failed = new Set();   // 저장 실패한 칸
let pending = 0;            // 서버 확인을 기다리는 저장 수

/* ---------- 유틸 ---------- */
const pad = (n) => String(n).padStart(2, "0");
const fmt = (min) => { const m = ((min % 1440) + 1440) % 1440; return pad(Math.floor(m / 60)) + ":" + pad(m % 60); };
// 24시간제 입력 "1414", "14:14", "914" → 분. 잘못된 값이면 null
const toMin = (txt) => {
  const d = String(txt).replace(/[^0-9]/g, "");
  if (d.length < 3 || d.length > 4) return null;
  const h = Number(d.slice(0, d.length - 2)), m = Number(d.slice(-2));
  return h < 24 && m < 60 ? h * 60 + m : null;
};
// CTD 시간: 첫 칸 = 시작 시각, 그다음부터 15분 단위(14:14 → 14:30, 14:45 …) 8칸, 그 뒤는 추가한 칸
function ctdTimes() {
  // 둘째 칸 = 시작 다음 15분 단위 시각. 단 5분도 안 남았으면 그다음 칸
  // (14:00 → 14:15, 14:05 → 14:15, 14:10 → 14:15, 14:11 → 14:30, 14:14 → 14:30)
  const s = meta.start;
  let q = (Math.floor(s / 15) + 1) * 15;
  if (q - s < 5) q += 15;
  const t = [s];
  for (let k = 1; k < 8; k++) t.push(q + 15 * (k - 1));
  for (const c of String(meta.ctdSteps || "")) t.push(t[t.length - 1] + (c === "h" ? 60 : 15));
  return t;
}
// U/O 시간: 시작 다음 정각부터 1시간 간격 (14:14 → 15:00, 16:00 …)
function uoTimes() {
  const first = (Math.floor(meta.start / 60) + 1) * 60;
  const n = typeof meta.uoRows === "number" ? meta.uoRows : 4;
  return Array.from({ length: n }, (_, j) => first + 60 * j);
}
const getPath = (obj, key) => key.split("/").reduce((o, k) => (o == null ? undefined : o[k]), obj);
const hasValues = () => {
  const c = vals.ctd || {}, u = vals.uo || {};
  return Object.values(c).some((r) => r && (r.m != null || r.p != null)) || Object.values(u).some((v) => v != null);
};

/* ---------- 경고 배너 ---------- */
function updateBanner() {
  const msgs = [];
  if (readError) msgs.push(readError);
  else if (!connected && el.main.hidden === false && connTimer === null)
    msgs.push(pending > 0
      ? "⚠ 연결 끊김 — 방금 입력한 값이 아직 저장되지 않았습니다 (연결되면 자동 저장)"
      : "⚠ 연결 끊김 — 다른 사람의 입력이 보이지 않을 수 있습니다");
  if (failed.has("meta")) msgs.push("⚠ 저장 실패 — 다시 시도해 주세요");
  if ([...failed].some((x) => x !== "meta")) msgs.push("⚠ 저장 실패 — 빨간 칸을 다시 입력해 주세요");
  el.banner.textContent = msgs.join(" / ");
  el.banner.hidden = msgs.length === 0;
}

/* ---------- 로그인 ---------- */
el.loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  el.loginMsg.textContent = "로그인 중...";
  try {
    await signInWithEmailAndPassword(auth, SHARED_EMAIL, el.pw.value);
    el.pw.value = "";
    el.loginMsg.textContent = "";
  } catch (err) {
    const c = err.code || "";
    el.loginMsg.textContent =
      c.includes("invalid-credential") || c.includes("wrong-password") || c.includes("user-not-found") ? "비밀번호가 틀렸습니다." :
      c.includes("too-many-requests") ? "시도가 너무 많습니다. 잠시 후 다시 해 주세요." :
      c.includes("network") ? "인터넷 연결을 확인해 주세요." : "로그인 실패: " + c;
  }
});
el.logoutBtn.addEventListener("click", () => { if (confirm("이 기기에서 로그아웃할까요?")) signOut(auth); });

onAuthStateChanged(auth, (user) => {
  if (unsubData) { unsubData(); unsubData = null; }
  if (unsubConn) { unsubConn(); unsubConn = null; }
  if (!user) {
    el.main.hidden = true; el.login.hidden = false; readError = ""; updateBanner();
    return;
  }
  el.login.hidden = true; el.main.hidden = false;
  // 처음 연결될 때까지 3초는 경고를 띄우지 않음
  clearTimeout(connTimer);
  connTimer = setTimeout(() => { connTimer = null; updateBanner(); }, 3000);
  unsubConn = onValue(ref(db, ".info/connected"), (s) => {
    connected = s.val() === true;
    if (connected && connTimer !== null) { clearTimeout(connTimer); connTimer = null; }
    updateBanner();
  });
  unsubData = onValue(ref(db, ROOT), (snap) => {
    readError = "";
    const d = snap.val() || {};
    meta = d.meta && d.meta.session ? d.meta : null;
    vals = (meta && d.v && d.v[meta.session]) || {};
    render();
    updateBanner();
  }, (err) => {
    readError = "⚠ 데이터를 읽을 권한이 없습니다 (보안 규칙의 UID를 확인하세요)";
    console.error(err);
    updateBanner();
  });
});

window.addEventListener("beforeunload", (e) => { if (pending > 0) { e.preventDefault(); e.returnValue = ""; } });

/* ---------- 화면 그리기 ---------- */
function render() {
  const key = meta ? `${meta.session}|${meta.start}|${meta.ctdSteps}|${meta.uoRows}` : "";
  if (document.activeElement !== el.start) el.start.value = meta ? fmt(meta.start) : el.start.value;
  el.hint.hidden = !!meta;
  if (document.activeElement !== el.start) el.start.classList.remove("bad");
  el.tables.hidden = el.totals.hidden = !meta;
  if (!meta) { structKey = ""; el.ctdBody.innerHTML = el.uoBody.innerHTML = ""; return; }

  if (key !== structKey) {
    for (const id of [...failed]) if (id !== "meta" && !id.startsWith(meta.session + "/")) failed.delete(id);
    buildRows(); structKey = key;
  }
  // 값 채우기 (내가 입력 중인 칸은 건드리지 않음)
  document.querySelectorAll("td input").forEach((inp) => {
    if (inp === document.activeElement) return;
    showValue(inp);
  });
  // 총량
  let sm = 0, sp = 0;
  const rows = ctdTimes().length;
  for (let i = 0; i < rows; i++) {
    const r = (vals.ctd || {})[i];
    if (!r) continue;
    if (typeof r.m === "number") sm += r.m;
    if (typeof r.p === "number") sp += r.p;
  }
  el.sumM.textContent = sm.toLocaleString("ko-KR");
  el.sumP.textContent = sp.toLocaleString("ko-KR");
}

function timeCell(min) {
  const th = document.createElement("th");
  th.textContent = fmt(min);
  if (min >= 1440) { const s = document.createElement("span"); s.className = "next"; s.textContent = "익일"; th.append(s); }
  return th;
}
function makeInput(key, label) {
  const td = document.createElement("td");
  const inp = document.createElement("input");
  inp.type = "text";
  inp.inputMode = "numeric";
  inp.pattern = "[0-9]*";
  inp.maxLength = 5;
  inp.autocomplete = "off";
  inp.dataset.k = key;
  inp.dataset.s = meta.session;
  inp.setAttribute("aria-label", label);
  td.append(inp);
  return td;
}
function buildRows() {
  const focusedKey = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.k : null;
  const focusedVal = focusedKey ? document.activeElement.value : null;
  const focusedSession = focusedKey ? document.activeElement.dataset.s : null;
  const focusedOrig = focusedKey ? document.activeElement.dataset.orig : null;
  const f1 = document.createDocumentFragment();
  ctdTimes().forEach((t, i) => {
    const tr = document.createElement("tr");
    tr.append(timeCell(t), makeInput(`ctd/${i}/m`, `${fmt(t)} Mediastinal`), makeInput(`ctd/${i}/p`, `${fmt(t)} Pericardial`));
    f1.append(tr);
  });
  const f2 = document.createDocumentFragment();
  uoTimes().forEach((t, idx) => {
    const j = idx + 1;
    const tr = document.createElement("tr");
    tr.append(timeCell(t), makeInput(`uo/${j}`, `${fmt(t)} U/O`));
    f2.append(tr);
  });
  el.ctdBody.replaceChildren(f1);
  el.uoBody.replaceChildren(f2);
  // 시간 추가/시작 시간 변경 때 입력 중이던 칸은 그대로 이어서 입력
  if (focusedKey && focusedSession === meta.session) {
    const inp = document.querySelector(`td input[data-k="${focusedKey}"]`);
    if (inp) { inp.focus(); inp.value = focusedVal; inp.dataset.orig = focusedOrig; }
  }
}

function showValue(inp) {
  const v = getPath(vals, inp.dataset.k);
  inp.value = v == null ? "" : String(v);
  inp.classList.toggle("err", failed.has(inp.dataset.s + "/" + inp.dataset.k));
}

/* ---------- 칸 입력/저장 ---------- */
const tables = el.tables;
tables.addEventListener("focusin", (e) => {
  const inp = e.target;
  if (inp.tagName !== "INPUT") return;
  inp.dataset.orig = inp.value;
});
tables.addEventListener("input", (e) => {
  const inp = e.target;
  const clean = inp.value.replace(/[^0-9]/g, "");
  if (clean !== inp.value) inp.value = clean;
});
tables.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.tagName === "INPUT") { e.preventDefault(); e.target.blur(); }
});
tables.addEventListener("focusout", (e) => {
  const inp = e.target;
  if (inp.tagName !== "INPUT") return;
  save(inp);
  if (inp.isConnected) showValue(inp); // 최신 값으로 표시 (예: 007 → 7)
});

function save(inp) {
  const raw = inp.value.trim();
  const id = inp.dataset.s + "/" + inp.dataset.k;
  if (raw === inp.dataset.orig && !failed.has(id)) return; // 안 바꿨으면 저장 안 함
  inp.dataset.orig = raw;
  const r = ref(db, `${ROOT}/v/${id}`);
  const p = raw === "" ? remove(r) : set(r, Number(raw));
  pending++;
  inp.classList.add("pending");
  updateBanner();
  p.then(() => {
    failed.delete(id);
  }).catch((err) => {
    console.error(err);
    failed.add(id);
  }).finally(() => {
    pending--;
    document.querySelectorAll(`td input[data-k="${inp.dataset.k}"]`).forEach((x) => {
      if (x.dataset.s !== inp.dataset.s) return;
      x.classList.remove("pending");
      x.classList.toggle("err", failed.has(id));
    });
    updateBanner();
  });
}

/* ---------- 시작 시간 ---------- */
// 시작 시간은 칸을 벗어나거나 엔터를 누를 때 반영.
// 단, 시간을 고친 뒤 바로 [Clear]를 누른 경우에는 [Clear] 확인창만 띄움.
let skipStartCommit = false, committing = false;
el.start.addEventListener("focus", () => { skipStartCommit = false; });
el.start.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); commitStart(); }
});
el.start.addEventListener("blur", () => { if (!skipStartCommit) commitStart(); });
el.newBtn.addEventListener("pointerdown", () => { skipStartCommit = true; });

// 숫자만 입력하면 자동으로 14:14 모양으로
el.start.addEventListener("input", () => {
  const d = el.start.value.replace(/[^0-9]/g, "").slice(0, 4);
  el.start.value = d.length > 2 ? d.slice(0, 2) + ":" + d.slice(2) : d;
  el.start.classList.remove("bad");
});

function commitStart() {
  if (committing || !meta) return;
  const v = el.start.value;
  if (!v) { el.start.value = fmt(meta.start); return; }
  const mins = toMin(v);
  if (mins === null) { el.start.classList.add("bad"); return; }
  el.start.value = fmt(mins);
  if (mins === meta.start) return;
  committing = true;
  try {
    if (hasValues() && !confirm(`시작 시간을 ${fmt(meta.start)} → ${fmt(mins)} 로 바꿀까요?\n입력된 값은 그대로 두고 시간 표시만 바뀝니다.`)) {
      el.start.value = fmt(meta.start);
      return;
    }
    metaOp(set(ref(db, `${ROOT}/meta/start`), mins));
  } finally { committing = false; }
}

el.newBtn.addEventListener("click", () => {
  skipStartCommit = false;
  const mins = toMin(el.start.value);
  if (mins === null) {
    el.start.classList.add("bad");
    alert("시작 시간을 24시간제 4자리로 입력해 주세요. (예: 1414 → 14:14)");
    el.start.focus();
    return;
  }
  el.start.value = fmt(mins);
  if (!confirm(`시작 시간 ${fmt(mins)} 로 새로 시작합니다.\n지금까지 입력한 값이 모두 삭제됩니다. 계속할까요?`)) {
    if (meta) el.start.value = fmt(meta.start);
    return;
  }
  const session = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  failed.clear();
  // icu 전체를 한 번에 교체 → 이전 값 모두 삭제
  metaOp(set(ref(db, ROOT), { meta: { start: mins, ctdSteps: "", uoRows: 4, session } }));
});

// 추가 버튼: 여러 명이 동시에 눌러도 빠짐없이 늘어나도록 트랜잭션 사용
function addRow(change) {
  metaOp(runTransaction(ref(db, `${ROOT}/meta`), (m) => (m && m.session ? { ...m, ...change(m) } : m)));
}
el.ctd15Btn.addEventListener("click", () => addRow((m) => ({ ctdSteps: String(m.ctdSteps || "") + "q" })));
el.ctd60Btn.addEventListener("click", () => addRow((m) => ({ ctdSteps: String(m.ctdSteps || "") + "h" })));
el.uoBtn.addEventListener("click", () => addRow((m) => ({ uoRows: (typeof m.uoRows === "number" ? m.uoRows : 4) + 1 })));

// 시작 시간 / Clear / 추가 버튼 저장 결과
function metaOp(p) {
  p.then(() => { failed.delete("meta"); })
   .catch((err) => { console.error(err); failed.add("meta"); })
   .finally(updateBanner);
}
