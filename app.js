/* Think BS — 株式会社BSサービス アイデアメモアプリ
 * データは端末内(IndexedDB)に保存し、Googleドライブの「Think BS」フォルダと同期する。
 *   Think BS/thinkbs-data.json … すべてのアイデア(文字情報)
 *   Think BS/img_<id>.jpg       … 画像(1枚1ファイル)
 */
(function () {
"use strict";

const CFG = window.THINKBS_CONFIG || {};
const SCOPE = "https://www.googleapis.com/auth/drive.file";
const FOLDER_NAME = "Think BS";
const DATA_NAME = "thinkbs-data.json";
const DRIVE = "https://www.googleapis.com/drive/v3/";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const TOMBSTONE_DAYS = 180;

/* ---------- 端末内の保存(IndexedDB) ---------- */
const store = {
  db: null, mem: { ideas: {}, images: {}, meta: {} },
  open() {
    return new Promise(res => {
      try {
        const r = indexedDB.open("thinkbs", 1);
        r.onupgradeneeded = () => {
          const d = r.result;
          d.createObjectStore("ideas", { keyPath: "id" });
          d.createObjectStore("images", { keyPath: "id" });
          d.createObjectStore("meta");
        };
        r.onsuccess = () => { this.db = r.result; res(); };
        r.onerror = () => res();
      } catch (e) { res(); }
    });
  },
  tx(name, mode, fn) {
    return new Promise(res => {
      try {
        const t = this.db.transaction(name, mode); const s = t.objectStore(name); const r = fn(s);
        t.oncomplete = () => res(r && r.result); t.onerror = () => res(undefined);
      } catch (e) { res(undefined); }
    });
  },
  async allIdeas() { if (!this.db) return Object.values(this.mem.ideas); return (await this.tx("ideas", "readonly", s => s.getAll())) || []; },
  async putIdea(i) { if (!this.db) { this.mem.ideas[i.id] = i; return; } await this.tx("ideas", "readwrite", s => s.put(i)); },
  async delIdea(id) { if (!this.db) { delete this.mem.ideas[id]; return; } await this.tx("ideas", "readwrite", s => s.delete(id)); },
  async replaceIdeas(list) {
    if (!this.db) { this.mem.ideas = {}; list.forEach(i => this.mem.ideas[i.id] = i); return; }
    await this.tx("ideas", "readwrite", s => { s.clear(); list.forEach(i => s.put(i)); });
  },
  async getImg(id) { if (!this.db) return this.mem.images[id]; return this.tx("images", "readonly", s => s.get(id)); },
  async putImg(o) { if (!this.db) { this.mem.images[o.id] = o; return; } await this.tx("images", "readwrite", s => s.put(o)); },
  async delImg(id) { if (!this.db) { delete this.mem.images[id]; return; } await this.tx("images", "readwrite", s => s.delete(id)); },
  async get(k) { if (!this.db) return this.mem.meta[k]; return this.tx("meta", "readonly", s => s.get(k)); },
  async set(k, v) { if (!this.db) { this.mem.meta[k] = v; return; } await this.tx("meta", "readwrite", s => s.put(v, k)); }
};

/* ---------- 状態 ---------- */
const DEFAULT_FOLDERS = ["新製品開発", "修理・現場記録", "楽天企画", "その他"];
const S = { sort: "date", ideas: [], folders: [], folderOrderAt: 0, folderLog: {}, deleted: {}, trash: [], view: "card", folder: "all", tag: null, q: "" };
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const fmt = t => { const d = new Date(t); return d.getFullYear() + "/" + String(d.getMonth() + 1).padStart(2, "0") + "/" + String(d.getDate()).padStart(2, "0"); };
const two = n => String(n).padStart(2, "0");
const toDt = t => { const d = new Date(t); return d.getFullYear() + "-" + two(d.getMonth() + 1) + "-" + two(d.getDate()) + "T" + two(d.getHours()) + ":" + two(d.getMinutes()); };
const nowDt = () => toDt(Date.now());
const okDt = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v);
const WD = "日月火水木金土";
const dtDate = v => { const [d, t] = v.split("T"); const [y, m, dd] = d.split("-").map(Number); const [h, mi] = t.split(":").map(Number); return new Date(y, m - 1, dd, h, mi); };
const fmtDt = v => { const d = dtDate(v); return `${d.getFullYear()}/${two(d.getMonth() + 1)}/${two(d.getDate())}(${WD[d.getDay()]}) ${two(d.getHours())}:${two(d.getMinutes())}`; };
const fmtDtShort = v => { const d = dtDate(v); return `${d.getFullYear()}/${two(d.getMonth() + 1)}/${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`; };
const hm = t => { const d = new Date(t); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
const byId = id => S.ideas.find(i => i.id === id);
const live = () => S.ideas.filter(i => !i.trashedAt);
const TRASH = "__trash";
const TRASH_DAYS = 30;
const imgCache = new Map(); // 画像id → dataURL(表示用)

async function saveMeta() {
  await store.set("folders", S.folders);
  await store.set("folderLog", S.folderLog);
  await store.set("folderOrderAt", S.folderOrderAt);
  await store.set("deleted", S.deleted);
  await store.set("trash", S.trash);
}

/* ---------- 起動 ---------- */
async function init() {
  await store.open();
  S.ideas = (await store.allIdeas()).map(normalize);
  S.folders = (await store.get("folders")) || DEFAULT_FOLDERS.slice();
  S.folderLog = (await store.get("folderLog")) || {};
  S.folderOrderAt = (await store.get("folderOrderAt")) || 0;
  S.deleted = (await store.get("deleted")) || {};
  S.trash = (await store.get("trash")) || [];
  S.view = (await store.get("view")) || "card";
  S.sort = (await store.get("sort")) || "date";
  token = (await store.get("token")) || null;
  S.draft = (await store.get("draft")) || null;
  applyFont((await store.get("font")) || "m");
  if (await purgeOld()) scheduleSync();
  render();
  setupAuth();
  await handleLaunch();
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}
function normalize(i) {
  return {
    id: i.id, title: i.title || "", memo: i.memo || "", folder: i.folder || "その他",
    tags: Array.isArray(i.tags) ? i.tags : [],
    images: (i.images || []).map(m => typeof m === "string" ? { id: m, driveId: null } : { id: m.id, driveId: m.driveId || null }),
    related: Array.isArray(i.related) ? i.related : [],
    createdAt: i.createdAt || Date.now(), updatedAt: i.updatedAt || Date.now(),
    syncAt: i.syncAt || i.updatedAt || Date.now(),
    dt: okDt(i.dt) ? i.dt : toDt(i.createdAt || Date.now()),
    pinned: !!i.pinned, trashedAt: Number(i.trashedAt) > 0 ? Number(i.trashedAt) : null
  };
}

/* ---------- 一覧の描画 ---------- */
function allTags() {
  const m = new Map(); live().forEach(i => i.tags.forEach(t => m.set(t, (m.get(t) || 0) + 1)));
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ja"));
}
/* フォルダは最大5段。値は "親/子/孫" のように "/" でつないだ文字列で持つ */
const SEP = "/";
const MAX_DEPTH = 5;
const parentOf = p => p.includes(SEP) ? p.slice(0, p.lastIndexOf(SEP)) : null;
const leafOf = p => p.includes(SEP) ? p.slice(p.lastIndexOf(SEP) + 1) : p;
const depthOf = p => p.split(SEP).length - 1;
const topOf = p => p.split(SEP)[0];
const indentLabel = p => depthOf(p) ? "　".repeat(depthOf(p) - 1) + "└ " + leafOf(p) : p;
const pretty = p => p.split(SEP).join(" › ");
const inFolder = (i, f) => i.folder === f || i.folder.startsWith(f + SEP);
const cleanName = v => v.replace(/[\/／]/g, " ").replace(/\s+/g, " ").trim();
function folderList() {
  const raw = [...new Set([...S.folders, ...live().map(i => i.folder)])];
  for (let k = 0; k < raw.length; k++) { const p = parentOf(raw[k]); if (p && !raw.includes(p)) raw.push(p); }
  const out = [];
  const walk = par => raw.filter(f => parentOf(f) === par).forEach(f => { out.push(f); walk(f); });
  walk(null);
  return out;
}
function filtered() {
  const q = S.q.trim().toLowerCase();
  if (S.folder === TRASH) return S.ideas.filter(i => i.trashedAt).sort((a, b) => b.trashedAt - a.trashedAt);
  return live().filter(i => (S.folder === "all" || inFolder(i, S.folder)) && (!S.tag || i.tags.includes(S.tag)) &&
    (!q || [i.title, i.memo, i.folder, i.dt.replace(/-/g, "/"), ...i.tags].join(" ").toLowerCase().includes(q)))
    .sort(S.sort === "date" ? (a, b) => b.dt.localeCompare(a.dt) || b.updatedAt - a.updatedAt : (a, b) => b.updatedAt - a.updatedAt);
}
function render() {
  $("vCard").setAttribute("aria-pressed", S.view === "card"); $("vList").setAttribute("aria-pressed", S.view === "list");
  const cnt = f => live().filter(i => f === "all" || inFolder(i, f)).length;
  const fl = ["all", ...folderList()];
  if (S.folder !== "all" && S.folder !== TRASH && !fl.includes(S.folder)) S.folder = "all";
  const nTrash = S.ideas.filter(i => i.trashedAt).length;
  $("folders").innerHTML = fl.map(f => `<button type="button" class="${f !== "all" && parentOf(f) ? "sub" : ""}" style="--d:${f === "all" ? 0 : depthOf(f)}" data-folder="${esc(f)}" aria-current="${S.folder === f}"><span>${f === "all" ? "すべて" : esc(leafOf(f))}</span><span class="n">${cnt(f)}</span></button>`).join("")
    + `<button type="button" class="trashnav" data-folder="${TRASH}" aria-current="${S.folder === TRASH}"><span>🗑 ゴミ箱</span><span class="n">${nTrash}</span></button>`;
  const top = S.folder === "all" || S.folder === TRASH ? null : topOf(S.folder);
  // スマホ:選んだフォルダの中(なければ同じ階層)を2行目に出す
  const kids = par => fl.filter(f => f !== "all" && parentOf(f) === par);
  let base = S.folder === "all" || S.folder === TRASH ? null : S.folder;
  if (base && !kids(base).length) base = parentOf(base);
  const subs = base ? kids(base) : [];
  $("mSub").hidden = !subs.length;
  $("mSub").innerHTML = subs.length
    ? (parentOf(base) ? `<button type="button" class="chip" data-folder="${esc(parentOf(base))}">↑ 上へ</button>` : "")
      + `<button type="button" class="chip" data-folder="${esc(base)}" aria-pressed="${S.folder === base}">${esc(leafOf(base))}のすべて</button>`
      + subs.map(f => `<button type="button" class="chip" data-folder="${esc(f)}" aria-pressed="${S.folder === f || S.folder.startsWith(f + SEP)}">└ ${esc(leafOf(f))} ${cnt(f)}</button>`).join("")
    : "";
  $("mFolders").innerHTML = fl.filter(f => f === "all" || !parentOf(f)).map(f => `<button type="button" class="chip" data-folder="${esc(f)}" aria-pressed="${S.folder === f || (f !== "all" && f === top)}">${f === "all" ? "すべて" : esc(f)} ${cnt(f)}</button>`).join("")
    + `<button type="button" class="chip" data-folder="${TRASH}" aria-pressed="${S.folder === TRASH}">🗑 ゴミ箱 ${nTrash}</button>`
    + `<button type="button" class="chip" data-manage-folders>✎ フォルダ編集</button>`;
  const tags = allTags();
  if (S.tag && !tags.some(([t]) => t === S.tag)) S.tag = null;
  const tagBtns = tags.map(([t]) => `<button type="button" class="chip tag" data-tag="${esc(t)}" aria-pressed="${S.tag === t}">${esc(t)}</button>`).join("");
  $("tags").innerHTML = tagBtns || `<span class="hint">タグはまだありません</span>`;
  $("mTags").innerHTML = tagBtns;
  $("tagList").innerHTML = tags.map(([t]) => `<option value="${esc(t)}">`).join("");
  $("heading").textContent = S.folder === "all" ? "すべてのアイデア" : S.folder === TRASH ? "ゴミ箱" : pretty(S.folder);
  drawDraftBar();
  const list = filtered();
  $("count").textContent = list.length + "件";
  const af = [];
  if (S.tag) af.push(`<button type="button" class="chip" data-clear="tag">#${esc(S.tag)} ✕</button>`);
  if (S.q) af.push(`<button type="button" class="chip" data-clear="q">「${esc(S.q)}」 ✕</button>`);
  $("activeFilters").innerHTML = af.join("");

  $("sortSel").hidden = document.querySelector(".sortlab").hidden = S.folder === TRASH;
  if (S.folder === TRASH) { drawTrash(list); return; }
  if (!list.length) {
    $("items").innerHTML = `<div class="empty">${live().length
      ? "条件に合うアイデアがありません。検索語やタグを変えてみてください。"
      : "まだアイデアがありません。<br>右下の「新規」から、写真またはメモで登録してください。"}</div>`;
    return;
  }
  $("sortSel").value = S.sort;
  const stamp = i => S.sort === "date" ? fmtDtShort(i.dt) : "更新 " + fmt(i.updatedAt);
  // 日付順のときは月ごとに見出しを入れる
  const groups = [];
  const pins = list.filter(i => i.pinned);
  if (pins.length) groups.push({ key: "📌 ピン留め", pin: true, items: pins });
  for (const i of list.filter(i => !i.pinned)) {
    const key = S.sort === "date" ? (() => { const d = dtDate(i.dt); return `${d.getFullYear()}年 ${d.getMonth() + 1}月`; })() : "";
    if (!groups.length || groups[groups.length - 1].key !== key) groups.push({ key, items: [] });
    groups[groups.length - 1].items.push(i);
  }
  const head = g => g.key ? `<h2 class="month${g.pin ? " pinhead" : ""}">${g.key}</h2>` : (groups[0] && groups[0].pin ? `<h2 class="month">その他のアイデア</h2>` : "");
  if (S.view === "card") {
    $("items").innerHTML = groups.map(g => head(g) + `<div class="grid">` + g.items.map(i => `
      <button type="button" class="card" data-open="${i.id}">
        <div class="cardbody">
          <div class="cardtop">${i.pinned ? `<span class="flag pin">📌</span>` : ""}${i.images.length ? `<span class="flag">画像${i.images.length}枚</span>` : ""}</div>
          <h3>${esc(i.title)}</h3>
          ${i.memo ? `<p class="excerpt">${esc(i.memo)}</p>` : ""}
          <div class="meta">${i.tags.slice(0, 4).map(t => `<span class="chip tag">${esc(t)}</span>`).join("")}</div>
          <div class="meta"><span class="folderpill">${esc(pretty(i.folder))}</span><span class="date">${stamp(i)}</span></div>
        </div></button>`).join("") + `</div>`).join("");
  } else {
    $("items").innerHTML = groups.map(g => head(g) + `<div class="list">` + g.items.map(i => `
      <button type="button" class="row" data-open="${i.id}">
        <div class="info"><h3>${i.pinned ? "📌 " : ""}${esc(i.title)}</h3><p>${esc(i.memo.replace(/\n/g, " "))}</p></div>
        <div class="rowmeta"><span class="folderpill">${esc(pretty(i.folder))}</span><span><span class="date">${stamp(i)}</span>${i.images.length ? ` ・画像${i.images.length}` : ""}</span></div>
      </button>`).join("") + `</div>`).join("");
  }
}

function drawTrash(list) {
  const left = i => Math.max(0, Math.ceil((i.trashedAt + TRASH_DAYS * 864e5 - Date.now()) / 864e5));
  $("items").innerHTML = `<p class="hint trashnote">削除したアイデアは${TRASH_DAYS}日間ここに残り、その後自動で完全に削除されます。</p>`
    + (list.length ? `<div class="list">` + list.map(i => `
      <div class="row trashrow">
        <div class="info"><h3>${esc(i.title)}</h3><p>${esc(pretty(i.folder))} ・ あと${left(i)}日で完全削除</p></div>
        <div class="trashbtns"><button type="button" class="btn" data-restore="${i.id}">元に戻す</button><button type="button" class="btn danger" data-purge="${i.id}">完全に削除</button></div>
      </div>`).join("") + `</div><div class="trashall"><button type="button" class="btn danger" id="emptyTrash">ゴミ箱を空にする</button></div>`
      : `<div class="empty">ゴミ箱は空です。</div>`);
  $("items").querySelectorAll("[data-restore]").forEach(b => b.onclick = () => restoreIdea(b.dataset.restore));
  $("items").querySelectorAll("[data-purge]").forEach(b => b.onclick = () => askConfirm("完全に削除しますか?", "このアイデアと画像を完全に削除します。元に戻せません。", "完全に削除", () => purgeIdeas([b.dataset.purge])));
  const ea = $("emptyTrash"); if (ea) ea.onclick = () => askConfirm("ゴミ箱を空にしますか?", `ゴミ箱の${list.length}件を完全に削除します。元に戻せません。`, "空にする", () => purgeIdeas(list.map(i => i.id)));
}
async function restoreIdea(id) {
  const i = byId(id); if (!i) return;
  i.trashedAt = null; i.syncAt = Date.now(); await store.putIdea(i);
  render(); toast(`「${i.title}」を元に戻しました`); scheduleSync();
}
async function trashIdea(id) {
  const i = byId(id); if (!i) return;
  i.trashedAt = Date.now(); i.pinned = false; i.syncAt = i.trashedAt; await store.putIdea(i);
  render(); scheduleSync();
}
async function purgeIdeas(ids) {
  const now = Date.now();
  for (const id of ids) {
    const idea = byId(id); if (!idea) continue;
    for (const m of idea.images) await dropImage(m);
    S.ideas = S.ideas.filter(i => i.id !== id);
    for (const i of S.ideas) if (i.related.includes(id)) { i.related = i.related.filter(x => x !== id); i.syncAt = now; await store.putIdea(i); }
    S.deleted[id] = now; await store.delIdea(id);
  }
  await saveMeta(); render(); toast("完全に削除しました"); scheduleSync();
}
async function purgeOld() {
  const limit = Date.now() - TRASH_DAYS * 864e5;
  const old = S.ideas.filter(i => i.trashedAt && i.trashedAt < limit).map(i => i.id);
  if (!old.length) return false;
  const now = Date.now();
  for (const id of old) {
    const idea = byId(id); for (const m of idea.images) await dropImage(m);
    S.ideas = S.ideas.filter(i => i.id !== id); S.deleted[id] = now; await store.delIdea(id);
  }
  await saveMeta(); return true;
}
let confirmAction = null;
function askConfirm(title, text, okLabel, fn) {
  $("cfTitle").textContent = title; $("cfText").textContent = text; $("cfOk").textContent = okLabel;
  confirmAction = fn; $("ovConfirm").hidden = false;
}

/* ---------- 一覧の操作 ---------- */
document.addEventListener("click", e => {
  const f = e.target.closest("[data-folder]"); if (f) { S.folder = f.dataset.folder; render(); return; }
  const t = e.target.closest("[data-tag]"); if (t) { S.tag = S.tag === t.dataset.tag ? null : t.dataset.tag; render(); return; }
  const c = e.target.closest("[data-clear]"); if (c) { if (c.dataset.clear === "tag") S.tag = null; else { S.q = ""; $("q").value = ""; } render(); return; }
  const mf = e.target.closest("[data-manage-folders]"); if (mf) { openFolderManager(); return; }
  const o = e.target.closest("[data-open]"); if (o) { openDetail(o.dataset.open); return; }
  const x = e.target.closest("[data-close]"); if (x) { closeOverlay(x.closest(".overlay")); }
});
function closeOverlay(ov) {
  if (!ov) return; ov.hidden = true;
  if (ov.id === "ovEdit") stopMic();
  if (ov.id === "ovEdit" || ov.id === "ovQuick") clearDraft(); // 自分で閉じたときは書きかけを残さない
}
$("q").addEventListener("input", e => { S.q = e.target.value; render(); });
$("vCard").onclick = () => { S.view = "card"; store.set("view", "card"); render(); };
$("sortSel").onchange = e => { S.sort = e.target.value; store.set("sort", S.sort); render(); };
$("vList").onclick = () => { S.view = "list"; store.set("view", "list"); render(); };
// 記入画面は外側を触っても閉じない(うっかり閉じて書いた内容を失わないように)
document.querySelectorAll(".overlay").forEach(ov => ov.addEventListener("mousedown", e => { if (e.target === ov && ov.id !== "ovEdit" && ov.id !== "ovQuick") closeOverlay(ov); }));
document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  if (!$("sk").hidden) { $("skCancel").click(); return; }
  if (!$("lb").hidden) { $("lb").hidden = true; return; }
  const open = [...document.querySelectorAll(".overlay")].reverse().find(o => !o.hidden); closeOverlay(open);
});

