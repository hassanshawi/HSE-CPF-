// Emergency Equipment service worker: fast start + read-only offline fallback
const V = "emergency-eq-v8", SHELL = ["/", "/ui.css", "/ui.js", "/declutter.js", "/ca.js", "/ca.css", "/manifest.webmanifest", "/assets/map.jpg", "/icons/icon-192.png", "/icons/logo.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== V).map(x => caches.delete(x)))).then(() => self.clients.claim())); });
const put = (req, res) => { if (res && res.ok) { const c = res.clone(); caches.open(V).then(x => x.put(req, c)); } return res; };
self.addEventListener("fetch", e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== location.origin) return;
  if (u.pathname === "/api/items") { if (r.headers.get("authorization")) return; // never cache signed-in data
    e.respondWith(fetch(r).then(res => put(r, res)).catch(() => caches.match(r))); return; } // always fresh, cached copy if offline
  if (u.pathname.startsWith("/api/")) return;
  if (u.pathname.startsWith("/photos/") || u.pathname.startsWith("/icons/") || u.pathname.startsWith("/assets/")) { e.respondWith(caches.match(r).then(m => m || fetch(r).then(res => put(r, res)))); return; }
  e.respondWith(fetch(r).then(res => put(r, res)).catch(() => caches.match(r).then(m => m || caches.match("/")))); // pages/code: network first
});

// ---- phone notifications (payload-less push: the text is fetched with the saved sign-in token) ----
const tok = () => new Promise(ok => { try { const q = indexedDB.open("hse", 1); q.onupgradeneeded = () => q.result.createObjectStore("kv"); q.onsuccess = () => { const g = q.result.transaction("kv").objectStore("kv").get("token"); g.onsuccess = () => ok(g.result || ""); g.onerror = () => ok(""); }; q.onerror = () => ok(""); } catch (e) { ok(""); } });
self.addEventListener("push", e => e.waitUntil((async () => {
  let t = { title: "Emergency Equipment", body: "You have a new notification", n: 0 };
  try { const k = await tok(); if (k) { const r = await fetch("/api/notifs/latest", { headers: { Authorization: "Bearer " + k } }); if (r.ok) t = await r.json(); } } catch (x) { }
  await self.registration.showNotification(t.title, { body: t.body, icon: "/icons/icon-192.png", badge: "/icons/favicon-48.png", tag: "hse-" + (t.n || "x"), renotify: true, data: { url: "/?n=1" } });
})()));
self.addEventListener("notificationclick", e => { e.notification.close(); e.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then(l => { for (const c of l) { c.postMessage({ type: "open-notifs" }); return c.focus(); } return clients.openWindow("/?n=1"); })); });
