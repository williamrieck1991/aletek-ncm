// End-to-end checks in Chromium (Playwright). Run after `npm run build`:  node test/e2e.mjs
// 1. iPhone 13, iPhone SE, iPad (gen 7), iPad Pro 11 landscape, desktop: set up, raise an NCR with a photo,
//    no sideways scroll, no console errors, report viewer, Excel export.
// 2. Offline reopen.  3. Two devices against a local Supabase stand-in: connect, pull, photo on demand,
//    conflict → keep this device.  4. Backup → restore on a new device.
// 5. Update path: old build + data in a persistent profile, new build served with max-age=600,
//    reopen several times, clear the HTTP cache, reopen: data must be there every time.
import { chromium, devices } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '../scripts/serve.mjs';
import { standin } from '../scripts/standin.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const APP_PORT = 5181, CLOUD_PORT = 5191;
const APP = `http://localhost:${APP_PORT}/`;
const CLOUD_URL = `http://localhost:${CLOUD_PORT}`;
const EMAIL = 'me@example.com', PW = 'secret-pass';

let failures = 0;
const results = [];
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY, 'i') : null; // e.g. ONLY=sync node test/e2e.mjs
async function step(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  const t = Date.now();
  try { await fn(); results.push(`  ok   ${name} (${((Date.now() - t) / 1000).toFixed(1)} s)`); }
  catch (e) { failures++; results.push(`  FAIL ${name}\n       ${String(e && e.stack || e).split('\n').slice(0, 14).join('\n       ')}`); }
  console.log(results[results.length - 1]);
  // on GitHub, failures also become annotations (readable without signing in)
  if (process.env.GITHUB_ACTIONS && results[results.length - 1].startsWith('  FAIL')) console.log('::error title=e2e::' + results[results.length - 1].replace(/\s+/g, ' ').slice(0, 900));
}
const assert = (ok, msg) => { if (!ok) throw new Error(msg); };

if (!fs.existsSync(path.join(DIST, 'index.html'))) { console.error('Run npm run build first.'); process.exit(1); }
const web = await serve(DIST, APP_PORT);
const cloud = await standin(CLOUD_PORT, { [EMAIL]: PW });
const browser = await chromium.launch();

/** A real JPEG made by the browser's own encoder. */
async function makeJpeg() {
  const p = await browser.newPage();
  const b64 = await p.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 1200; c.height = 900;
    const g = c.getContext('2d'); g.fillStyle = '#e30414'; g.fillRect(0, 0, 1200, 900); g.fillStyle = '#fff'; g.font = '120px sans-serif'; g.fillText('weld', 400, 500);
    const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.9));
    const u8 = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (const x of u8) s += String.fromCharCode(x); return btoa(s);
  });
  await p.close();
  return { name: 'weld.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') };
}
const JPEG = await makeJpeg();

function watch(page) {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('response', (r) => { if (r.status() >= 400) errors.push(r.status() + ' ' + r.url()); });
  return errors;
}
async function open(page) {
  await page.goto(APP);
  await page.waitForFunction(() => window.__ncmReady === true, null, { timeout: 15000 });
}
async function startFresh(page, name = 'Test User') {
  await open(page);
  await page.fill('#suName', name);
  await page.click('#suFresh');
  await page.waitForSelector('#ncmChip', { timeout: 15000 });
}
async function raise(page, title, { site = 'MKY Mackay', photo = true } = {}) {
  await page.locator('header [data-act="raise"], [data-act="raise"]').first().click();
  await page.fill('#rqTitle', title);
  await page.fill('#rqSite', site);
  if (photo) await page.setInputFiles('#rqPhotos', JPEG);
  await page.click('#rqSave');
  await page.waitForFunction((t) => document.body.innerText.includes(t), title, { timeout: 15000 });
  await page.waitForTimeout(800); // debounced save
}
/** Open the photo's section if it's collapsed, tap the thumbnail, return the viewer image's src. */
async function showPhoto(page) {
  const sum = page.locator('details:not([open]):has(img[data-act="phView"]) > summary').first();
  if (await sum.count()) await sum.click();
  const t = page.locator('img[data-act="phView"]').first();
  await t.waitFor({ timeout: 10000 });
  await t.click();
  await page.waitForSelector('#ncmViewer img', { timeout: 15000 });
  return page.locator('#ncmViewer img').getAttribute('src');
}
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
async function registerHas(page, text) {
  await page.waitForFunction((t) => document.body.innerText.includes(t), text, { timeout: 15000 });
}
async function chip(page, re, timeout = 20000) {
  await page.waitForFunction((src) => new RegExp(src).test(document.getElementById('ncmChip')?.textContent || ''), re.source, { timeout });
}
async function useStandin(page, prefix) {
  await page.click(`[data-custom="${prefix}"]`);
  await page.fill(`#${prefix}Url`, CLOUD_URL);
  await page.fill(`#${prefix}Key`, 'sb_publishable_test');
  await page.fill(`#${prefix}Email`, EMAIL);
  await page.fill(`#${prefix}Pw`, PW);
}