/* ---------- 新規 ---------- */
$("fab").onclick = () => { $("ovChoice").hidden = false; };
const MEMO_FOLDER = "メモ";
function ensureFolder(name) {
  if (!S.folders.includes(name) && !folderList().includes(name)) { S.folders.push(name); S.folderLog[name] = { del: false, ts: Date.now() }; S.folderOrderAt = Date.now(); }
}
$("chQuick").onclick = () => openQuick();
function openQuick() {
  $("ovChoice").hidden = true; $("draftBar").hidden = true;
  $("qTitle").value = ""; $("qBody").value = ""; $("qDt").textContent = fmtDt(nowDt());
  $("ovQuick").hidden = false; setTimeout(() => $("qBody").focus(), 60);
}
async function saveQuick() {
  const title = $("qTitle").value.trim(), memo = $("qBody").value;
  if (!title && !memo.trim()) { toast("表題か本文を入力してください"); return null; }
  ensureFolder(MEMO_FOLDER);
  const now = Date.now();
  const idea = { id: uid(), title: title || memo.trim().split("\n")[0].slice(0, 30), memo, folder: MEMO_FOLDER, tags: [], images: [], related: [], createdAt: now, updatedAt: now, syncAt: now, dt: nowDt() };
  S.ideas.push(idea); await store.putIdea(idea); await saveMeta(); await clearDraft();
  render(); scheduleSync(); return idea;
}
$("qForm").addEventListener("submit", async e => {
  e.preventDefault(); const i = await saveQuick(); if (!i) return;
  $("ovQuick").hidden = true; toast("「メモ」に保存しました");
});
$("qMore").onclick = async () => {
  const i = await saveQuick(); if (!i) return;
  $("ovQuick").hidden = true; openEditor(i.id, []);
};
$("chSketch").onclick = () => { $("ovChoice").hidden = true; openEditor(null, []); openSketch(null, null); };
$("chMemo").onclick = () => { $("ovChoice").hidden = true; openEditor(null, []); setTimeout(() => $("fTitle").focus(), 60); };
$("chPhoto").onclick = () => { $("filePick").value = ""; $("filePick").click(); };
$("filePick").addEventListener("change", async e => {
  const files = [...e.target.files]; if (!files.length) return;
  if (files.length > 3) toast("画像は1件につき3枚までです。最初の3枚を使います");
  $("ovChoice").hidden = true;
  const imgs = (await compressAll(files.slice(0, 3))).map(data => ({ id: uid(), driveId: null, data }));
  openEditor(null, imgs);
});

