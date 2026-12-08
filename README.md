# Hack a League 5.0: event platform
**IT Virtuoso · Department of Computer Science and Engineering**

Import the Unstop Excel, give every participant a rotating-QR ID card, scan people at counters, shuffle teams into rooms, and email updates. Runs on **Netlify + MongoDB Atlas + Gmail** (or Brevo/Resend).

## Start here: 3 things only you can fill in
Open the file named `.env` (in this folder; it may be hidden in your file explorer) and fill the lines marked `<== YOU FILL`:

| Line | What to put |
|---|---|
| `ADMIN_EMAILS` | Your email (and any co-organizer). Only these can open the organizer console |
| `SMTP_USER` | The Gmail address that will send the mails (a club account is best) |
| `SMTP_PASS` | A 16-character Google App Password for that account (section 2) |

Already done for you: the MongoDB connection, a random login-signing key, event name, club and department, the organizer passcode (built in, stored only as a hash).

## 0. Keep the secrets safe
- `.env` holds your database password and signing key. It is git-ignored: **do not push it to GitHub, and do not share this zip publicly.**
- The database user and password are the same word (`dhyankumar`). That is easy to guess. After the event (or now), set a long random password in Atlas (*Database Access -> Edit*) and update `MONGODB_URI`.
- The organizer passcode is checked on the server only. To change it, add an `ADMIN_PASSCODE` variable in Netlify and it replaces the built-in one.

## 1. What you get
| Who | Page | What it does |
|---|---|---|
| Team leader | `/` -> `/me.html` | Emailed 6-digit code login. Pass with a QR that changes every 30 s, room, team, invite code, announcements, schedule, amenities, contact buttons, help form |
| Teammate | `/` (Teammate tab) or the leader's invite link | Invite code + the email they registered with. No email is sent, so you avoid 1,000+ login emails |
| Volunteer | `/scan.html` | Camera scanner: choose Entry / Dinner / Snacks / Breakfast / Swag, scan, get a big green or red result with name, team and room. Search fallback without a QR |
| Organizer | `/admin/` | **Two locks**: emailed code, then the organizer passcode. Import, searchable table of every column, teams, rooms and shuffle, scans (with undo), email queue, announcements, help inbox, staff, event details, backup, audit log |

The admin console is a separate page with its own separate API (`/api/admin/*`, plus `/api/gate/*` for the passcode). Admin data is refused until both locks are passed, and the passcode check is rate limited (6 tries per 15 minutes per account).

**How the rotating QR works:** each person has a secret on the server. Their phone receives it once at login and computes `HMAC-SHA256(secret, time/30s)` itself, so 1,300 phones cost no server requests for QR refreshes. At a counter the server recomputes the code (accepting one 30-second window either side). A screenshot dies within a minute, and a unique database index allows one scan per person per type, so double scans are impossible.

## 2. Email: connect Gmail (free, no domain needed)
1. Use a Gmail account for the club (or yours). Open *Google Account -> Security -> 2-Step Verification* and turn it on.
2. Open *Google Account -> Security -> App passwords* (search "app passwords" in the account search box if you cannot find it). Create one named "hackpass". Google shows a 16-character code.
3. Put the Gmail address in `SMTP_USER` and the code (no spaces) in `SMTP_PASS`.
4. Leave `EMAIL_FROM` empty. Mails will show as "Hack a League 5.0 <your address>".