// ---------- 1. devices ----------
const DEVICES = [
  ['iPhone 13', devices['iPhone 13']],
  ['iPhone SE', devices['iPhone SE']],
  ['iPad (gen 7)', devices['iPad (gen 7)']],
  ['iPad Pro 11 landscape', devices['iPad Pro 11 landscape']],
  ['Windows PC 1366×768', { viewport: { width: 1366, height: 768 } }],
];
for (const [label, dev] of DEVICES) {
  await step(`${label}: set up, raise NCR with photo, report, Excel, no sideways scroll, no console errors`, async () => {
    const { defaultBrowserType, ...opts } = dev;
    const ctx = await browser.newContext({ ...opts, acceptDownloads: true });
    const page = await ctx.newPage();
    const errors = watch(page);
    await open(page);
    assert((await sideways(page)) === 0, 'setup screen scrolls sideways');
    await page.fill('#suName', 'Test User');
    await page.click('#suFresh');
    await page.waitForSelector('#ncmChip');
    assert((await sideways(page)) === 0, `register scrolls sideways by ${await sideways(page)} px`);
    const hdr = await page.evaluate(() => { const h = document.querySelector('header'); return h.scrollWidth - h.clientWidth; });
    assert(hdr === 0, `header overflows by ${hdr} px`);
    // the New ▾ menu opens fully on screen
    await page.locator('summary', { hasText: 'New' }).first().click();
    await page.waitForFunction(() => document.querySelector('details[open] > .menu')?.style.left); // placed on the toggle event
    const mr = await page.evaluate(() => { const r = document.querySelector('details[open] > .menu').getBoundingClientRect(); return { l: r.left, r: r.right, w: innerWidth }; });
    assert(mr.l >= 0 && mr.r <= mr.w, `New menu off screen: ${Math.round(mr.l)}..${Math.round(mr.r)} of ${mr.w}`);
    await page.locator('summary', { hasText: 'New' }).first().click();
    await raise(page, `Weld undercut ${label}`);
    const no = await page.evaluate(() => document.body.innerText.match(/NCR-MKY-\d{4}-\d{3}/)?.[0]);
    assert(no, 'no NCR-MKY-YYYY-nnn number assigned');
    assert((await sideways(page)) === 0, `NCR view scrolls sideways by ${await sideways(page)} px`);
    // photo thumbnail → in-app viewer with the full image
    const src = await showPhoto(page);
    assert(/^data:image\/jpeg/.test(src), 'viewer did not show the full photo');
    await page.click('#ncmViewer [data-v="close"]');
    // printable report: in-app viewer, photo embedded
    const rep = page.locator('[data-act="htmlRep"]');
    if (!(await rep.count())) await page.locator('[data-tab="rep"]').first().click();
    await page.locator('[data-act="htmlRep"]').first().click();
    await page.waitForSelector('#ncmViewer iframe', { timeout: 15000 });
    const html = await page.locator('#ncmViewer iframe').getAttribute('srcdoc');
    assert(html && html.includes('data:image/jpeg') && html.includes(no), 'report missing the photo or NCR number');
    assert((await sideways(page)) === 0, 'report viewer scrolls sideways');
    await page.click('#ncmViewer [data-v="close"]');
    // photos on an action: camera + library buttons, thumbnail appears
    await page.locator('[data-tab="act"]').first().click();
    await page.locator('main button', { hasText: '+ Add action' }).first().click();
    assert(await page.locator('input[data-photo="d5.actions.0.photos"][capture]').count() === 1, 'no camera button on the action');
    await page.locator('input[data-photo="d5.actions.0.photos"][multiple]').setInputFiles([JPEG, { ...JPEG, name: 'weld2.jpg' }]);
    await page.waitForFunction(() => document.querySelectorAll('.aph img[data-act="phView"]').length === 2, null, { timeout: 15000 });
    assert((await sideways(page)) === 0, 'actions page scrolls sideways');
    // Excel register
    await page.locator('nav button').filter({ hasText: 'Reports' }).first().click();
    const touchDev = !!opts.hasTouch;
    if (touchDev) {
      await page.locator('[data-act="xlsx"]').first().click();
      await page.waitForSelector('#ncmViewer [data-v="share"]', { timeout: 30000 });
      const t = await page.locator('#ncmViewer .ncm-vbar b').textContent();
      assert(/\.xlsx$/.test(t), 'Excel viewer title ' + t);
      await page.click('#ncmViewer [data-v="close"]');
    } else {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.locator('[data-act="xlsx"]').first().click()]);
      assert(/\.xlsx$/.test(dl.suggestedFilename()), 'download ' + dl.suggestedFilename());
    }
    assert((await sideways(page)) === 0, 'reports page scrolls sideways');
    // Backup and sync panel fits
    await page.click('#ncmChip');
    await page.waitForSelector('#ncmPanel');
    assert((await sideways(page)) === 0, 'Backup panel scrolls sideways');
    const small = await page.evaluate(() => matchMedia('(pointer:coarse)').matches ? [...document.querySelectorAll('#ncmPanel button, #ncmChip, header button')].filter((b) => b.offsetParent && b.getBoundingClientRect().height < 43.5).map((b) => b.textContent.trim()) : []);
    assert(!small.length, 'touch targets under 44 px: ' + small.join(', '));
    const fontPx = await page.evaluate(() => matchMedia('(pointer:coarse)').matches ? parseFloat(getComputedStyle(document.querySelector('#ncmPanel input')).fontSize) : 16);
    assert(fontPx >= 16, `input font ${fontPx}px would zoom on iOS`);
    assert(!errors.length, 'console errors: ' + errors.join(' | '));
    await ctx.close();
  });
}