/* ---------- 画像 ---------- */
function compress(file) {
  return new Promise(res => {
    const url = URL.createObjectURL(file); const img = new Image();
    img.onload = () => {
      const max = 1600; let w = img.naturalWidth, h = img.naturalHeight; const r = Math.min(1, max / Math.max(w, h));
      w = Math.round(w * r); h = Math.round(h * r);
      const cv = document.createElement("canvas"); cv.width = w; cv.height = h; cv.getContext("2d").drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url); res(cv.toDataURL("image/jpeg", 0.8));
    };
    img.onerror = () => { URL.revokeObjectURL(url); res(null); };
    img.src = url;
  });
}
async function compressAll(files) { const out = []; for (const f of files) { const d = await compress(f); if (d) out.push(d); else toast("読み込めない画像がありました"); } return out; }

// 表示用に画像を取り出す。端末にあればそれを、なければGoogleドライブから取ってきて端末に残す。
async function loadImage(im) {
  if (imgCache.has(im.id)) return imgCache.get(im.id);
  const local = await store.getImg(im.id);
  if (local && local.data) { imgCache.set(im.id, local.data); return local.data; }
  if (im.driveId && tokenValid() && navigator.onLine) {
    try {
      const r = await api(`files/${im.driveId}?alt=media`);
      const data = await blobToDataURL(await r.blob());
      await store.putImg({ id: im.id, data }); imgCache.set(im.id, data); return data;
    } catch (e) { return null; }
  }
  return null;
}
function blobToDataURL(b) { return new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(b); }); }
async function dataURLToBlob(u) { return (await fetch(u)).blob(); }

/* ---------- 編集 ---------- */
let E = null;
async function openEditor(id, newImages, draft) {
  const src = id ? byId(id) : null;
  E = {
    id,
    images: src ? src.images.map(m => ({ ...m, data: imgCache.get(m.id) || null })) : newImages.slice(0, 3),
    tags: src ? [...src.tags] : (S.tag ? [S.tag] : []),
    related: src ? [...src.related] : []
  };
  if (draft) { E.images = draft.images.map(m => ({ ...m, data: m.data || imgCache.get(m.id) || null })); E.tags = [...draft.tags]; E.related = [...draft.related]; }
  $("edTitle").textContent = id ? "アイデアを編集" : "アイデアを登録";
  $("fDt").value = src ? src.dt : nowDt();
  $("fTitle").value = src ? src.title : ""; $("fMemo").value = src ? src.memo : ""; $("fTag").value = "";
  const cur = src ? src.folder : (S.folder !== "all" ? S.folder : folderList()[0]);
  $("fFolder").innerHTML = folderList().map(f => `<option value="${esc(f)}" ${f === cur ? "selected" : ""}>${esc(indentLabel(f))}</option>`).join("") + `<option value="__new">+ 新しいフォルダ</option>`;
  $("newFolderWrap").hidden = true; $("fNewFolder").value = "";
  $("fNewParent").innerHTML = `<option value="">(いちばん上に作る)</option>` + folderList().filter(f => depthOf(f) < MAX_DEPTH - 1).map(f => `<option value="${esc(f)}">${esc(pretty(f))} の中に作る</option>`).join("");
  $("edDelete").hidden = !id;
  E.snap = null;
  if (draft) {
    $("fTitle").value = draft.title; $("fMemo").value = draft.memo; if (okDt(draft.dt)) $("fDt").value = draft.dt;
    if ([...$("fFolder").options].some(o => o.value === draft.folder)) $("fFolder").value = draft.folder;
    else if (draft.folder) { $("fFolder").value = "__new"; $("newFolderWrap").hidden = false; $("fNewFolder").value = leafOf(draft.folder); }
  }
  drawSlots(); drawTags(); drawRel();
  E.snap = src ? editSnapshot(src) : editSnapshot({ title: "", memo: "", images: [], tags: E.tags.slice(0, draft ? 0 : 99), related: [] });
  $("ovDetail").hidden = true; $("ovEdit").hidden = false;
  if (draft) saveDraftSoon();
  // 未取得の画像を読み込む
  for (const m of E.images) if (!m.data && m.driveId) { m.data = await loadImage(m); if (E && !$("ovEdit").hidden) drawSlots(); }
}

/* ---------- ホーム画面アイコンの長押しメニュー・共有メニュー ---------- */
async function handleLaunch() {
  const p = new URLSearchParams(location.search);
  const act = p.get("new"), shared = p.has("shared");
  if (!act && !shared) return;
  history.replaceState(null, "", location.pathname);
  if (act === "quick") openQuick();
  else if (act === "sketch") { openEditor(null, []); openSketch(null, null); }
  else if (act === "photo") { $("ovChoice").hidden = false; toast("「写真から」を押して撮影・選択してください"); }
  else if (act === "memo") { openEditor(null, []); setTimeout(() => $("fTitle").focus(), 60); }
  if (shared) await openShared();
}
function shareDB() {
  return new Promise(res => { try { const r = indexedDB.open("thinkbs-share", 1); r.onupgradeneeded = () => r.result.createObjectStore("s"); r.onsuccess = () => res(r.result); r.onerror = () => res(null); } catch (e) { res(null); } });
}
async function openShared() {
  const db = await shareDB(); if (!db) return;
  const item = await new Promise(res => { try { const t = db.transaction("s", "readwrite"); const st = t.objectStore("s"); const g = st.get("last"); g.onsuccess = () => { st.delete("last"); res(g.result); }; g.onerror = () => res(null); } catch (e) { res(null); } });
  if (!item) return;
  const imgs = (await compressAll((item.files || []).slice(0, 3))).map(data => ({ id: uid(), driveId: null, data }));
  await openEditor(null, imgs);
  const text = [item.text, item.url].filter(Boolean).join("\n");
  $("fTitle").value = (item.title || "").slice(0, 80) || (text.split("\n")[0] || "").slice(0, 80);
  $("fMemo").value = text;
  saveDraftSoon();
  toast("共有された内容を読み込みました。確認して保存してください");
}

/* ---------- 文字の大きさ ---------- */
const FONT = { m: { z: 1, label: "標準" }, l: { z: 1.15, label: "大" }, xl: { z: 1.3, label: "特大" } };
let fontKey = "m";
function applyFont(k) {
  fontKey = FONT[k] ? k : "m";
  document.documentElement.style.setProperty("--zoom", FONT[fontKey].z);
  $("fontBtn").textContent = "Aa " + FONT[fontKey].label;
}
$("fontBtn").onclick = () => {
  const order = ["m", "l", "xl"]; const k = order[(order.indexOf(fontKey) + 1) % order.length];
  applyFont(k); store.set("font", k); toast("文字の大きさ:" + FONT[k].label);
};

