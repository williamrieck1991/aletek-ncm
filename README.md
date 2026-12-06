# Aletek Non-Conformance Management – iPad, iPhone and PC app

The NCR tool as an app you add to the Home Screen. It works with no signal, keeps everything on the device, and can sync between your devices through Supabase. It is the same tool as the Claude, Teams, desktop and web editions (one source file, `aletek-rca.html`), with this folder adding offline storage, photos, sync, backup, the printable report and the Excel register.

- **Live app:** https://williamrieck92-lgtm.github.io/aletek-ncm/ (once the repo is pushed and Pages is on)
- No login to open the app. Sign-in is only for cloud sync, once per device.
- The AI coach needs Claude, so in this app it shows "AI off (offline app)". Everything else works.

## Install on iPhone or iPad

1. Open the link in **Safari** → Share → **Add to Home Screen** → open it from the icon.
2. The Home Screen app and Safari keep **separate** copies of the records. Use the Home Screen app only.
3. Deleting the icon, or Settings → Safari → Clear History and Website Data, deletes that device's records. Keep sync on or back up.

On a Windows PC, open the link in Edge or Chrome and use **Install app** in the address bar.

## First screen on a new device

- **Start fresh**: enter your name (it goes on sign-offs and the audit log).
- **Using cloud sync on another device?**: sign in to load your records.
- **Restore from a backup file**: pick an `aletek-ncm-backup-….zip`.

## Cloud sync: set-up (once)

The app uses your existing Supabase project (`kelykmqzfajgzfogtkua`, the one the Compliance app uses) with its own table and bucket, so the two apps don't touch each other. The project URL and publishable key are built in (`src/cloud-config.js`); "use a different project" on the sign-in form lets you point at another one. The app never uses the service_role key.

1. Supabase → your project → **SQL Editor** → New query → paste all of [`docs/supabase-setup.sql`](docs/supabase-setup.sql) → **Run**. It should say "Success. No rows returned". It's safe to run again.
2. Check **Authentication → Sign In / Providers → Allow new users to sign up** is **off** (it already should be for Compliance).
3. Your existing Supabase login works for this app too. If you'd rather use a separate one: Authentication → Users → Add user → tick Auto Confirm User.

### First connect: main device first

1. On the device that has your records (or your iPad if none yet): header chip **⤓ Backup** → **Backup and sync** → enter email and password → **Turn on sync**. The chip changes to **☁ Synced**.
2. Each other device: open the app → on the first screen use **Using cloud sync on another device?** → same email and password → **Load my data**.
3. If a device that already has records is connected later, or two devices change records before syncing, you get **"Two copies have changed"**. On the device whose records you trust choose **Keep this device's copy**. **Use the cloud copy** saves a backup .zip of this device first. Copies are never merged.

### How sync behaves

- Syncs on open (waits up to 6 s), about 8 s after a change, when you switch away from the app, when signal comes back, and every 60 s while changes are waiting.
- Header chip: **☁ Synced**, **☁ Syncing…**, **☁ Offline – will sync**, or red **⚠** (sign in again, choose a copy, or a sync problem). Tap it for Backup and sync.
- Photos upload once and are fetched on other devices in the background, or when you open them.
- The cloud keeps the last 10 versions: Backup and sync → **Recovery points…** → **Load this version**.
- Free Supabase projects pause after 7 days without use. The app keeps working and shows a sync problem; restore the project on supabase.com and it carries on.

## Backup

- **Back up now** makes one .zip (database and every photo). On iPhone/iPad it opens a viewer: **Share / save** → Save to Files, OneDrive, email.
- **Restore** replaces everything on the device and asks first. With sync on, it keeps you signed in and the restored data becomes the next cloud version.
- A banner reminds you if there's been no backup or sync for 7 days.

## Photos

- On every NCR and every action: **Take photo** (camera) and **Choose photos** (several at once).
- Stored at up to 2560 px JPEG with the original capture time; iPhone HEIC photos are saved as JPEG.
- Tap a thumbnail to view it full size. Photos can be removed until the NCR is closed.

## Reports

- **Printable report** (Report & PDF tab): Aletek-branded, with photos, in an in-app viewer with **Print / PDF** and **Share / save**.
- **Excel register** (Reports): NCR register and Actions sheets.
- **NCR numbers:** `NCR-<site code>-<year>-<nnn>`, e.g. `NCR-MKY-2026-004`, assigned when an NCR is raised with a site, or with **Assign next number**. Tell me if you use a different format.

## Audit trail and self-verification

- Every create, change and delete is written to an append-only audit log. The database rejects edits or deletes of log rows. View it in Backup and sync → **View audit log** (printable).
- This is a one-person set-up, so you can verify your own corrective actions and approve your own root causes. Each such sign-off is logged as **self_verified: single-user mode**.
- **Note for audits:** an ISO 9001 certification auditor may question effectiveness checks signed off by the person who did the work. Where it matters (customer NCRs, high severity), get a second person to verify, or record why that isn't practical.

## For whoever maintains it

```
npm ci
npm run sync-source   # copy ../aletek-rca.html (the shared tool) into src/app.html
npm test              # storage, audit log and triggers, on node:sqlite and sql.js
npm run build         # → dist/ (static site, relative paths, service worker generated from the real file list)
npm run test:e2e      # Playwright: iPhone 13, iPhone SE, iPad, iPad Pro 11 landscape, PC; offline; two-device sync
                      # against a local Supabase stand-in; backup/restore; update path with a persistent profile
npm run serve         # http://localhost:5180
```

- Pushing to `main` runs the tests, builds and publishes to GitHub Pages (`.github/workflows/pages.yml`). Settings → Pages → Source: **GitHub Actions**.
- To change GitHub Pages settings on an iPhone/iPad, use Safari with **Request Desktop Website**.
- If the app ever sticks on "Starting…", a **Repair and reload** button appears after 12 s. It clears the app's cached files only, never the records.
- Hide features with a flag rather than deleting them.
