/* Think BS:オフラインでも開けるように、アプリ本体を端末に保存する */
const CACHE = "thinkbs-v10";
const ASSETS = ["./", "./index.html", "./style.css", "./app.js", "./config.js", "./manifest.webmanifest",
  "./icon-192.png", "./icon-512.png", "./apple-touch-icon.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
/* Androidの共有メニューから届いた内容を受け取り、アプリに渡す */
function shareDB() {
  return new Promise((res, rej) => { const r = indexedDB.open("thinkbs-share", 1); r.onupgradeneeded = () => r.result.createObjectStore("s"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
async function receiveShare(req) {
  try {
    const f = await req.formData();
    const files = f.getAll("images").filter(x => x && typeof x === "object" && x.size).slice(0, 3);
    const item = { title: f.get("title") || "", text: f.get("text") || "", url: f.get("url") || "", files, at: Date.now() };
    const db = await shareDB();
    await new Promise((res, rej) => { const t = db.transaction("s", "readwrite"); t.objectStore("s").put(item, "last"); t.oncomplete = res; t.onerror = () => rej(t.error); });
  } catch (err) {}
  return Response.redirect(new URL("./?shared=1", self.registration.scope).href, 303);
}
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method === "POST" && new URL(req.url).pathname.endsWith("/share-target")) { e.respondWith(receiveShare(req)); return; }
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // 自分のファイル:まずネットから最新を取り、だめなら保存分を使う
  if (url.origin === location.origin) {
    e.respondWith(fetch(req).then(r => {
      if (r.ok) { const c = r.clone(); caches.open(CACHE).then(ca => ca.put(req, c)); }
      return r;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match("./index.html"))));
    return;
  }
  // 文字フォント:一度取ったら保存分を使う
  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com") {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => {
      const c = r.clone(); caches.open(CACHE).then(ca => ca.put(req, c)); return r;
    })));
  }
  // Googleドライブなどへの通信はそのまま通す
});