/* ---------- 書きかけの自動保存 ---------- */
let draftTimer = null;
function editSnapshot(x) { return JSON.stringify([x.title || "", x.memo || "", (x.images || []).map(m => m.id), x.tags || [], x.related || []]); }
function collectEdit() {
  const f = $("fFolder").value;
  const folder = f === "__new" ? ($("fNewParent").value ? $("fNewParent").value + SEP : "") + cleanName($("fNewFolder").value) : f;
  return { kind: "edit", id: E.id, title: $("fTitle").value, memo: $("fMemo").value, dt: $("fDt").value, folder,
    tags: E.tags.slice(), related: E.related.slice(),
    images: E.images.map(m => ({ id: m.id, driveId: m.driveId || null, data: m.driveId ? null : m.data })) };
}
function saveDraftSoon() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(async () => {
    let d = null;
    if (!$("ovEdit").hidden && E) {
      const c = collectEdit();
      if (editSnapshot(c) !== E.snap) d = c;
    } else if (!$("ovQuick").hidden) {
      if ($("qTitle").value.trim() || $("qBody").value.trim()) d = { kind: "quick", title: $("qTitle").value, memo: $("qBody").value };
    } else return;
    S.draft = d ? { ...d, at: Date.now() } : null;
    await store.set("draft", S.draft);
  }, 600);
}
async function clearDraft() { clearTimeout(draftTimer); S.draft = null; await store.set("draft", null); drawDraftBar(); }
function drawDraftBar() {
  const bar = $("draftBar"); const d = S.draft;
  const editing = !$("ovEdit").hidden || !$("ovQuick").hidden;
  if (!d || editing) { bar.hidden = true; return; }
  const name = (d.title || "").trim() || (d.memo || "").trim().split("\n")[0].slice(0, 20) || "無題";
  bar.hidden = false;
  bar.innerHTML = `<span>✎ 書きかけ:「${esc(name)}」(${fmt(d.at)} ${hm(d.at)}・まだ保存していません)</span>
    <span class="spacer"></span><button type="button" class="btn primary" id="draftGo">続きを書く</button><button type="button" class="btn" id="draftDrop">破棄</button>`;
  $("draftGo").onclick = resumeDraft;
  $("draftDrop").onclick = async () => { await clearDraft(); toast("書きかけを破棄しました"); };
}
function resumeDraft() {
  const d = S.draft; if (!d) return;
  if (d.kind === "quick") {
    $("qTitle").value = d.title; $("qBody").value = d.memo; $("qDt").textContent = fmtDt(nowDt());
    $("ovQuick").hidden = false; drawDraftBar(); setTimeout(() => $("qBody").focus(), 60); return;
  }
  const id = d.id && byId(d.id) && !byId(d.id).trashedAt ? d.id : null;
  openEditor(id, [], d); drawDraftBar();
}
$("edForm").addEventListener("input", saveDraftSoon);
$("edForm").addEventListener("change", saveDraftSoon);
$("qForm").addEventListener("input", saveDraftSoon);
$("fFolder").onchange = e => { $("newFolderWrap").hidden = e.target.value !== "__new"; if (e.target.value === "__new") $("fNewFolder").focus(); };
function drawSlots() {
  let h = "";
  for (let k = 0; k < 3; k++) {
    const m = E.images[k];
    if (m) h += `<div class="slot">${m.data ? `<img src="${m.data}" alt="画像${k + 1}">` : `<span>画像${k + 1}<br>(読み込み中)</span>`}<button type="button" class="rm" data-rm="${k}">✕ 外す</button>${m.data ? `<button type="button" class="pen" data-annot="${k}">✎ 書き込み</button>` : ""}</div>`;
    else if (k === E.images.length) h += `<div class="slot addslot"><button type="button" id="addImg"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>画像</button><button type="button" id="addSketch"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20l4-1 11-11-3-3L5 16z"/><path d="M14 6l3 3"/></svg>手書き</button></div>`;
    else h += `<div class="slot" aria-hidden="true"></div>`;
  }
  $("slots").innerHTML = h;
  const add = $("addImg"); if (add) add.onclick = () => { $("fileAdd").value = ""; $("fileAdd").click(); };
  const sk = $("addSketch"); if (sk) sk.onclick = () => openSketch(null, null);
  $("slots").querySelectorAll("[data-annot]").forEach(b => b.onclick = () => { const k = +b.dataset.annot; openSketch(k, E.images[k].data); });
  $("slots").querySelectorAll("[data-rm]").forEach(b => b.onclick = () => { E.images.splice(+b.dataset.rm, 1); drawSlots(); });
  if (E.snap) saveDraftSoon();
}
$("fileAdd").addEventListener("change", async e => {
  const room = 3 - E.images.length; const files = [...e.target.files].slice(0, room);
  if (e.target.files.length > room) toast("画像は1件につき3枚までです");
  E.images.push(...(await compressAll(files)).map(data => ({ id: uid(), driveId: null, data }))); drawSlots();
});
function drawTags() {
  const inp = $("fTag");
  $("tagEdit").querySelectorAll(".chip").forEach(c => c.remove());
  E.tags.forEach((t, k) => {
    const s = document.createElement("span"); s.className = "chip tag";
    s.innerHTML = `${esc(t)}<button type="button" class="x" aria-label="${esc(t)}を外す">✕</button>`;
    s.querySelector("button").onclick = () => { E.tags.splice(k, 1); drawTags(); };
    $("tagEdit").insertBefore(s, inp);
  });
  if (E.snap) saveDraftSoon();
}
function addTag() {
  const v = $("fTag").value.replace(/^[#＃]/, "").replace(/[,、]/g, "").trim();
  if (v && !E.tags.includes(v)) E.tags.push(v);
  $("fTag").value = ""; drawTags();
}
$("fTag").addEventListener("keydown", e => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addTag(); }
  else if (e.key === "Backspace" && !e.target.value && E.tags.length) { E.tags.pop(); drawTags(); }
});
$("fTag").addEventListener("change", addTag);
function drawRel() {
  $("relEdit").innerHTML = E.related.map(byId).filter(Boolean).map(i => `<span class="chip">${esc(i.title)}<button type="button" class="x" data-unrel="${i.id}" aria-label="関連を外す">✕</button></span>`).join("");
  $("relEdit").querySelectorAll("[data-unrel]").forEach(b => b.onclick = () => { E.related = E.related.filter(x => x !== b.dataset.unrel); drawRel(); });
  const opts = live().filter(i => i.id !== E.id && !E.related.includes(i.id)).sort((a, b) => b.updatedAt - a.updatedAt);
  $("fRel").innerHTML = `<option value="">+ 関連するアイデアを選んで追加</option>` + opts.map(i => `<option value="${i.id}">${esc(i.title)}</option>`).join("");
  if (E.snap) saveDraftSoon();
}
$("fRel").onchange = e => { if (e.target.value) { E.related.push(e.target.value); drawRel(); } };

$("edForm").addEventListener("submit", async e => {
  e.preventDefault();
  stopMic();
  if ($("fTag").value.trim()) addTag();
  let folder = $("fFolder").value;
  if (folder === "__new") {
    const name = cleanName($("fNewFolder").value);
    if (!name) { $("fNewFolder").focus(); toast("新しいフォルダ名を入力してください"); return; }
    folder = $("fNewParent").value ? $("fNewParent").value + SEP + name : name;
  }
  if (!S.folders.includes(folder)) { S.folders.push(folder); S.folderLog[folder] = { del: false, ts: Date.now() }; }
  const now = Date.now(); const old = E.id ? byId(E.id) : null;
  // 画像を端末に保存
  for (const m of E.images) if (m.data && !m.driveId) { await store.putImg({ id: m.id, data: m.data }); imgCache.set(m.id, m.data); }
  // 外した画像は端末から消し、ドライブ側は次の同期で削除
  if (old) {
    const keep = new Set(E.images.map(m => m.id));
    for (const m of old.images) if (!keep.has(m.id)) await dropImage(m);
  }
  const idea = {
    id: E.id || uid(), title: $("fTitle").value.trim(), memo: $("fMemo").value, folder, tags: E.tags,
    images: E.images.map(m => ({ id: m.id, driveId: m.driveId || null })), related: E.related,
    createdAt: old ? old.createdAt : now, updatedAt: now, syncAt: now,
    dt: okDt($("fDt").value) ? $("fDt").value : (old ? old.dt : nowDt())
  };
  if (old) Object.assign(old, { ...idea, pinned: old.pinned, trashedAt: old.trashedAt }); else S.ideas.push(idea);
  await store.putIdea(old || idea); await saveMeta(); await clearDraft();
  $("ovEdit").hidden = true; render(); toast(old ? "保存しました" : "登録しました");
  openDetail(idea.id);
  scheduleSync();
});
async function dropImage(m) {
  await store.delImg(m.id); imgCache.delete(m.id);
  if (m.driveId) S.trash.push(m.driveId);
}
$("edDelete").onclick = async () => {
  const id = E.id; const t = byId(id) ? byId(id).title : "";
  clearDraft(); $("ovEdit").hidden = true; stopMic();
  await trashIdea(id);
  toast(`「${t}」をゴミ箱に移しました(${TRASH_DAYS}日間は元に戻せます)`);
};
$("cfOk").onclick = async () => { $("ovConfirm").hidden = true; const f = confirmAction; confirmAction = null; if (f) await f(); };

