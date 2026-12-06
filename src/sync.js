// Ported from the Compliance tool (web/src/local/sync.ts): same engine, own table (ncr_sync_state) and bucket (ncr-sync).
import { gzipSync, gunzipSync } from "fflate";
import { idbGet, idbPut, idbKeys } from "./idb.js";
const BUCKET = "ncr-sync";
const TABLE = "ncr_sync_state";
const KEEP_VERSIONS = 10;
class SyncError extends Error {
  constructor(status2, msg) {
    super(msg);
    this.status = status2;
  }
}
const isOffline = (e) => e instanceof TypeError || e?.name === "AbortError";
let hooks;
let cfg = null;
let session = null;
let meta;
let status = { state: "off", last_sync: null, pending: false };
let running = null;
const deviceName = () => {
  const ua = navigator.userAgent;
  const kind = /iPad/.test(ua) || navigator.maxTouchPoints > 1 && /Macintosh/.test(ua) ? "iPad" : /iPhone/.test(ua) ? "iPhone" : /Windows/.test(ua) ? "Windows PC" : /Mac/.test(ua) ? "Mac" : /Android/.test(ua) ? "Android" : "Device";
  return `${kind} ${Math.random().toString(36).slice(2, 6)}`;
};
function setStatus(s) {
  status = { ...status, ...s, last_sync: meta?.last_sync ?? null, pending: !!meta && meta.seq > meta.pushed_seq };
  window.dispatchEvent(new CustomEvent("sync-status", { detail: status }));
}
const getStatus = () => status;
const enabled = () => !!cfg;
const config = () => cfg;
const deviceLabel = () => meta?.device ?? "";
const saveMeta = () => idbPut("kv", "sync_meta", meta);
async function init(h) {
  hooks = h;
  cfg = await idbGet("kv", "sync_config") ?? null;
  session = await idbGet("kv", "sync_session") ?? null;
  meta = { base: 0, seq: 0, pushed_seq: 0, last_sync: null, device: deviceName(), user_seq: 0, pushed_user_seq: 0, ...await idbGet("kv", "sync_meta") ?? {} };
  setStatus({ state: !cfg ? "off" : !session ? "signed-out" : "idle" });
}
const base = () => cfg.url.replace(/\/+$/, "");
const enc = (p) => p.split("/").map(encodeURIComponent).join("/");
async function call(path, init2 = {}, auth = true) {
  const h = new Headers(init2.headers);
  h.set("apikey", cfg.anonKey);
  if (auth) h.set("Authorization", `Bearer ${await token()}`);
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 3e4);
  try {
    const res = await fetch(base() + path, { ...init2, headers: h, signal: ctl.signal });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      let msg = body;
      try {
        const j = JSON.parse(body);
        msg = j.error_description || j.msg || j.message || j.error || body;
      } catch {
      }
      throw new SyncError(res.status, `${res.status} ${msg}`.trim());
    }
    return res;
  } finally {
    clearTimeout(t);
  }
}
/** POST to a Supabase Edge Function as the signed-in user (used for the AI). Returns the Response. */
async function callFunction(name, body, signal) {
  if (!cfg) throw new SyncError(401, "Not signed in");
  const headers = { apikey: cfg.anonKey, Authorization: `Bearer ${await token()}`, "Content-Type": "application/json" };
  return fetch(`${base()}/functions/v1/${name}`, { method: "POST", headers, body: JSON.stringify(body), signal });
}
async function storeSession(j) {
  session = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: j.expires_at ?? Math.floor(Date.now() / 1e3) + (j.expires_in ?? 3600), user_id: j.user?.id };
  await idbPut("kv", "sync_session", session);
}
async function token() {
  if (!session) throw new SyncError(401, "Not signed in");
  if (session.expires_at - 60 > Date.now() / 1e3) return session.access_token;
  try {
    const r = await call("/auth/v1/token?grant_type=refresh_token", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token: session.refresh_token }) }, false);
    const j = await r.json();
    await storeSession({ ...j, user: j.user ?? { id: session.user_id } });
    return session.access_token;
  } catch (e) {
    if (e instanceof SyncError && (e.status === 400 || e.status === 401)) {
      session = null;
      await idbPut("kv", "sync_session", null);
      setStatus({ state: "signed-out", message: "Sign in again to keep syncing" });
    }
    throw e;
  }
}
async function getRemote() {
  const r = await call(`/rest/v1/${TABLE}?select=version,updated_at,device,db_path`);
  const rows = await r.json();
  return rows[0] ?? null;
}
const upload = (path, data, mime) => call(`/storage/v1/object/${BUCKET}/${enc(path)}`, { method: "POST", headers: { "Content-Type": mime, "x-upsert": "true" }, body: data });
const download = async (path) => new Uint8Array(await (await call(`/storage/v1/object/authenticated/${BUCKET}/${enc(path)}`)).arrayBuffer());
async function listDb() {
  const r = await call(`/storage/v1/object/list/${BUCKET}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prefix: `${session.user_id}/db/`, limit: 1e3, sortBy: { column: "name", order: "desc" } }) });
  return (await r.json()).map((o) => o.name).filter((n) => n.endsWith(".sqlite.gz")).sort().reverse();
}
const remove = (paths) => paths.length ? call(`/storage/v1/object/${BUCKET}`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prefixes: paths }) }) : Promise.resolve();
const filePath = (key) => `${session.user_id}/files/${key}`;
const dbPath = (v) => `${session.user_id}/db/${String(v).padStart(8, "0")}.sqlite.gz`;
async function connect(c, password) {
  cfg = { url: c.url.trim().replace(/\/+$/, ""), anonKey: c.anonKey.trim(), email: c.email.trim() };
  if (!/^https:\/\//.test(cfg.url) && !/^http:\/\/localhost/.test(cfg.url)) throw new Error("The project URL should start with https://");
  try {
    const r = await call("/auth/v1/token?grant_type=password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: cfg.email, password }) }, false);
    await storeSession(await r.json());
  } catch (e) {
    cfg = null;
    if (isOffline(e)) throw new Error("Could not reach Supabase. Check the URL and your connection.");
    throw new Error(e instanceof SyncError && e.status === 400 ? "Email or password not accepted" : e.message);
  }
  await idbPut("kv", "sync_config", cfg);
  meta.base = 0;
  meta.seq = hooks.hasData() ? meta.pushed_seq + 1 : meta.pushed_seq;
  meta.user_seq = hooks.hasData() ? meta.pushed_user_seq + 1 : meta.pushed_user_seq;
  await saveMeta();
  setStatus({ state: "idle", message: void 0 });
  return getRemote();
}
async function disconnect() {
  cfg = null;
  session = null;
  await idbPut("kv", "sync_config", null);
  await idbPut("kv", "sync_session", null);
  meta.base = 0;
  await saveMeta();
  setStatus({ state: "off", message: void 0 });
}
function noteChange(auto = false) {
  if (!meta) return;
  meta.seq++;
  if (!auto) meta.user_seq++;
  saveMeta();
  setStatus({});
  if (cfg) schedulePush();
}
let pushTimer = null;
function schedulePush(ms = 8e3) {
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    syncNow().catch(() => {
    });
  }, ms);
}
function syncNow() {
  if (!running) running = run().finally(() => {
    running = null;
  });
  return running;
}
async function run() {
  if (!cfg || !session) return "off";
  if (status.state === "conflict") return "conflict";
  setStatus({ state: "syncing", message: void 0 });
  try {
    const remote = await getRemote();
    const dirty = meta.seq > meta.pushed_seq;
    const userDirty = meta.user_seq > meta.pushed_user_seq;
    if (!remote && meta.base !== 0) {
      meta.base = 0;
      if (hooks.hasData()) {
        meta.seq = Math.max(meta.seq, meta.pushed_seq + 1);
        meta.user_seq = Math.max(meta.user_seq, meta.pushed_user_seq + 1);
      }
    }
    const remoteV = remote?.version ?? 0;
    let out = "current";
    if (remoteV !== meta.base) {
      if (userDirty) {
        setStatus({ state: "conflict", remote });
        return "conflict";
      }
      await pull(remote);
      out = "pulled";
    } else if (dirty) {
      out = await push(remote) ? "pushed" : "conflict";
      if (out === "conflict") return out;
    }
    meta.last_sync = (/* @__PURE__ */ new Date()).toISOString();
    await saveMeta();
    setStatus({ state: "idle", remote });
    if (meta.seq > meta.pushed_seq) schedulePush(2e3);
    return out;
  } catch (e) {
    if (status.state === "signed-out") return "off";
    setStatus(isOffline(e) ? { state: "offline", message: "No connection \u2013 changes will sync later" } : { state: "error", message: e.message });
    throw e;
  }
}
async function pull(remote) {
  const bytes = gunzipSync(await download(remote.db_path));
  await hooks.replaceDb(bytes);
  meta.base = remote.version;
  meta.pushed_seq = meta.seq;
  meta.pushed_user_seq = meta.user_seq;
  await saveMeta();
  fetchMissingFiles().catch(() => {
  });
}
async function push(remote) {
  const seqAtExport = meta.seq;
  const userSeqAtExport = meta.user_seq;
  const bytes = await hooks.exportDb();
  await uploadNewFiles();
  const next = (remote?.version ?? 0) + 1;
  const path = dbPath(next);
  await upload(path, gzipSync(bytes, { level: 6 }), "application/gzip");
  const row = { version: next, updated_at: (/* @__PURE__ */ new Date()).toISOString(), device: meta.device, db_path: path };
  let won;
  if (!remote) {
    try {
      await call(`/rest/v1/${TABLE}`, { method: "POST", headers: { "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify({ user_id: session.user_id, ...row }) });
      won = true;
    } catch (e) {
      if (e instanceof SyncError && e.status === 409) won = false;
      else throw e;
    }
  } else {
    const r = await call(`/rest/v1/${TABLE}?user_id=eq.${session.user_id}&version=eq.${remote.version}`, { method: "PATCH", headers: { "Content-Type": "application/json", Prefer: "return=representation" }, body: JSON.stringify(row) });
    won = (await r.json()).length === 1;
  }
  if (!won) {
    await remove([path]).catch(() => {
    });
    setStatus({ state: "conflict", remote: await getRemote() });
    return false;
  }
  meta.base = next;
  meta.pushed_seq = seqAtExport;
  meta.pushed_user_seq = userSeqAtExport;
  await saveMeta();
  prune().catch(() => {
  });
  return true;
}
async function prune() {
  const names = await listDb();
  await remove(names.slice(KEEP_VERSIONS).map((n) => `${session.user_id}/db/${n}`));
}
async function syncedFiles() {
  return new Set(await idbGet("kv", "sync_files") ?? []);
}
async function uploadNewFiles() {
  const done = await syncedFiles();
  for (const key of await idbKeys("files")) {
    if (done.has(key)) continue;
    const f = await idbGet("files", key);
    if (!f) continue;
    await upload(filePath(key), f.data, f.mime);
    done.add(key);
    await idbPut("kv", "sync_files", [...done]);
  }
}
async function fetchMissingFiles() {
  const have = new Set(await idbKeys("files"));
  const done = await syncedFiles();
  for (const key of hooks.referencedFiles()) {
    if (have.has(key)) continue;
    try {
      await fetchFile(key);
      done.add(key);
    } catch {
    }
  }
  await idbPut("kv", "sync_files", [...done]);
}
async function fetchFile(key) {
  if (!cfg || !session) throw new Error("File not found on this device");
  const data = await download(filePath(key));
  const mime = /\.png$/i.test(key) ? "image/png" : /\.pdf$/i.test(key) ? "application/pdf" : /\.jpe?g$/i.test(key) ? "image/jpeg" : "application/octet-stream";
  await idbPut("files", key, { data, mime });
  return data;
}
async function resolveKeepDevice() {
  const remote = await getRemote();
  meta.base = remote?.version ?? 0;
  if (meta.seq <= meta.pushed_seq) meta.seq = meta.pushed_seq + 1;
  meta.user_seq = Math.max(meta.user_seq, meta.pushed_user_seq + 1);
  await saveMeta();
  setStatus({ state: "idle" });
  return syncNow();
}
async function resolveUseCloud() {
  const remote = await getRemote();
  setStatus({ state: "syncing" });
  if (remote) await pull(remote);
  meta.last_sync = (/* @__PURE__ */ new Date()).toISOString();
  await saveMeta();
  setStatus({ state: "idle", remote });
}
async function listVersions() {
  return (await listDb()).map((n) => ({ version: Number(n.replace(".sqlite.gz", "")), name: n }));
}
async function restoreVersion(version) {
  const bytes = gunzipSync(await download(dbPath(version)));
  await hooks.replaceDb(bytes);
  const remote = await getRemote();
  meta.base = remote?.version ?? 0;
  meta.seq = meta.pushed_seq + 1;
  meta.user_seq = meta.pushed_user_seq + 1;
  await saveMeta();
  setStatus({ state: "idle" });
  fetchMissingFiles().catch(() => {
  });
  await syncNow();
}
async function carryOver() {
  const out = {};
  for (const k of ["sync_config", "sync_session"]) out[k] = await idbGet("kv", k);
  out.sync_files = [];
  out.sync_meta = { ...meta, seq: meta.pushed_seq + 1, user_seq: meta.pushed_user_seq + 1 };
  return out;
}
export {
  callFunction,
  carryOver,
  config,
  connect,
  deviceLabel,
  disconnect,
  enabled,
  fetchFile,
  fetchMissingFiles,
  getStatus,
  init,
  listVersions,
  noteChange,
  resolveKeepDevice,
  resolveUseCloud,
  restoreVersion,
  syncNow
};