Limits: a free Gmail account can send to about **500 recipients per rolling 24 hours** (Google's current figure; Workspace is 2,000), and going over can block sending for up to a day. That is why `MAIL_DAILY_CAP=400` and 60 are kept free for login codes. About 340 queued emails go out per day, so mailing 300 team leaders fits in one day. The queue never exceeds your cap. Mails you send by hand from the same Gmail count toward the same limit.

Prefer another provider? Set `EMAIL_PROVIDER=brevo` or `resend`, add `EMAIL_API_KEY` and `EMAIL_FROM`. Resend's free plan needs a domain you own and allows 100/day.

## 3. Test locally, then deploy
```bash
npm install
npm run setup-db        # connects to Atlas, creates indexes and the default scan types
npm test                # 24 automated tests
npx netlify dev         # http://localhost:8888
```
For a first local test without email, temporarily set `EMAIL_PROVIDER=console`: login codes then print in the terminal.
`npm run sample` creates `sample-unstop.xlsx` (300 fake teams) for a dry run.

**Atlas must accept Netlify:** *Atlas -> Network Access -> Add IP Address -> Allow access from anywhere (0.0.0.0/0)*. Netlify has no fixed IP.

**Deploy (automatic updates from GitHub):**
1. Create a private GitHub repo and push this folder. `.env` is ignored automatically; double-check it is not in the repo.
2. Netlify -> *Add new site -> Import an existing project* -> choose the repo. Build settings are already in `netlify.toml`.
3. *Site configuration -> Environment variables*: add the variables from `.env` (Netlify can import a `.env` file there, or add them one by one). Fill the 3 blanks first. Then deploy.
4. Every push to `main` redeploys. The build fails safely, keeping the live version, if a function cannot bundle. GitHub Actions also runs the tests on each push.

## 4. Netlify limits: read before the event
Netlify's free plan is credit-based. When I checked: **300 credits/month**, **15 credits per production deploy**, 2 credits per 10,000 web requests (page, asset and function requests), 20 credits per GB of bandwidth, 10 credits per GB-hour of function compute. Branch deploys and previews are free; the Personal plan was $9/month with 1,000 credits. Confirm on netlify.com/pricing.

My rough estimate for ~1,300 people is well under 300 credits, **but deploys are the risk**: 20 production deploys would use the whole budget.
- Develop on a `dev` branch; merge to `main` only when ready. **Freeze `main` 48 hours before the event.**
- Check *Usage* before the event. A one-month Personal plan is cheap insurance (I could not confirm exactly what happens when free credits run out, so assume the site could stop).
- The mail worker (every 10 minutes) uses a little compute. Delete `netlify/functions/mail-worker.mjs` if you prefer to press "Send queued now" manually.

## 5. First-run checklist (15 minutes)
1. Fill the 3 blanks, deploy, open the site. Enter an `ADMIN_EMAILS` address, get the code by email, sign in. You land on `/admin/`, enter the organizer passcode.
2. **Overview** shows "connected" and green ticks. **System** -> check event details, add volunteers.
3. **Import** `sample-unstop.xlsx` (or the real Unstop file). Check the column matching, Preview, Import. Open **People**: search, filter by column, sort, export.
4. **Rooms**: add rooms (for example rooms that take only 3-member teams and rooms that take only 4-member teams), set your college name in the shuffle box, preview, apply.
5. Import one row with your own email as a team leader; sign in with it; open the pass on a phone.
6. On a second phone sign in as a volunteer at `/scan.html`; scan the first phone: green "OK", then "ALREADY USED".
7. **Mail**: send yourself a test, then a real one. **System -> Download backup.**
8. Delete the fake data (or use a fresh database name in `MONGODB_DB`) before importing the real file.

## 6. Event-day runbook
- Before doors: download a backup; export **Teams** to CSV and print it as paper insurance.
- Volunteers open `/scan.html`, choose the mode, scan. A phone hotspot is a good second network.
- No QR on someone's phone: use the search box and tap *Mark* (logged as manual). Wrong scan: **Scans** tab -> Undo.
- Announcements: post in **Announcements** (appears on every pass, optionally emails leaders) and in your WhatsApp channel.

## 7. Scale and safety, honestly
- 1,300 users is small. The heavy parts (QR refresh, page delivery) do not touch the server; the server handles logins, scans and admin work.
- Functions are separate (`auth`, `me`, `staff`, `admin`, `admin-gate`, `health`, `mail-worker`), so a slow import cannot slow the scanner and a bug in one cannot crash the others. This does not lift the account-level Netlify credit limit.
- One cached database connection per warm function, small pools, timeouts, automatic reconnect. Every request is wrapped: users see a short message and reference id, never a stack trace. Atlas free clusters have no automated backups as far as I know, so use **Download backup**.
- Security: signed HttpOnly cookie sessions; login codes are hashed, expire in 10 minutes, 5 tries; rate limits on logins, joins, scans, help and the passcode; a custom-header CSRF guard; roles enforced on the server for every call; the login page never reveals who is registered; strict security headers in `netlify.toml`; audit log of admin actions.
- A hidden URL is not security: `/admin/` is simply not linked, and the real protection is the two locks.
- You hold personal data (names, emails, phones, colleges): keep the admin list short, do not share backups, delete the database after the event.
- Teammates join with invite code + registered email, which is weaker than an emailed code. Mitigations: the leader can regenerate the code, volunteers see name/team/college on every scan, attempts are rate limited.

## 8. Troubleshooting
| Symptom | Check |
|---|---|
| No login code email | **Mail** tab shows failures. Gmail: App Password wrong or 2-Step Verification off (error 535); daily limit reached; check spam |
| "Server is not configured" | `SESSION_SECRET` or `MONGODB_URI` missing in Netlify variables; redeploy after adding |
| "Database is busy or unreachable" | Atlas Network Access must allow 0.0.0.0/0; cluster paused; special characters in the password must be URL-encoded |
| Admin page says "Enter the passcode" again | The 24-hour admin session ended; enter it again |
| Leader cannot sign in | Their email must match the import exactly and they must be the team's leader (a Role column, or the first row of the team) |
| Scanner: "Pass is expired or fake" | The phone's clock is wrong or the page was left offline. Refresh the pass |
| Import skips rows | The report lists each skipped row (bad or duplicate email) |
| Camera will not start | Allow camera permission (HTTPS is provided by Netlify) |

## What was tested here and what was not
`npm test` (24 tests): code rotation and window rules, QR image -> scanner library -> server verification, Excel mapping on a generated 300-team sheet, room allocation (size rules, capacity, repeatable seed), session tampering/expiry, role separation, the organizer passcode gate, a real SMTP conversation against a fake mail server (login, sender, recipient, branding, wrong-password handling), CSRF guard, clean errors without a database, all 7 functions bundling, and the pass page, admin table and passcode screen in a simulated browser.
**Not tested here** (needs your accounts and devices): your live MongoDB cluster, Gmail itself, a phone camera, a real Netlify deploy. The checklist in section 5 proves each one.

## Layout
```
netlify/functions/   auth, me, staff, admin, admin-gate, health, mail-worker (scheduled)
netlify/lib/         db, session, http (router, rate limit), gate, mail (queue, SMTP/Resend/Brevo), alloc, teams
public/              pages, css, js (totp.js and mapper.js are shared by browser and server), vendor libs (no CDN)
scripts/             setup-db, make-sample-xlsx, check-bundle
test/                24 automated tests
```
The bundled `xlsx` (0.18.5) only reads your own export in the admin page; do not upload spreadsheets from strangers there.