/* ---------- フォルダの管理 ---------- */
const FALLBACK = "その他";
function openFolderManager() { drawFolderManager(); $("ovFolders").hidden = false; }
function siblings(list, f) { const p = parentOf(f); return list.filter(x => parentOf(x) === p); }
function drawFolderManager() {
  const list = folderList();
  const cnt = f => live().filter(i => inFolder(i, f)).length;
  $("fmList").innerHTML = list.map((f, k) => {
    const sib = siblings(list, f); const pos = sib.indexOf(f);
    return `
    <div class="fmrow${parentOf(f) ? " sub" : ""}" style="--d:${depthOf(f)}">
      <input class="inp" id="fm${k}" value="${esc(leafOf(f))}" maxlength="30" aria-label="フォルダ名:${esc(pretty(f))}" data-old="${esc(f)}">
      <span class="fmn">${cnt(f)}件</span>
      <span class="fmmove"><button type="button" class="btn mv" data-fm-up="${k}" aria-label="${esc(leafOf(f))}を上へ" ${pos === 0 ? "disabled" : ""}>▲</button><button type="button" class="btn mv" data-fm-down="${k}" aria-label="${esc(leafOf(f))}を下へ" ${pos === sib.length - 1 ? "disabled" : ""}>▼</button></span>
      <button type="button" class="btn" data-fm-save="${k}">名前を変更</button>
      <button type="button" class="btn danger" data-fm-del="${k}">削除</button>
    </div>`;
  }).join("");
  $("fmParent").innerHTML = `<option value="">いちばん上に作る</option>` + list.filter(f => depthOf(f) < MAX_DEPTH - 1).map(f => `<option value="${esc(f)}">「${esc(pretty(f))}」の中に作る</option>`).join("");
  $("fmList").querySelectorAll("[data-fm-save]").forEach(b => b.onclick = () => {
    const inp = $("fm" + b.dataset.fmSave); renameFolder(inp.dataset.old, inp.value);
  });
  $("fmList").querySelectorAll("input").forEach(inp => inp.addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); renameFolder(inp.dataset.old, inp.value); }
  }));
  $("fmList").querySelectorAll("[data-fm-up]").forEach(b => b.onclick = () => moveFolder(list[+b.dataset.fmUp], -1));
  $("fmList").querySelectorAll("[data-fm-down]").forEach(b => b.onclick = () => moveFolder(list[+b.dataset.fmDown], 1));
  $("fmList").querySelectorAll("[data-fm-del]").forEach(b => b.onclick = () => askDeleteFolder(list[+b.dataset.fmDel]));
}
async function moveFolder(f, dir) {
  const list = folderList(); const sib = siblings(list, f); const pos = sib.indexOf(f);
  const other = sib[pos + dir]; if (!other) return;
  const a = list.indexOf(f), b = list.indexOf(other);
  [list[a], list[b]] = [list[b], list[a]];
  S.folders = list; S.folderOrderAt = Date.now();
  await saveMeta(); render(); drawFolderManager();
  const k = folderList().indexOf(f);
  const btn = document.querySelector(`[data-fm-${dir < 0 ? "up" : "down"}="${k}"]:not([disabled])`) || document.querySelector(`[data-fm-${dir < 0 ? "down" : "up"}="${k}"]`);
  if (btn) btn.focus();
  scheduleSync();
}
async function renameFolder(oldPath, newLeaf) {
  newLeaf = cleanName(newLeaf);
  if (!newLeaf) { toast("フォルダ名を入力してください"); return; }
  const parent = parentOf(oldPath);
  const newPath = parent ? parent + SEP + newLeaf : newLeaf;
  if (newPath === oldPath) return;
  const list = folderList();
  const merging = list.includes(newPath);
  const map = p => p === oldPath ? newPath : (p.startsWith(oldPath + SEP) ? newPath + p.slice(oldPath.length) : p);
  const now = Date.now();
  for (const i of S.ideas) { const n = map(i.folder); if (n !== i.folder) { i.folder = n; i.syncAt = now; await store.putIdea(i); } }
  const affected = list.filter(p => map(p) !== p);
  S.folders = [...new Set(list.map(map))];
  for (const p of affected) { S.folderLog[p] = { del: true, ts: now }; S.folderLog[map(p)] = { del: false, ts: now }; }
  S.folderOrderAt = now;
  if (S.folder !== "all") S.folder = map(S.folder);
  await saveMeta(); render(); drawFolderManager();
  toast(merging ? `「${leafOf(oldPath)}」を「${newLeaf}」にまとめました` : `「${newLeaf}」に変更しました`);
  scheduleSync();
}
let fmDeleting = null;
function askDeleteFolder(path) {
  const list = folderList();
  const subs = list.filter(p => parentOf(p) === path);
  const n = S.ideas.filter(i => inFolder(i, path)).length;
  // 子フォルダを消すときは親へ、親フォルダを消すときは「その他」へ移す
  let dest = parentOf(path) || FALLBACK;
  if (dest === path) dest = list.find(f => !parentOf(f) && f !== path) || null;
  if (n && !dest) { toast("ほかにフォルダがないため削除できません"); return; }
  fmDeleting = { path, dest };
  const parts = [];
  if (subs.length) parts.push(`中のサブフォルダ(${subs.map(leafOf).join("、")}${list.some(p => p.startsWith(path + SEP) && parentOf(p) !== path) ? "とその下のフォルダ" : ""})も一緒に削除します。`);
  parts.push(n ? `中の${n}件のアイデアは「${pretty(dest)}」に移ります。アイデアは消えません。` : "中にアイデアはありません。");
  $("fdText").textContent = parts.join("");
  $("fdTitle").textContent = `「${leafOf(path)}」を削除しますか?`;
  $("ovFolderDel").hidden = false;
}
$("fdOk").onclick = async () => {
  const { path, dest } = fmDeleting; const now = Date.now();
  for (const i of S.ideas) if (inFolder(i, path)) { i.folder = dest; i.syncAt = now; await store.putIdea(i); }
  const list = folderList();
  const gone = list.filter(p => p === path || p.startsWith(path + SEP));
  S.folders = list.filter(p => !gone.includes(p));
  if (dest && !S.folders.includes(dest)) { S.folders.push(dest); S.folderLog[dest] = { del: false, ts: now }; }
  for (const p of gone) S.folderLog[p] = { del: true, ts: now };
  S.folderOrderAt = now;
  if (S.folder !== "all" && gone.includes(S.folder)) S.folder = "all";
  await saveMeta(); $("ovFolderDel").hidden = true; render(); drawFolderManager(); toast(`「${leafOf(path)}」を削除しました`);
  scheduleSync();
};
$("fmAdd").onclick = async () => {
  const name = cleanName($("fmNew").value); if (!name) { $("fmNew").focus(); return; }
  const parent = $("fmParent").value; const path = parent ? parent + SEP + name : name;
  const list = folderList();
  if (list.includes(path)) { toast("同じ名前のフォルダがあります"); return; }
  // 子フォルダは親のすぐ後ろ(兄弟の最後)に入れる
  if (depthOf(path) >= MAX_DEPTH) { toast(`フォルダは${MAX_DEPTH}段までです`); return; }
  let at = list.length;
  if (parent) { const fam = list.filter(p => p === parent || p.startsWith(parent + SEP)); at = list.indexOf(fam[fam.length - 1]) + 1; }
  list.splice(at, 0, path);
  S.folders = list; S.folderLog[path] = { del: false, ts: Date.now() }; S.folderOrderAt = Date.now(); $("fmNew").value = "";
  await saveMeta(); render(); drawFolderManager(); scheduleSync();
  toast(parent ? `「${pretty(parent)}」の中に「${name}」を作りました` : `「${name}」を作りました`);
};
$("sideManage").onclick = openFolderManager;

/* ---------- 音声入力 ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, recOn = false;
if (SR) $("micBtn").hidden = false;
$("micBtn").onclick = () => { recOn ? stopMic() : startMic(); };
function startMic() {
  try {
    rec = new SR(); rec.lang = "ja-JP"; rec.continuous = true; rec.interimResults = false;
    rec.onresult = ev => {
      let txt = "";
      for (let k = ev.resultIndex; k < ev.results.length; k++) if (ev.results[k].isFinal) txt += ev.results[k][0].transcript;
      if (!txt) return;
      const ta = $("fMemo"); const sep = ta.value && !/\n$/.test(ta.value) ? "\n" : "";
      ta.value += sep + txt;
    };
    rec.onerror = ev => { if (ev.error === "not-allowed") toast("マイクの使用が許可されていません。ブラウザの設定で許可してください"); stopMic(); };
    rec.onend = () => { if (recOn) { try { rec.start(); } catch (e) { stopMic(); } } };
    rec.start(); recOn = true;
    $("micBtn").setAttribute("aria-pressed", "true"); $("micText").textContent = "聞き取り中(タップで停止)";
  } catch (e) { toast("この端末では音声入力を開始できませんでした"); stopMic(); }
}
function stopMic() {
  recOn = false; if (rec) { try { rec.stop(); } catch (e) {} rec = null; }
  $("micBtn").setAttribute("aria-pressed", "false"); $("micText").textContent = "音声入力";
}

/* ---------- 詳細 ---------- */
let D = null, Dsrcs = [];
function openDetail(id) {
  const i = byId(id); if (!i) return; D = id;
  $("dtTitle").textContent = i.title;
  const rel = i.related.map(byId).filter(x => x && !x.trashedAt);
  const back = live().filter(x => x.related.includes(id) && !i.related.includes(x.id));
  const relBtn = x => `<button type="button" data-open="${x.id}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1"/><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"/></svg>${esc(x.title)}</button>`;
  $("dtBody").innerHTML = `
    <div class="meta"><span class="folderpill">${esc(pretty(i.folder))}</span>${i.tags.map(t => `<span class="chip tag">${esc(t)}</span>`).join("")}<span class="date">${fmtDt(i.dt)}</span></div>
    ${i.images.length ? `<div class="dimgs" id="dtImgs">${i.images.map((m, k) => `<button type="button" data-lb="${k}" aria-label="画像${k + 1}を拡大">読み込み中…</button>`).join("")}</div>` : ""}
    ${i.memo ? `<p class="memo">${esc(i.memo)}</p>` : `<p class="hint">メモはありません</p>`}
    ${rel.length || back.length ? `<div><p class="section-label">Related</p><div class="rel">${[...rel, ...back].map(relBtn).join("")}</div></div>` : ""}`;
  updDetailButtons(i);
  $("ovDetail").hidden = false; $("dtBody").parentElement.scrollTop = 0;
  Dsrcs = [];
  i.images.forEach(async (m, k) => {
    const src = await loadImage(m); if (D !== id) return;
    const b = document.querySelector(`#dtImgs [data-lb="${k}"]`); if (!b) return;
    if (src) { Dsrcs[k] = src; b.innerHTML = `<img src="${src}" alt="">`; b.onclick = () => openLB(k); }
    else b.textContent = "画像を取得できません(オフライン)";
  });
}
$("dtEdit").onclick = () => { const i = byId(D); if (i && i.trashedAt) { restoreIdea(D); $("ovDetail").hidden = true; return; } openEditor(D, []); };
$("dtPin").onclick = async () => {
  const i = byId(D); if (!i) return;
  i.pinned = !i.pinned; i.syncAt = Date.now(); await store.putIdea(i);
  updDetailButtons(i); render(); toast(i.pinned ? "ピン留めしました(一覧の一番上に出ます)" : "ピン留めを外しました"); scheduleSync();
};
function updDetailButtons(i) {
  $("dtPin").hidden = !!i.trashedAt;
  $("dtPin").textContent = i.pinned ? "📌 ピン留めを外す" : "📌 ピン留め";
  $("dtPin").setAttribute("aria-pressed", i.pinned);
  $("dtEdit").textContent = i.trashedAt ? "元に戻す" : "編集";
}
$("dtPrint").onclick = async () => {
  const i = byId(D); if (!i) return;
  const srcs = []; for (const m of i.images) { const s = await loadImage(m); if (s) srcs.push(s); }
  const rel = i.related.map(byId).filter(Boolean);
  $("printArea").innerHTML = `
    <div class="brand">Think BS ・ 株式会社BSサービス</div>
    <h1>${esc(i.title)}</h1>
    <div class="pmeta">フォルダ:${esc(i.folder)}${i.tags.length ? " / タグ:" + i.tags.map(t => "#" + esc(t)).join(" ") : ""} / 日時 ${fmtDt(i.dt)} / 更新 ${fmt(i.updatedAt)}</div>
    ${i.memo ? `<p class="pmemo">${esc(i.memo)}</p>` : ""}
    ${srcs.length ? `<div class="pimgs">${srcs.map(s => `<img src="${s}" alt="">`).join("")}</div>` : ""}
    ${rel.length ? `<div class="prel">関連:${rel.map(r => esc(r.title)).join("、")}</div>` : ""}`;
  const imgs = [...$("printArea").querySelectorAll("img")];
  await Promise.all(imgs.map(im => im.complete ? 0 : new Promise(r => { im.onload = im.onerror = r; })));
  try { window.print(); } catch (e) { toast("この画面では印刷を開始できませんでした"); }
};

