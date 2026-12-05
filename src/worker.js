// Emergency Equipment (HSE - CPF) – Cloudflare Workers + D1 + KV (photos). Multi-account, corrective actions, push.
import seed from "../seed.json";
const enc = new TextEncoder();
const OIL = new Set("170 843 175 174 832 135 182 111 112 833 114 214 835 172 171 842 841 180 173 164 152 831 840 128".split(" "));
const MAINT_TYPES = new Set(["Windsock"]);
const SPECIAL = { LAB: "lab", WORKSHOP: "workshop", RPP: "rpp", CCR: "ccr", "FIRE STATION": "fire" };
const TEAMS = { oil: "Operation – Oil", gpp: "Operation – GPP", workshop: "Workshop", lab: "Lab", rpp: "RPP", ccr: "CCR", fire: "Firefighting", maint: "Maintenance" };
const owner = i => MAINT_TYPES.has(i.type) ? "maint" : SPECIAL[i.loc] || (OIL.has(i.loc) ? "oil" : "gpp");
const BAD = ["Needs Repair", "Out of Service", "Missing"], NOTGOOD = ["Fair", ...BAD], COND = ["Good", ...NOTGOOD], ACTIVE = ["reported", "open", "submitted"];
const DEFAULT_USERS = [["workshop", "Workshop team", "workshop", "workshop1234"], ["lab", "Lab team", "lab", "lab1234"], ["maintenance", "Maintenance team", "maint", "maintenance1234"], ["operation-oil", "Operation – Oil team", "oil", "oil1234"], ["operation-gpp", "Operation – GPP team", "gpp", "gpp1234"], ["rpp", "RPP team", "rpp", "rpp1234"], ["ccr", "CCR team", "ccr", "ccr1234"], ["firefighting", "Firefighting team", "fire", "fire1234"]];
const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT)",
  "CREATE TABLE IF NOT EXISTS items(n INTEGER PRIMARY KEY, type TEXT, loc TEXT, cond TEXT, last TEXT, comment TEXT, photo TEXT)",
  "CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE, name TEXT, role TEXT, team TEXT, hash TEXT, tv INTEGER DEFAULT 1, active INTEGER DEFAULT 1, created TEXT)",
  "CREATE TABLE IF NOT EXISTS cas(id INTEGER PRIMARY KEY AUTOINCREMENT, n INTEGER, team TEXT, status TEXT, cond TEXT, note TEXT, photo TEXT, fix_note TEXT, fix_photo TEXT, ev TEXT, created TEXT, updated TEXT)",
  "CREATE TABLE IF NOT EXISTS notifs(id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER, ca INTEGER, n INTEGER, text TEXT, created TEXT, read INTEGER DEFAULT 0)",
  "CREATE TABLE IF NOT EXISTS subs(endpoint TEXT PRIMARY KEY, uid INTEGER, p256 TEXT, auth TEXT)",
  "CREATE INDEX IF NOT EXISTS ix_notifs ON notifs(uid, read)",
  "CREATE INDEX IF NOT EXISTS ix_cas ON cas(n, status)",
];
// ---------- helpers ----------
const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const hex = u => [...u].map(b => b.toString(16).padStart(2, "0")).join("");
const rnd = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const sq = v => "'" + String(v ?? "").replace(/'/g, "''") + "'";
const json = (o, c = 200) => new Response(JSON.stringify(o), { status: c, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const E = (m, c = 400) => json({ error: m }, c);
const iso = () => new Date().toISOString(), today = () => new Date(Date.now() + 3 * 36e5).toISOString().slice(0, 10);
const s = (v, n) => String(v ?? "").trim().slice(0, n);
const run = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).run();
const all = async (env, sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results;
const one = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).first();
let READY = null, SECRET = null, VAP = null;
const ensure = env => READY ??= init(env).catch(e => { READY = null; throw e; });
async function bump(env) { await run(env, "UPDATE meta SET v=CAST(v AS INTEGER)+1 WHERE k='ver'"); return +(await one(env, "SELECT v FROM meta WHERE k='ver'")).v; }
// ---------- passwords / tokens ----------
async function pbk(pw, salt, it) { const k = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]); return hex(new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: it }, k, 256))); }
async function mkHash(pw) { const sl = crypto.getRandomValues(new Uint8Array(16)); return `p1$10000$${hex(sl)}$${await pbk(pw, sl, 10000)}`; }
async function chkHash(pw, h) { if (h.startsWith("init:")) return h.slice(5) === pw; const [, it, sl, x] = h.split("$"); return (await pbk(pw, Uint8Array.from(sl.match(/../g).map(b => parseInt(b, 16))), +it)) === x; }
async function sign(str) { const k = await crypto.subtle.importKey("raw", enc.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]); return b64u(await crypto.subtle.sign("HMAC", k, enc.encode(str))); }
const mint = async u => { const p = b64u(enc.encode(JSON.stringify({ u: u.id, tv: u.tv, exp: Date.now() + 30 * 864e5 }))); return p + "." + await sign(p); };
async function authUser(env, req) {
  const [p, sg] = (req.headers.get("authorization") || "").replace(/^Bearer /, "").split(".");
  if (!p || !sg || sg !== await sign(p)) return null;
  try {
    const d = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(p.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0))));
    if (d.exp < Date.now()) return null;
    const u = await one(env, "SELECT * FROM users WHERE id=?", d.u);
    return u && u.active && u.tv === d.tv ? u : null;
  } catch { return null; }
}
const pub = u => u && { id: u.id, username: u.username, name: u.name, role: u.role, team: u.team, teamName: TEAMS[u.team] || "" };
// ---------- init / migration ----------
async function init(env) {
  await env.DB.batch(SCHEMA.map(x => env.DB.prepare(x)));
  const r = await run(env, "INSERT OR IGNORE INTO meta(k,v) VALUES('init','1')");
  if (r.meta.changes) {
    const old = await env.REG.get("db", "json");
    const items = (old && old.items) || seed, ver = (old && old.ver) || 1, now = iso();
    const st = [];
    st.push(`INSERT OR REPLACE INTO items(n,type,loc,cond,last,comment,photo) VALUES ${items.map(i => `(${+i.n},${sq(i.type)},${sq(String(i.loc || "").toUpperCase())},${sq(COND.includes(i.cond) ? i.cond : "Good")},${sq(i.last)},${sq(i.comment)},${sq(i.photo)})`).join(",")}`);
    st.push(`INSERT OR IGNORE INTO meta(k,v) VALUES('ver',${sq(ver)}),('secret',${sq(rnd(32))})`);
    st.push(`INSERT OR IGNORE INTO users(username,name,role,team,hash,tv,active,created) VALUES ('admin','Administrator','admin','','master',1,1,${sq(now)})`);
    st.push(`INSERT OR IGNORE INTO users(username,name,role,team,hash,tv,active,created) VALUES ${DEFAULT_USERS.map(([u, n, t, p]) => `(${sq(u)},${sq(n)},'team',${sq(t)},${sq("init:" + p)},1,1,${sq(now)})`).join(",")}`);
    const bad = items.filter(i => BAD.includes(i.cond)), by = {};
    if (bad.length) {
      st.push(`INSERT INTO cas(n,team,status,cond,note,ev,created,updated) VALUES ${bad.map(i => { const t = owner({ ...i, loc: String(i.loc || "").toUpperCase() }); by[t] = (by[t] || 0) + 1; return `(${+i.n},${sq(t)},'open',${sq(i.cond)},${sq("Existing condition issue")},${sq(JSON.stringify([{ t: now, by: "system", act: "opened", note: "Existing condition issue" }]))},${sq(now)},${sq(now)})`; }).join(",")}`);
      for (const [t, c] of Object.entries(by)) st.push(`INSERT INTO notifs(uid,ca,n,text,created) SELECT id,0,0,${sq(`${c} corrective action(s) assigned to your team`)},${sq(now)} FROM users WHERE role='team' AND team=${sq(t)}`);
    }
    await env.DB.batch(st.map(x => env.DB.prepare(x)));
  }
  SECRET = (await one(env, "SELECT v FROM meta WHERE k='secret'"))?.v;
  if (!SECRET) throw new Error("not initialised yet");
}
// ---------- push (VAPID, payload-less; the service worker fetches the text) ----------
async function vapid(env) {
  if (VAP) return VAP;
  let row = await one(env, "SELECT v FROM meta WHERE k='vapid'");
  if (!row) {
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const v = JSON.stringify({ priv: await crypto.subtle.exportKey("jwk", kp.privateKey), pub: b64u(await crypto.subtle.exportKey("raw", kp.publicKey)) });
    await run(env, "INSERT OR IGNORE INTO meta(k,v) VALUES('vapid',?)", v); row = await one(env, "SELECT v FROM meta WHERE k='vapid'");
  }
  const d = JSON.parse(row.v);
  return VAP = { pub: d.pub, key: await crypto.subtle.importKey("jwk", d.priv, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]) };
}
async function pushTo(env, origin, endpoints) {
  if (!endpoints.length) return;
  const v = await vapid(env);
  await Promise.all(endpoints.slice(0, 40).map(async ep => {
    try {
      const aud = new URL(ep).origin, h = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" }))), c = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: origin })));
      const sg = b64u(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, v.key, enc.encode(h + "." + c)));
      const r = await fetch(ep, { method: "POST", headers: { Authorization: `vapid t=${h}.${c}.${sg}, k=${v.pub}`, TTL: "86400", Urgency: "high" } });
      if (r.status === 404 || r.status === 410) await run(env, "DELETE FROM subs WHERE endpoint=?", ep);
    } catch { }
  }));
}
// notify a team (or all admins): in-app row for each user + push to their devices
async function notify(env, ctx, origin, who, ca, n, text) {
  const cond = who === "admin" ? "role='admin'" : "role='team' AND team=?", a = who === "admin" ? [] : [who];
  await run(env, `INSERT INTO notifs(uid,ca,n,text,created) SELECT id,?,?,?,? FROM users WHERE active=1 AND ${cond}`, ca, n, text, iso(), ...a);
  const subs = (await all(env, `SELECT s.endpoint FROM subs s JOIN users u ON u.id=s.uid WHERE u.active=1 AND u.${cond.replace("role=", "role=")}`, ...a)).map(x => x.endpoint);
  ctx.waitUntil(pushTo(env, origin, subs));
}
// ---------- corrective-action helpers ----------
const evAdd = (ca, by, act, note, photo) => { const e = JSON.parse(ca.ev || "[]"); e.push({ t: iso(), by, act, note: note || "", photo: photo || "" }); return JSON.stringify(e); };
const fmtCa = c => ({ ...c, ev: JSON.parse(c.ev || "[]") });
const okPhoto = p => typeof p === "string" && /^\/photos\/[\w.\-]+$/.test(p) ? p : "";
function cleanItem(r, old) {
  const n = Number(r.n); if (!Number.isInteger(n) || n < 1) throw new Error("Bad item number");
  const type = s(r.type, 60); if (!type) throw new Error("Equipment type required");
  return { n, type, loc: s(r.loc, 40).toUpperCase(), cond: COND.includes(r.cond) ? r.cond : "Good", last: /^\d{4}-\d{2}-\d{2}/.test(r.last || "") ? r.last.slice(0, 10) : "", comment: s(r.comment, 500), photo: okPhoto(r.photo) || old?.photo || "" };
}
const putItem = (env, it) => run(env, "INSERT INTO items(n,type,loc,cond,last,comment,photo) VALUES(?,?,?,?,?,?,?) ON CONFLICT(n) DO UPDATE SET type=excluded.type,loc=excluded.loc,cond=excluded.cond,last=excluded.last,comment=excluded.comment,photo=excluded.photo", it.n, it.type, it.loc, it.cond, it.last, it.comment, it.photo);
const activeCa = (env, n) => one(env, `SELECT * FROM cas WHERE n=? AND status IN ('reported','open','submitted') ORDER BY id DESC`, n);
const itemTxt = i => `${i.type} #${i.n} (${i.loc || "no location"})`;
async function itemsView(env) { return (await all(env, "SELECT * FROM items ORDER BY n")).map(i => ({ ...i, own: owner(i) })); }
// ---------- main ----------
export default {
  async fetch(req, env, ctx) {
    const u = new URL(req.url), p = u.pathname, origin = u.origin;
    try {
      if (p.startsWith("/photos/")) {
        const r = await env.REG.getWithMetadata("photo:" + p.slice(8), "arrayBuffer");
        return r.value ? new Response(r.value, { headers: { "Content-Type": r.metadata?.ct || "image/jpeg", "Cache-Control": "public, max-age=2592000, immutable" } }) : new Response("Not found", { status: 404 });
      }
      if (!p.startsWith("/api/")) return env.ASSETS ? env.ASSETS.fetch(req) : new Response("Not found", { status: 404 });
      await ensure(env);
      const body = async () => { try { return await req.json(); } catch { return {}; } };
      if (p === "/api/ver") return json({ ver: +(await one(env, "SELECT v FROM meta WHERE k='ver'")).v });
      if (p === "/api/push/key") return json({ key: (await vapid(env)).pub });
      if (p === "/api/login" && req.method === "POST") {
        const { username = "", password = "" } = await body(), un = String(username).trim().toLowerCase(), pw = String(password);
        const row = await one(env, "SELECT * FROM users WHERE username=? AND active=1", un);
        let ok = false;
        if (row) {
          if (row.hash === "master") ok = !!env.ADMIN_PASSWORD && pw === env.ADMIN_PASSWORD;
          else { ok = await chkHash(pw, row.hash); if (ok && row.hash.startsWith("init:")) await run(env, "UPDATE users SET hash=? WHERE id=?", await mkHash(pw), row.id); }
        }
        if (!ok) { await new Promise(r => setTimeout(r, 800)); return E("Wrong username or password", 401); }
        return json({ token: await mint(row), me: pub(row) });
      }
      const me = await authUser(env, req);
      if (p === "/api/items" && req.method === "GET") {
        const ver = +(await one(env, "SELECT v FROM meta WHERE k='ver'")).v, out = { role: me ? me.role : "viewer", me: pub(me), ver, items: await itemsView(env), cas: [], notifs: [], unread: 0, teams: TEAMS };
        if (me) {
          out.cas = (await all(env, me.role === "admin" ? "SELECT * FROM cas ORDER BY (status IN ('reported','open','submitted')) DESC, updated DESC LIMIT 300" : "SELECT * FROM cas WHERE team=? ORDER BY (status IN ('reported','open','submitted')) DESC, updated DESC LIMIT 200", ...(me.role === "admin" ? [] : [me.team]))).map(fmtCa);
          out.notifs = await all(env, "SELECT * FROM notifs WHERE uid=? ORDER BY id DESC LIMIT 60", me.id);
          out.unread = (await one(env, "SELECT COUNT(*) c FROM notifs WHERE uid=? AND read=0", me.id)).c;
        }
        return json(out);
      }
      if (!me) return E("Sign in required", 401);
      // --- anyone signed in
      if (p === "/api/notifs/latest") { const n = await one(env, "SELECT * FROM notifs WHERE uid=? AND read=0 ORDER BY id DESC LIMIT 1", me.id); return json({ title: "Emergency Equipment", body: n ? n.text : "You have a new notification", n: n ? n.id : 0 }); }
      if (p === "/api/notifs/read" && req.method === "POST") { const { all: a, ids = [] } = await body(); if (a) await run(env, "UPDATE notifs SET read=1 WHERE uid=?", me.id); else for (const id of ids.slice(0, 40)) await run(env, "UPDATE notifs SET read=1 WHERE uid=? AND id=?", me.id, +id); return json({ ok: true }); }
      if (p === "/api/push/subscribe") {
        const b = await body();
        if (req.method === "DELETE") { await run(env, "DELETE FROM subs WHERE endpoint=? AND uid=?", s(b.endpoint, 600), me.id); return json({ ok: true }); }
        if (!/^https:\/\//.test(b.endpoint || "")) return E("Bad subscription");
        await run(env, "INSERT INTO subs(endpoint,uid,p256,auth) VALUES(?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET uid=excluded.uid", s(b.endpoint, 600), me.id, s(b.keys?.p256dh, 200), s(b.keys?.auth, 100)); return json({ ok: true });
      }
      if (p === "/api/photo" && req.method === "POST") {
        const { n, dataUrl = "" } = await body(), m = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(dataUrl);
        if (!m || m[2].length > 4e6) return E("Bad or too large image");
        const name = (n ? "p" + String(Number(n)).padStart(3, "0") + "_" : "ca_") + rnd(10) + "." + (m[1] === "jpeg" ? "jpg" : m[1]);
        await env.REG.put("photo:" + name, Uint8Array.from(atob(m[2]), c => c.charCodeAt(0)), { metadata: { ct: "image/" + m[1] } });
        return json({ url: "/photos/" + name });
      }
      // --- team: report / submit
      if (p === "/api/ca/report" && req.method === "POST") {
        if (me.role !== "team") return E("Team accounts only", 403);
        const b = await body(), it = await one(env, "SELECT * FROM items WHERE n=?", +b.n);
        if (!it || owner(it) !== me.team) return E("This equipment is not assigned to your team", 403);
        if (!NOTGOOD.includes(b.cond)) return E("Choose the condition");
        if (await activeCa(env, it.n)) return E("A corrective action is already open for this item", 409);
        const now = iso(), ev = JSON.stringify([{ t: now, by: me.username, act: "reported", note: s(b.note, 500), photo: okPhoto(b.photo) }]);
        const r = await run(env, "INSERT INTO cas(n,team,status,cond,note,photo,ev,created,updated) VALUES(?,?,'reported',?,?,?,?,?,?)", it.n, me.team, b.cond, s(b.note, 500), okPhoto(b.photo), ev, now, now);
        await notify(env, ctx, origin, "admin", r.meta.last_row_id, it.n, `${TEAMS[me.team]} reported: ${itemTxt(it)} – ${b.cond}`);
        return json({ ver: await bump(env) });
      }
      if (p === "/api/ca/submit" && req.method === "POST") {
        const b = await body(), ca = await one(env, "SELECT * FROM cas WHERE id=?", +b.id);
        if (!ca || me.role !== "team" || ca.team !== me.team) return E("Not allowed", 403);
        if (ca.status !== "open") return E("This corrective action is not waiting for a correction", 409);
        const ph = okPhoto(b.photo); if (!ph) return E("Attach the correction photo");
        await run(env, "UPDATE cas SET status='submitted',fix_note=?,fix_photo=?,ev=?,updated=? WHERE id=?", s(b.note, 500), ph, evAdd(ca, me.username, "submitted", s(b.note, 500), ph), iso(), ca.id);
        const it = await one(env, "SELECT * FROM items WHERE n=?", ca.n);
        await notify(env, ctx, origin, "admin", ca.id, ca.n, `${TEAMS[me.team]} submitted a correction: ${itemTxt(it)}`);
        return json({ ver: await bump(env) });
      }
      if (me.role !== "admin") return E("Admin only", 403);
      // --- admin: corrective actions
      if (p === "/api/ca/open" && req.method === "POST") {
        const b = await body(), it = await one(env, "SELECT * FROM items WHERE n=?", +b.n); if (!it) return E("Item not found", 404);
        if (await activeCa(env, it.n)) return E("A corrective action is already open for this item", 409);
        const cond = NOTGOOD.includes(b.cond) ? b.cond : (it.cond === "Good" ? "Needs Repair" : it.cond), now = iso();
        const r = await run(env, "INSERT INTO cas(n,team,status,cond,note,ev,created,updated) VALUES(?,?,'open',?,?,?,?,?)", it.n, owner(it), cond, s(b.note, 500), JSON.stringify([{ t: now, by: me.username, act: "opened", note: s(b.note, 500), photo: "" }]), now, now);
        await run(env, "UPDATE items SET cond=? WHERE n=?", cond, it.n);
        await notify(env, ctx, origin, owner(it), r.meta.last_row_id, it.n, `Corrective action: ${itemTxt(it)} – ${cond}${b.note ? " · " + s(b.note, 120) : ""}`);
        return json({ ver: await bump(env) });
      }
      if (p === "/api/ca/decide" && req.method === "POST") {
        const b = await body(), ca = await one(env, "SELECT * FROM cas WHERE id=?", +b.id); if (!ca) return E("Not found", 404);
        const it = await one(env, "SELECT * FROM items WHERE n=?", ca.n), acc = !!b.accept, note = s(b.note, 500);
        if (!acc && !note) return E("Write the reason for rejecting");
        if (ca.status === "reported") {
          if (acc) { await run(env, "UPDATE cas SET status='open',ev=?,updated=? WHERE id=?", evAdd(ca, me.username, "accepted", note), iso(), ca.id); await run(env, "UPDATE items SET cond=? WHERE n=?", ca.cond, ca.n); await notify(env, ctx, origin, ca.team, ca.id, ca.n, `Accepted – please correct: ${itemTxt(it)} (${ca.cond})`); }
          else { await run(env, "UPDATE cas SET status='declined',ev=?,updated=? WHERE id=?", evAdd(ca, me.username, "declined", note), iso(), ca.id); await notify(env, ctx, origin, ca.team, ca.id, ca.n, `Your report was declined: ${itemTxt(it)} – ${note}`); }
        } else if (ca.status === "submitted") {
          if (acc) { await run(env, "UPDATE cas SET status='closed',ev=?,updated=? WHERE id=?", evAdd(ca, me.username, "closed", note), iso(), ca.id); await run(env, "UPDATE items SET cond='Good',last=? WHERE n=?", today(), ca.n); await notify(env, ctx, origin, ca.team, ca.id, ca.n, `Correction accepted: ${itemTxt(it)} is now Good`); }
          else { await run(env, "UPDATE cas SET status='open',fix_note=NULL,fix_photo=NULL,ev=?,updated=? WHERE id=?", evAdd(ca, me.username, "rejected", note), iso(), ca.id); await notify(env, ctx, origin, ca.team, ca.id, ca.n, `Correction rejected: ${itemTxt(it)} – ${note}`); }
        } else return E("Nothing to decide on this one", 409);
        return json({ ver: await bump(env) });
      }
      // --- admin: items
      if (p === "/api/item" && req.method === "POST") {
        const r = await body(), old = await one(env, "SELECT * FROM items WHERE n=?", Number(r.n)), it = cleanItem(r, old);
        await putItem(env, it);
        const ca = await activeCa(env, it.n);
        if (BAD.includes(it.cond) && !ca) {
          const now = iso(), x = await run(env, "INSERT INTO cas(n,team,status,cond,note,ev,created,updated) VALUES(?,?,'open',?,?,?,?,?)", it.n, owner(it), it.cond, "Condition set by admin", JSON.stringify([{ t: now, by: me.username, act: "opened", note: "Condition set by admin", photo: "" }]), now, now);
          await notify(env, ctx, origin, owner(it), x.meta.last_row_id, it.n, `Corrective action: ${itemTxt(it)} – ${it.cond}`);
        } else if (it.cond === "Good" && ca) await run(env, "UPDATE cas SET status='closed',ev=?,updated=? WHERE id=?", evAdd(ca, me.username, "closed", "Closed by admin edit"), iso(), ca.id);
        return json({ ver: await bump(env) });
      }
      if (p.startsWith("/api/item/") && req.method === "DELETE") { const n = +p.split("/").pop(); await run(env, "DELETE FROM cas WHERE n=?", n); await run(env, "DELETE FROM items WHERE n=?", n); return json({ ver: await bump(env) }); }
      if (p === "/api/import" && req.method === "POST") { const { rows = [] } = await body(); for (const r of rows.slice(0, 300)) { const old = await one(env, "SELECT * FROM items WHERE n=?", Number(r.n)); await putItem(env, cleanItem({ ...r, photo: undefined }, old)); } return json({ ver: await bump(env) }); }
      // --- admin: accounts
      if (p === "/api/users" && req.method === "GET") return json({ users: (await all(env, "SELECT id,username,name,role,team,active,created FROM users ORDER BY role,username")).map(x => ({ ...x, teamName: TEAMS[x.team] || "" })), teams: TEAMS });
      if (p === "/api/users" && req.method === "POST") {
        const b = await body(), un = s(b.username, 30).toLowerCase(), role = b.role === "admin" ? "admin" : "team", pw = String(b.password || "");
        if (!/^[a-z0-9._-]{3,30}$/.test(un)) return E("Username: 3-30 letters/numbers (a-z 0-9 . _ -)"); if (pw.length < 4) return E("Password must be at least 4 characters");
        if (role === "team" && !TEAMS[b.team]) return E("Choose the team");
        try { await run(env, "INSERT INTO users(username,name,role,team,hash,tv,active,created) VALUES(?,?,?,?,?,1,1,?)", un, s(b.name, 60) || un, role, role === "team" ? b.team : "", await mkHash(pw), iso()); } catch { return E("This username already exists", 409); }
        return json({ ver: await bump(env) });
      }
      const m = /^\/api\/users\/(\d+)$/.exec(p);
      if (m) {
        const t = await one(env, "SELECT * FROM users WHERE id=?", +m[1]); if (!t) return E("Not found", 404);
        if (req.method === "DELETE") { if (t.hash === "master" || t.id === me.id) return E("This account cannot be deleted", 403); await run(env, "DELETE FROM subs WHERE uid=?", t.id); await run(env, "DELETE FROM notifs WHERE uid=?", t.id); await run(env, "DELETE FROM users WHERE id=?", t.id); return json({ ver: await bump(env) }); }
        if (req.method === "PATCH") {
          const b = await body(), master = t.hash === "master";
          if (b.password !== undefined && b.password !== "") { if (master) return E("The main admin password is changed from Cloudflare (ADMIN_PASSWORD secret)", 403); if (String(b.password).length < 4) return E("Password must be at least 4 characters"); await run(env, "UPDATE users SET hash=?,tv=tv+1 WHERE id=?", await mkHash(String(b.password)), t.id); }
          if (b.name !== undefined) await run(env, "UPDATE users SET name=? WHERE id=?", s(b.name, 60) || t.username, t.id);
          if (b.team !== undefined && t.role === "team" && TEAMS[b.team]) await run(env, "UPDATE users SET team=? WHERE id=?", b.team, t.id);
          if (b.active !== undefined && !master && t.id !== me.id) await run(env, "UPDATE users SET active=?,tv=tv+1 WHERE id=?", b.active ? 1 : 0, t.id);
          return json({ ver: await bump(env) });
        }
      }
      return E("Not found", 404);
    } catch (e) { return E(e.message || "Server error", 500); }
  },
};