// ---------- 2. offline reopen ----------
await step('offline: reopen with no network after first visit', async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await startFresh(page);
  await raise(page, 'Offline check NCR', { photo: false });
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 10000 });
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForFunction(() => window.__ncmReady === true);
  await registerHas(page, 'Offline check NCR');
  await ctx.close();
});

// ---------- 3. two devices ----------
await step('sync: device A connects, device B loads it, photo fetched on demand, conflict → keep this device', async () => {
  const A = await browser.newContext({ ...devices['iPad (gen 7)'], defaultBrowserType: undefined });
  const B = await browser.newContext({ ...devices['iPhone 13'], defaultBrowserType: undefined });
  const a = await A.newPage(), b = await B.newPage();
  const errA = watch(a);
  await startFresh(a, 'William');
  await raise(a, 'Sync NCR one');
  const AI = await a.evaluate(() => window.ALETEK_AI === true); // the AI_ENABLED flag in src/host.js
  assert((AI ? /AI off: turn on sync/ : /AI off \(offline app\)/).test(await a.locator('#aiState').textContent()), 'AI state before sync');
  await a.click('#ncmChip');
  await a.waitForSelector('#ncmPanel');
  await useStandin(a, 'cp');
  await a.click('#ncmPanel [data-p="connect"]');
  await chip(a, /Synced/);
  await a.click('#ncmPanel [data-close]');

  if (!AI) {
    // switched off: stays off with sync on, and nothing reaches the AI function
    await a.waitForTimeout(500);
    assert((await a.locator('#aiState').textContent()) === 'AI off (offline app)', 'AI should stay off with the flag off');
    assert(!cloud.aiCalls.length, 'AI function was called with AI switched off');
  } else {
  // AI: on as soon as sync is on, through the ncm-ai function (real handler, fake Claude in the stand-in)
  await a.waitForFunction(() => document.getElementById('aiState').textContent === 'AI ready', null, { timeout: 5000 });
  await a.evaluate(() => openCoach());
  await a.fill('#chatIn', 'Is the weld undercut a training gap?');
  await a.locator('#chatSend').click();
  await a.waitForFunction(() => /Stand-in AI reply \(claude-opus-5-5/.test(document.getElementById('coach').innerText), null, { timeout: 20000 });
  assert(cloud.aiCalls.length >= 1 && cloud.aiCalls.at(-1).model === 'claude-opus-5-5', 'AI call did not reach the function');
  // no signal: a clear message, not a hang
  await A.setOffline(true);
  const offErr = await a.evaluate(() => CAP.sample('hello').then(() => 'answered', (e) => e.message));
  await A.setOffline(false);
  assert(/needs signal/.test(offErr), 'offline AI message: ' + offErr);
  await a.evaluate(() => document.getElementById('coachClose')?.click());
  }
  assert(cloud.rows.size === 1 || Object.keys(cloud.rows).length === 1, 'no sync row in the stand-in');
  const photosUp = [...(cloud.objects.keys ? cloud.objects.keys() : Object.keys(cloud.objects))].filter((k) => /\/files\//.test(k));
  assert(photosUp.length === 1, `expected 1 photo uploaded, got ${photosUp.length}`);

  // B: first screen → "Using cloud sync on another device?"
  await open(b);
  await useStandin(b, 'su');
  await b.click('#suCloud');
  await b.waitForSelector('#ncmChip', { timeout: 20000 });
  await registerHas(b, 'Sync NCR one');
  await chip(b, /Synced/);
  assert((await b.locator('#aiState').textContent()) === (AI ? 'AI ready' : 'AI off (offline app)'), 'AI state on a device signed in from the first screen');
  // open the record and view the photo full size (fetched from the cloud on demand)
  await b.locator('main tr', { hasText: 'Sync NCR one' }).first().click();
  assert(/^data:image\/jpeg/.test(await showPhoto(b)), 'B could not show the full photo');
  await b.click('#ncmViewer [data-v="close"]');

  // A edits and syncs; B edits offline → conflict on B
  await raise(a, 'Sync NCR two (from A)', { photo: false });
  await a.evaluate(() => window.__ncm.sync.syncNow());
  await chip(a, /Synced/);
  await B.setOffline(true);
  await b.locator('nav button').filter({ hasText: 'Register' }).first().click();
  await raise(b, 'Sync NCR three (from B, offline)', { photo: false });
  await chip(b, /Offline|waiting/);
  await B.setOffline(false);
  await b.evaluate(() => window.__ncm.sync.syncNow());
  await b.waitForSelector('text=Two copies have changed', { timeout: 20000 });
  await b.click('[data-c="keep"]');
  await chip(b, /Synced/);
  // A has no pending edits, so it takes B's copy (never merged)
  await a.evaluate(() => window.__ncm.sync.syncNow()).catch(() => {}); // the page reloads itself with the new data
  let pulled = false;
  for (let i = 0; i < 30 && !pulled; i++) {
    await a.waitForTimeout(500);
    pulled = await a.evaluate(() => window.__ncmReady === true && document.body.innerText.includes('Sync NCR three (from B, offline)')).catch(() => false);
  }
  assert(pulled, "A never received B's copy");
  const hasTwo = await a.evaluate(() => document.body.innerText.includes('Sync NCR two (from A)'));
  assert(!hasTwo, 'A still shows its own replaced record: copies were merged');
  // recovery points
  const vs = await a.evaluate(() => window.__ncm.sync.listVersions());
  assert(vs.length >= 3, 'expected at least 3 cloud versions, got ' + vs.length);
  assert(!errA.filter((e) => !/Failed to load resource/.test(e)).length, 'A console errors: ' + errA.join(' | '));
  await A.close(); await B.close();
});

// ---------- 4. backup → restore ----------
await step('backup .zip on one device, restore on a new device', async () => {
  const ctx = await browser.newContext({ acceptDownloads: true });
  const page = await ctx.newPage();
  await startFresh(page, 'William');
  await raise(page, 'Backup NCR with photo');
  await page.click('#ncmChip');
  await page.waitForSelector('#ncmPanel');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#ncmPanel [data-p="backup"]')]);
  assert(/\.zip$/.test(dl.suggestedFilename()), 'backup name ' + dl.suggestedFilename());
  const zip = path.join(os.tmpdir(), 'ncm-e2e-' + dl.suggestedFilename());
  await dl.saveAs(zip);
  await ctx.close();

  const ctx2 = await browser.newContext();
  const p2 = await ctx2.newPage();
  await open(p2);
  await p2.setInputFiles('#suFile', zip);
  await p2.waitForSelector('#ncmChip', { timeout: 20000 });
  await registerHas(p2, 'Backup NCR with photo');
  const info = await p2.evaluate(() => window.__ncm.rt.backupInfo());
  assert(info.records === 1 && info.files === 1, `restored ${info.records} record(s), ${info.files} photo(s)`);
  const audit = await p2.evaluate(() => window.__ncm.rt.auditRows(50).map((r) => r.action));
  assert(audit.includes('create'), 'audit log missing after restore: ' + audit.join(','));
  fs.rmSync(zip, { force: true });
  await ctx2.close();
});

await step('restore a record from its JSON backup (from another edition), survives reload', async () => {
  const rec = { id: 'oldcase1', type: '8d', created: '2026-11-12', updated: 1795719626683, meta: { title: 'Restored 8D from Claude', site: 'Bundaberg', status: 'Open', found: '2026-10-14', ncr: '' },
    d0: { facts: [{ type: 'FACT', text: 'Fact one', src: '' }] }, d1: { team: [{ name: 'A', dept: 'Production', role: 'Member' }, { name: 'B', dept: 'Quality & CI', role: 'Member' }] },
    d4: { causes: [{ text: 'Cause 1', cat: 'Process', status: 'Supported' }, { text: 'Cause 2', cat: 'Human', status: 'Eliminated' }], themes: [] },
    d5: { actions: [{ action: 'Act 1', owner: 'Ted', due: '2026-12-01', status: 'Open' }, { action: 'Act 2', owner: 'Will', due: '2027-01-29', status: 'Open' }] },
    log: [{ by: 'X', t: '2026-11-12T18:17:08.115Z', what: '8D investigation started' }] };
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors = watch(page);
  await startFresh(page, 'William');
  await page.evaluate(() => document.getElementById('bImport').click());
  await page.setInputFiles('#impFile', { name: 'Restored_8D.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(rec)) });
  await page.click('#askYes');
  await registerHas(page, 'Restored 8D from Claude');
  await page.waitForTimeout(800);
  await page.reload();
  await page.waitForFunction(() => window.__ncmReady === true, null, { timeout: 15000 });
  const c = await page.evaluate(() => { const c = Store.cases.find((x) => x.id === 'oldcase1'); return c && { site: c.meta.site, team: c.d1.team.length, causes: c.d4.causes.length, acts: c.d5.actions.length, log: c.log.map((e) => e.what) }; });
  assert(c, 'restored record missing after reload');
  assert(c.site === 'BDG Bundaberg (Head Office)', 'site not matched: ' + c.site);
  assert(c.team === 2 && c.causes === 2 && c.acts === 2, 'content changed: ' + JSON.stringify(c));
  assert(c.log[0] === '8D investigation started' && c.log.some((w) => /^Restored from Restored_8D\.json/.test(w)), 'history: ' + c.log.join(' | '));
  assert(!errors.length, 'console errors: ' + errors.join(' | '));
  await ctx.close();
});

// ---------- 5. update path ----------
await step('update: old build + data, new build (max-age=600), reopen ×3, clear HTTP cache, reopen', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ncm-upd-'));
  const oldDir = path.join(tmp, 'old'), newDir = path.join(tmp, 'new'), profile = path.join(tmp, 'profile');
  fs.cpSync(DIST, oldDir, { recursive: true });
  fs.cpSync(DIST, newDir, { recursive: true });
  // the "new" build: a different cache revision and a visible marker
  const swp = path.join(newDir, 'sw.js');
  fs.writeFileSync(swp, fs.readFileSync(swp, 'utf8').replace(/aletek-ncm-r(\d+)-/, (m, n) => `aletek-ncm-r${+n + 1}-`));
  const ip = path.join(newDir, 'index.html');
  fs.writeFileSync(ip, fs.readFileSync(ip, 'utf8').replace('<head>', '<head><meta name="ncm-build" content="new">'));
  web.setDir(oldDir);
  try {
    let ctx = await chromium.launchPersistentContext(profile);
    let page = ctx.pages()[0] || await ctx.newPage();
    await startFresh(page, 'William');
    await raise(page, 'Survives the update');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await ctx.close();

    web.setDir(newDir);
    let sawNew = false;
    for (let i = 1; i <= 3; i++) {
      ctx = await chromium.launchPersistentContext(profile);
      page = ctx.pages()[0] || await ctx.newPage();
      await open(page);
      assert(!(await page.locator('.ncm-setup').count()), `reopen ${i}: first-run screen shown, data lost`);
      await registerHas(page, 'Survives the update');
      sawNew = sawNew || (await page.locator('meta[name="ncm-build"]').count()) > 0;
      await page.waitForTimeout(1500);
      await ctx.close();
    }
    assert(sawNew, 'new build never loaded after 3 reopens');
    ctx = await chromium.launchPersistentContext(profile);
    page = ctx.pages()[0] || await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Network.clearBrowserCache');
    await open(page);
    await registerHas(page, 'Survives the update');
    await ctx.close();
  } finally {
    web.setDir(DIST);
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* Chrome may still hold the profile; it's in the temp folder */ }
  }
});

await browser.close();
web.server.close(); cloud.server.close();
console.log(`\n${results.length - failures}/${results.length} passed`);
process.exit(failures ? 1 : 0);