/* ---------- 手書き ---------- */
const SK = { base: null, ink: null, strokes: [], cur: null, color: "#1c1f23", w: 5, erase: false, target: null, penSeen: false, raf: 0, armedCancel: false };
const skCv = $("skCanvas"), skCtx = skCv.getContext("2d");
function loadImgEl(src) { return new Promise(res => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = src; }); }
async function openSketch(target, src) {
  if (target === null && E.images.length >= 3) { toast("画像は1件につき3枚までです"); return; }
  const stage = $("skStage");
  $("sk").hidden = false;
  let W, H, img = null;
  if (src) img = await loadImgEl(src);
  if (img) { W = img.naturalWidth; H = img.naturalHeight; }
  else if (stage.clientHeight > stage.clientWidth) { W = 1200; H = 1600; } else { W = 1600; H = 1200; }
  skCv.width = W; skCv.height = H;
  SK.base = document.createElement("canvas"); SK.base.width = W; SK.base.height = H;
  const b = SK.base.getContext("2d"); b.fillStyle = "#ffffff"; b.fillRect(0, 0, W, H); if (img) b.drawImage(img, 0, 0);
  SK.ink = document.createElement("canvas"); SK.ink.width = W; SK.ink.height = H;
  SK.strokes = []; SK.cur = null; SK.target = target; SK.armedCancel = false; $("skCancel").textContent = "キャンセル";
  SK.erase = false; setSkColor(img ? "#d93025" : "#1c1f23");
  $("skTitle").textContent = img ? "写真に書き込み" : "手書き";
  fitSketch(); compose(); updSkButtons();
}
function fitSketch() {
  if ($("sk").hidden) return;
  const st = $("skStage"); const sc = Math.min((st.clientWidth - 16) / skCv.width, (st.clientHeight - 16) / skCv.height);
  skCv.style.width = Math.floor(skCv.width * sc) + "px"; skCv.style.height = Math.floor(skCv.height * sc) + "px";
}
window.addEventListener("resize", fitSketch);
function compose() { skCtx.globalCompositeOperation = "source-over"; skCtx.drawImage(SK.base, 0, 0); skCtx.drawImage(SK.ink, 0, 0); }
function seg(ctx, s, a, b) {
  ctx.globalCompositeOperation = s.erase ? "destination-out" : "source-over";
  ctx.strokeStyle = s.color; ctx.lineCap = "round"; ctx.lineJoin = "round";
  ctx.lineWidth = s.width * (s.pen ? 0.45 + (b[2] || 0.5) * 1.1 : 1);
  ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0] + (a === b ? 0.01 : 0), b[1]); ctx.stroke();
}
function replay() {
  const c = SK.ink.getContext("2d"); c.clearRect(0, 0, SK.ink.width, SK.ink.height);
  for (const s of SK.strokes) {
    if (s.clear) { c.clearRect(0, 0, SK.ink.width, SK.ink.height); continue; }
    s.points.forEach((p, k) => seg(c, s, s.points[k - 1] || p, p));
  }
  compose();
}
function pt(e) {
  const r = skCv.getBoundingClientRect();
  return [(e.clientX - r.left) * skCv.width / r.width, (e.clientY - r.top) * skCv.height / r.height, e.pressure || 0.5];
}
function schedule() { if (!SK.raf) SK.raf = requestAnimationFrame(() => { SK.raf = 0; compose(); }); }
skCv.addEventListener("pointerdown", e => {
  if (e.pointerType === "pen") SK.penSeen = true;
  if (SK.penSeen && e.pointerType === "touch") return; // ペン使用中は手のひらのタッチを無視
  if (SK.cur) return;
  e.preventDefault(); try { skCv.setPointerCapture(e.pointerId); } catch (x) {}
  const ratio = skCv.width / skCv.getBoundingClientRect().width;
  const p = pt(e);
  SK.cur = { id: e.pointerId, color: SK.color, width: (SK.erase ? SK.w * 3 : SK.w) * ratio, erase: SK.erase, pen: e.pointerType === "pen", points: [p] };
  seg(SK.ink.getContext("2d"), SK.cur, p, p); schedule();
  SK.armedCancel = false; $("skCancel").textContent = "キャンセル";
});
skCv.addEventListener("pointermove", e => {
  if (!SK.cur || e.pointerId !== SK.cur.id) return;
  e.preventDefault();
  const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
  const c = SK.ink.getContext("2d");
  for (const ev of (evs.length ? evs : [e])) { const p = pt(ev); const pts = SK.cur.points; seg(c, SK.cur, pts[pts.length - 1], p); pts.push(p); }
  schedule();
});
function endStroke(e) { if (!SK.cur || e.pointerId !== SK.cur.id) return; SK.strokes.push(SK.cur); SK.cur = null; updSkButtons(); }
skCv.addEventListener("pointerup", endStroke);
skCv.addEventListener("pointercancel", endStroke);
skCv.addEventListener("touchmove", e => e.preventDefault(), { passive: false });
function setSkColor(c) {
  SK.color = c; SK.erase = false;
  document.querySelectorAll("[data-skc]").forEach(b => b.setAttribute("aria-pressed", b.dataset.skc === c));
  $("skEraser").setAttribute("aria-pressed", "false");
}
document.querySelectorAll("[data-skc]").forEach(b => b.onclick = () => setSkColor(b.dataset.skc));
document.querySelectorAll("[data-skw]").forEach(b => b.onclick = () => {
  SK.w = +b.dataset.skw; document.querySelectorAll("[data-skw]").forEach(x => x.setAttribute("aria-pressed", x === b));
});
$("skEraser").onclick = () => {
  SK.erase = !SK.erase; $("skEraser").setAttribute("aria-pressed", SK.erase);
  document.querySelectorAll("[data-skc]").forEach(b => b.setAttribute("aria-pressed", !SK.erase && b.dataset.skc === SK.color));
};
function updSkButtons() { const has = SK.strokes.length > 0; $("skUndo").disabled = !has; $("skClear").disabled = !has || SK.strokes[SK.strokes.length - 1].clear; }
$("skUndo").onclick = () => { SK.strokes.pop(); replay(); updSkButtons(); };
$("skClear").onclick = () => { SK.strokes.push({ clear: true }); replay(); updSkButtons(); toast("全部消しました(「元に戻す」で戻せます)"); };
$("skCancel").onclick = () => {
  const drawn = SK.strokes.some(s => !s.clear);
  if (drawn && !SK.armedCancel) { SK.armedCancel = true; $("skCancel").textContent = "もう一度押すと破棄"; return; }
  $("sk").hidden = true;
};
$("skSave").onclick = () => {
  compose();
  const data = skCv.toDataURL("image/jpeg", 0.85);
  const im = { id: uid(), driveId: null, data };
  if (SK.target === null) E.images.push(im); else E.images[SK.target] = im;
  $("sk").hidden = true; drawSlots(); toast(SK.target === null ? "手書きを追加しました" : "書き込みを保存しました");
};

/* ---------- 画像の拡大 ---------- */
let LBk = 0;
function lbList() { return Dsrcs.filter(Boolean); }
function openLB(k) { const list = lbList(); LBk = Math.max(0, list.indexOf(Dsrcs[k])); showLB(); $("lb").hidden = false; }
function showLB() {
  const list = lbList(); $("lbImg").src = list[LBk];
  $("lbCount").textContent = (LBk + 1) + " / " + list.length + "(画像をタップで2倍に拡大)";
  $("lbStage").classList.remove("zoom"); $("lbPrev").hidden = $("lbNext").hidden = list.length < 2;
}
$("lbImg").onclick = () => $("lbStage").classList.toggle("zoom");
$("lbPrev").onclick = () => { const n = lbList().length; LBk = (LBk - 1 + n) % n; showLB(); };
$("lbNext").onclick = () => { const n = lbList().length; LBk = (LBk + 1) % n; showLB(); };
$("lbClose").onclick = () => { $("lb").hidden = true; };

let tt; function toast(m) { const t = $("toast"); t.textContent = m; t.hidden = false; clearTimeout(tt); tt = setTimeout(() => t.hidden = true, 2600); }

/* =========================================================
 * Googleドライブ連携
 * ========================================================= */
let token = null, tokenClient = null;
let syncState = "local", syncMsg = "";
class HttpErr extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function tokenValid() { return !!(token && token.v && token.exp > Date.now()); }
function gis() { return window.google && google.accounts && google.accounts.oauth2; }

function setupAuth() {
  if (!CFG.clientId) { setStatus("local"); return; }
  const ready = () => {
    if (!gis()) return false;
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: CFG.clientId, scope: SCOPE,
      callback: onToken,
      error_callback: err => { setStatus("auth"); if (err && err.type === "popup_failed_to_open") toast("ポップアップがブロックされました。ブラウザの設定で許可してください"); }
    });
    return true;
  };
  if (!ready()) { let n = 0; const iv = setInterval(() => { if (ready() || ++n > 40) clearInterval(iv); }, 250); }
  store.get("connected").then(c => { S.wasConnected = !!c; });
  if (tokenValid()) { armExpiry(); sync(); } else setStatus("auth");
}
// 接続が切れたあと、画面を最初に触ったときに自動でつなぎ直す(Googleの画面が一瞬出てすぐ戻る)
let autoTried = false;
document.addEventListener("click", e => {
  if (!CFG.clientId || !tokenClient || tokenValid() || autoTried || !navigator.onLine) return;
  if (e.target.closest("#syncBtn") || e.target.closest("#sk")) return;
  if (!S.wasConnected) return;
  autoTried = true;
  tokenClient.requestAccessToken({ prompt: "" });
}, true);
function connect() {
  if (!tokenClient) { toast(navigator.onLine ? "Googleの読み込み中です。少し待ってからもう一度押してください" : "オフラインのため接続できません"); return; }
  tokenClient.requestAccessToken({ prompt: "" });
}
async function onToken(r) {
  if (!r || r.error) { setStatus("auth"); toast("Googleへの接続が完了しませんでした"); return; }
  if (!google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE)) { setStatus("auth"); toast("Googleドライブへのアクセスを許可してください"); return; }
  token = { v: r.access_token, exp: Date.now() + (Number(r.expires_in || 3600) - 120) * 1000 };
  await store.set("token", token); await store.set("connected", true);
  S.wasConnected = true; autoTried = false; armExpiry();
  sync();
}
let expiryTimer = null;
function armExpiry() {
  clearTimeout(expiryTimer);
  if (!token) return;
  // 切れた時点で表示を「Googleに接続」にし、次のタップで自動再接続できるようにする
  expiryTimer = setTimeout(() => { autoTried = false; setStatus("auth"); }, Math.max(0, token.exp - Date.now()) + 500);
}
async function disconnect() {
  S.wasConnected = false;
  try { if (token && gis()) google.accounts.oauth2.revoke(token.v, () => {}); } catch (e) {}
  token = null; await store.set("token", null); await store.set("connected", false);
  await store.set("folderId", null); await store.set("dataId", null);
  setStatus("auth"); $("ovSync").hidden = true; toast("Googleとの接続を解除しました(端末内のデータは残ります)");
}

async function api(path, opt = {}) {
  if (!tokenValid()) throw new HttpErr(401, "auth");
  const url = path.startsWith("http") ? path : DRIVE + path;
  const r = await fetch(url, { ...opt, headers: { ...(opt.headers || {}), Authorization: "Bearer " + token.v } });
  if (r.status === 401) { token = null; await store.set("token", null); throw new HttpErr(401, "auth"); }
  if (!r.ok) throw new HttpErr(r.status, "Googleドライブ " + r.status + ": " + (await r.text()).slice(0, 200));
  return r;
}
function q(s) { return encodeURIComponent(s); }
async function findFolder() {
  const r = await (await api(`files?q=${q(`name='${FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`)}&fields=files(id,createdTime)&orderBy=createdTime&spaces=drive`)).json();
  if (r.files && r.files.length) return r.files[0].id;
  const c = await (await api("files?fields=id", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: FOLDER_NAME, mimeType: "application/vnd.google-apps.folder" }) })).json();
  return c.id;
}
async function findData(folderId) {
  const r = await (await api(`files?q=${q(`name='${DATA_NAME}' and '${folderId}' in parents and trashed=false`)}&fields=files(id,modifiedTime)&orderBy=modifiedTime desc&spaces=drive`)).json();
  return r.files && r.files.length ? r.files[0].id : null;
}
function multipart(meta, blob) {
  const b = "thinkbs" + Math.random().toString(36).slice(2);
  const body = new Blob([
    `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`, JSON.stringify(meta),
    `\r\n--${b}\r\nContent-Type: ${blob.type || "application/octet-stream"}\r\n\r\n`, blob, `\r\n--${b}--`
  ]);
  return { body, headers: { "Content-Type": `multipart/related; boundary=${b}` } };
}
async function uploadNew(meta, blob) {
  const m = multipart(meta, blob);
  return (await (await api(`${UPLOAD}?uploadType=multipart&fields=id`, { method: "POST", ...m })).json()).id;
}
async function uploadReplace(fileId, blob) {
  await api(`${UPLOAD}/${fileId}?uploadType=media&fields=id`, { method: "PATCH", headers: { "Content-Type": blob.type }, body: blob });
  return fileId;
}

/* 2つのデータを1つにまとめる:新しく更新された方を残し、削除はそちらが新しければ反映 */
function mergeData(local, remote) {
  const deleted = { ...(remote.deleted || {}) };
  for (const [k, v] of Object.entries(local.deleted || {})) deleted[k] = Math.max(deleted[k] || 0, v);
  const driveIds = new Map();
  const collect = list => list.forEach(i => (i.images || []).forEach(m => { if (m.driveId) driveIds.set(m.id, m.driveId); }));
  collect(local.ideas); collect(remote.ideas || []);
  const map = new Map(local.ideas.map(i => [i.id, i]));
  for (const r0 of remote.ideas || []) {
    const r = normalize(r0); const l = map.get(r.id);
    if (!l || r.syncAt > l.syncAt) map.set(r.id, r);
  }
  for (const [id, ts] of Object.entries(deleted)) { const i = map.get(id); if (i && i.syncAt <= ts) map.delete(id); }
  const cutoff = Date.now() - TOMBSTONE_DAYS * 864e5;
  for (const [id, ts] of Object.entries(deleted)) if (ts < cutoff) delete deleted[id];
  const ideas = [...map.values()].map(i => ({ ...i, images: i.images.map(m => ({ id: m.id, driveId: m.driveId || driveIds.get(m.id) || null })) }));
  // フォルダ:名前ごとに「追加/削除」の新しい方を採用
  const folderLog = { ...(remote.folderLog || {}) };
  for (const [k, v] of Object.entries(local.folderLog || {})) if (!folderLog[k] || v.ts > folderLog[k].ts) folderLog[k] = v;
  // 並び順:最後に並べ替え・変更した方の順番を使う
  const remoteFirst = (remote.folderOrderAt || 0) > (local.folderOrderAt || 0);
  const [first, second] = remoteFirst ? [remote.folders || [], local.folders || []] : [local.folders || [], remote.folders || []];
  const names = [...new Set([...first, ...second, ...Object.keys(folderLog).filter(k => !folderLog[k].del)])];
  const folders = names.filter(n => !(folderLog[n] && folderLog[n].del));
  const folderOrderAt = Math.max(remote.folderOrderAt || 0, local.folderOrderAt || 0);
  return { ideas, deleted, folders, folderLog, folderOrderAt };
}

let syncing = false, again = false, syncTimer = null;
function scheduleSync() { if (!CFG.clientId) return; clearTimeout(syncTimer); syncTimer = setTimeout(sync, 1500); }

async function sync() {
  if (!CFG.clientId) { setStatus("local"); return; }
  if (!navigator.onLine) { setStatus("offline"); return; }
  if (!tokenValid()) { setStatus("auth"); return; }
  if (syncing) { again = true; return; }
  syncing = true; setStatus("syncing");
  try {
    await syncOnce().catch(async e => {
      if (e.status === 404) { await store.set("folderId", null); await store.set("dataId", null); return syncOnce(); }
      throw e;
    });
    await store.set("lastSync", Date.now());
    setStatus("ok");
    prefetchImages();
  } catch (e) {
    if (e.status === 401) setStatus("auth");
    else if (!navigator.onLine) setStatus("offline");
    else { console.error(e); setStatus("error", e.message || String(e)); }
  } finally {
    syncing = false;
    if (again) { again = false; setTimeout(sync, 300); }
  }
}
async function syncOnce() {
  let folderId = await store.get("folderId");
  if (!folderId) { folderId = await findFolder(); await store.set("folderId", folderId); }
  let dataId = await store.get("dataId");
  if (!dataId) dataId = await findData(folderId);
  let remote = { ideas: [], deleted: {}, folders: [] };
  if (dataId) remote = await (await api(`files/${dataId}?alt=media`)).json();

  // 取り込み
  const merged = mergeData({ ideas: S.ideas, deleted: S.deleted, folders: S.folders, folderLog: S.folderLog, folderOrderAt: S.folderOrderAt }, remote);
  const before = JSON.stringify([S.ideas.map(i => [i.id, i.syncAt]).sort(), S.folders]);
  S.ideas = merged.ideas; S.deleted = merged.deleted; S.folders = merged.folders; S.folderLog = merged.folderLog; S.folderOrderAt = merged.folderOrderAt;
  await store.replaceIdeas(S.ideas); await saveMeta();
  await purgeOld();
  if (JSON.stringify([S.ideas.map(i => [i.id, i.syncAt]).sort(), S.folders]) !== before) { render(); refreshOpenDetail(); }

  // まだドライブにない画像を送る
  for (const i of S.ideas) {
    let changed = false;
    for (const m of i.images) {
      if (m.driveId) continue;
      const local = await store.getImg(m.id); if (!local || !local.data) continue;
      m.driveId = await uploadNew({ name: `img_${m.id}.jpg`, parents: [folderId], mimeType: "image/jpeg" }, await dataURLToBlob(local.data));
      changed = true;
    }
    if (changed) await store.putIdea(i);
  }

  // データファイルを書き出す
  const payload = {
    app: "Think BS", version: 1, savedAt: Date.now(),
    folders: S.folders, folderOrderAt: S.folderOrderAt, folderLog: S.folderLog, deleted: S.deleted,
    ideas: S.ideas.map(i => ({ id: i.id, title: i.title, memo: i.memo, folder: i.folder, tags: i.tags, images: i.images, related: i.related, createdAt: i.createdAt, updatedAt: i.updatedAt, syncAt: i.syncAt, dt: i.dt, pinned: i.pinned || undefined, trashedAt: i.trashedAt || undefined }))
  };
  const blob = new Blob([JSON.stringify(payload, null, 1)], { type: "application/json" });
  if (dataId) await uploadReplace(dataId, blob);
  else dataId = await uploadNew({ name: DATA_NAME, parents: [folderId], mimeType: "application/json" }, blob);
  await store.set("dataId", dataId);

  // 外した画像をドライブから消す(ほかのアイデアで使っていないものだけ)
  const used = new Set(); S.ideas.forEach(i => i.images.forEach(m => m.driveId && used.add(m.driveId)));
  const rest = [];
  for (const id of S.trash) {
    if (used.has(id)) continue;
    try { await api(`files/${id}`, { method: "DELETE" }); }
    catch (e) { if (e.status !== 404) rest.push(id); }
  }
  S.trash = rest; await saveMeta();
}
let prefetching = false;
async function prefetchImages() {
  if (prefetching) return; prefetching = true;
  try {
    for (const i of S.ideas) for (const m of i.images) {
      if (imgCache.has(m.id)) continue;
      const l = await store.getImg(m.id); if (l && l.data) continue;
      if (!tokenValid() || !navigator.onLine) return;
      await loadImage(m);
    }
  } finally { prefetching = false; }
}
function refreshOpenDetail() {
  if ($("ovDetail").hidden || !D) return;
  if (byId(D) && !(byId(D).trashedAt && S.folder !== TRASH)) openDetail(D); else { $("ovDetail").hidden = true; toast("このアイデアはほかの端末で削除されました"); }
}

/* ---------- BSメモからの引き越し ----------
 * BSメモはGoogleドライブの「アプリ専用の見えない領域」に memo-<id>.json を1件1ファイルで保存している。
 * 同じGoogleクライアントIDなので、その領域を読む許可を追加でもらえば読み込める。 */
const SCOPE_APPDATA = "https://www.googleapis.com/auth/drive.appdata";
let importClient = null, importMsg = "", importing = false;
function setImportMsg(m) { importMsg = m; const el = $("impMsg"); if (el) el.textContent = m; }
function startImport() {
  if (importing) return;
  if (!CFG.clientId || !gis()) { toast("Googleの読み込み中です。少し待ってからもう一度押してください"); return; }
  if (!navigator.onLine) { toast("オフラインのため取り込めません"); return; }
  if (!importClient) importClient = google.accounts.oauth2.initTokenClient({
    client_id: CFG.clientId, scope: SCOPE + " " + SCOPE_APPDATA,
    callback: async r => {
      if (!r || r.error) { setImportMsg("Googleの許可が完了しませんでした。もう一度押してください。"); return; }
      if (!google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE, SCOPE_APPDATA)) {
        setImportMsg("BSメモのデータを読む許可が足りません。もう一度押し、すべての項目にチェックを入れて許可してください。"); return;
      }
      token = { v: r.access_token, exp: Date.now() + (Number(r.expires_in || 3600) - 120) * 1000 };
      await store.set("token", token); await store.set("connected", true);
      runImport();
    },
    error_callback: () => setImportMsg("Googleの画面を開けませんでした。ポップアップが許可されているか確認してください。")
  });
  importClient.requestAccessToken({ prompt: "" });
}
async function runImport() {
  importing = true; setImportMsg("BSメモを探しています…");
  try {
    const files = []; let pt = "";
    do {
      const r = await (await api(`files?spaces=appDataFolder&pageSize=1000&fields=nextPageToken,files(id,name)${pt ? "&pageToken=" + q(pt) : ""}`)).json();
      for (const f of r.files || []) if (/^memo-[A-Za-z0-9_-]{1,40}\.json$/.test(f.name)) files.push(f);
      pt = r.nextPageToken || "";
    } while (pt);
    if (!files.length) { setImportMsg("BSメモのデータが見つかりませんでした。BSメモで同期済みのGoogleアカウントで接続しているか確認してください。"); return; }
    let added = 0, photos = 0, skipped = 0, failed = 0;
    for (let k = 0; k < files.length; k++) {
      setImportMsg(`取り込み中… ${k + 1} / ${files.length}`);
      let m;
      try { m = await (await api(`files/${files[k].id}?alt=media`)).json(); } catch (e) { if (e.status === 401) throw e; failed++; continue; }
      if (!m || typeof m.id !== "string" || m.deleted) { skipped++; continue; }
      const id = "bsm-" + m.id;
      if (byId(id) || S.deleted[id]) { skipped++; continue; } // 取り込み済み、またはThink BSで削除済み
      const body = typeof m.body === "string" ? m.body : "";
      const titleText = typeof m.titleText === "string" ? m.titleText.trim() : "";
      const upd = Number(m.updatedAt) > 0 ? Number(m.updatedAt) : Date.now();
      const dt = okDt(m.dt) ? m.dt : toDt(upd);
      const images = [];
      for (const u of (Array.isArray(m.photos) ? m.photos : []).slice(0, 3)) {
        if (typeof u !== "string" || !/^data:image\/(jpeg|png|webp);base64,/.test(u)) continue;
        const iid = uid(); await store.putImg({ id: iid, data: u }); imgCache.set(iid, u);
        images.push({ id: iid, driveId: null }); photos++;
      }
      ensureFolder(MEMO_FOLDER);
      const idea = {
        id, title: titleText || body.trim().split("\n")[0].slice(0, 30) || "無題のメモ", memo: body, folder: MEMO_FOLDER,
        tags: ["BSメモ"], images, related: [], createdAt: dtDate(dt).getTime(), updatedAt: upd, syncAt: Date.now(), dt
      };
      S.ideas.push(idea); await store.putIdea(idea); added++;
    }
    await saveMeta(); await store.set("bsmemoImportedAt", Date.now()); render();
    const parts = [`${added}件を「メモ」フォルダに取り込みました(写真${photos}枚)。`];
    if (skipped) parts.push(`取り込み済み・削除済みの${skipped}件は飛ばしました。`);
    if (failed) parts.push(`${failed}件は読み込めませんでした。もう一度押すと再挑戦します。`);
    setImportMsg(parts.join(""));
    toast(`BSメモから${added}件を取り込みました`);
    sync();
  } catch (e) {
    if (e.status === 401) setImportMsg("Googleとの接続が切れました。もう一度押してください。");
    else if (e.status === 403) setImportMsg("BSメモのデータを読む許可がありません。もう一度押して許可してください。");
    else setImportMsg("取り込みに失敗しました:" + (e.message || e));
  } finally { importing = false; }
}

/* ---------- 同期の表示 ---------- */
async function setStatus(st, msg) {
  syncState = st; syncMsg = msg || "";
  const last = await store.get("lastSync");
  const text = {
    local: "端末内に保存",
    auth: "Googleに接続",
    syncing: "同期中…",
    ok: "同期済み " + (last ? hm(last) : ""),
    offline: "オフライン",
    error: "同期エラー"
  }[st];
  $("syncBtn").dataset.state = st; $("syncText").textContent = text;
  if (!$("ovSync").hidden) drawSyncDialog();
}
$("syncBtn").onclick = () => {
  if (syncState === "auth" && CFG.clientId) { connect(); return; }
  drawSyncDialog(); $("ovSync").hidden = false;
};
async function drawSyncDialog() {
  const last = await store.get("lastSync"); const folderId = await store.get("folderId");
  const unsent = S.ideas.reduce((n, i) => n + i.images.filter(m => !m.driveId).length, 0);
  const stateText = {
    local: "Googleドライブ連携が設定されていません。データはこの端末の中だけに保存されています。",
    auth: "Googleドライブに接続していません。「Googleに接続」を押してください。",
    syncing: "同期しています…",
    ok: "Googleドライブと同期しています。",
    offline: "オフラインです。電波が戻ると自動で同期します。登録や編集はそのまま続けられます。",
    error: "同期できませんでした。少し待ってから「今すぐ同期」を押してください。"
  }[syncState];
  $("syBody").innerHTML = `<p class="plain">${stateText}</p>
    ${syncState === "error" && syncMsg ? `<p class="hint">詳細:${esc(syncMsg)}</p>` : ""}
    <dl class="kv"><dt>アイデア</dt><dd>${S.ideas.length}件</dd>
      <dt>最後の同期</dt><dd>${last ? fmt(last) + " " + hm(last) : "まだありません"}</dd>
      ${unsent ? `<dt>未送信の画像</dt><dd>${unsent}枚</dd>` : ""}
      <dt>保存先</dt><dd>${folderId ? `<a href="https://drive.google.com/drive/folders/${esc(folderId)}" target="_blank" rel="noopener" style="color:var(--accent)">Googleドライブの「Think BS」フォルダ</a>` : "Googleドライブの「Think BS」フォルダ"}</dd></dl>`;
  if (CFG.clientId) {
    const at = await store.get("bsmemoImportedAt");
    $("syBody").insertAdjacentHTML("beforeend", `<div class="import">
      <p class="section-label">BSメモから引き越し</p>
      <p class="hint">BSメモのメモと写真を、日時はそのままで「メモ」フォルダに取り込みます。何度押しても、同じメモが二重に入ることはありません。初回だけ、Googleで「アプリの設定データ」を読む許可を求められます。</p>
      <p class="hint" id="impMsg">${esc(importMsg || (at ? "前回の取り込み:" + fmt(at) + " " + hm(at) : ""))}</p>
      <button class="btn" type="button" id="impBtn">BSメモから取り込む</button></div>`);
    $("impBtn").onclick = startImport;
  }
  const btns = [];
  if (CFG.clientId) {
    if (tokenValid()) btns.push(`<button class="btn danger" type="button" id="syOff">接続を解除</button><span class="spacer"></span><button class="btn primary" type="button" id="syNow">今すぐ同期</button>`);
    else btns.push(`<span class="spacer"></span><button class="btn primary" type="button" id="syOn">Googleに接続</button>`);
  } else btns.push(`<span class="spacer"></span><button class="btn" type="button" data-close>閉じる</button>`);
  $("syFoot").innerHTML = btns.join("");
  const on = $("syOn"); if (on) on.onclick = () => { $("ovSync").hidden = true; connect(); };
  const now = $("syNow"); if (now) now.onclick = () => sync();
  const off = $("syOff"); if (off) off.onclick = disconnect;
}

/* 画面に戻ったとき・電波が戻ったとき・5分ごとに同期 */
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") sync(); });
window.addEventListener("online", () => sync());
window.addEventListener("offline", () => { if (CFG.clientId) setStatus("offline"); });
setInterval(() => { if (document.visibilityState === "visible") sync(); }, 5 * 60 * 1000);

window.__thinkbs = { mergeData, S, sync }; // テスト用
init();
})();
