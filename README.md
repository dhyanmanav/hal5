# Hack a League 5.0: event platform
**IT Virtuoso · Department of Computer Science and Engineering**

Import the Unstop Excel, give every participant a rotating-QR ID card, scan people at counters, shuffle teams into rooms, and email updates. Runs on **Netlify + MongoDB Atlas + Gmail** (or Brevo/Resend).

## Start here: credentials and settings
Keep `.env` private. Set these values locally and in Netlify:

| Line | What to put |
|---|---|
| `ADMIN_EMAILS` | Your email (and any co-organizer). Only these can open the organizer console |
| `SMTP_USER` | The Gmail address that will send the mails (a club account is best) |
| `SMTP_PASS` | A 16-character Google App Password for that account (section 2) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | Google OAuth web-client credentials and the callback URL (section 3) |

Already done for you: the MongoDB connection, a random login-signing key, event name, club and department, the organizer passcode (built in, stored only as a hash).

## 0. Keep the secrets safe
- `.env` holds your database password and signing key. It is git-ignored: **do not push it to GitHub, and do not share this zip publicly.**
- Use a unique, long random database password in Atlas (*Database Access -> Edit*). Rotate any database or mail credentials that have been pasted into a chat, committed, or shared.
- The organizer passcode is checked on the server only. To change it, add an `ADMIN_PASSCODE` variable in Netlify and it replaces the built-in one.

## 1. What you get
| Who | Page | What it does |
|---|---|---|
| Participant (leader or teammate) | `/` -> `/me.html` | Google sign-in using the verified email on the Unstop import; teammates need their leader's invite code the first time. Email-code/password sign-in remains available as a fallback. |
| Volunteer | `/scan.html` | Camera scanner: choose Entry / Dinner / Snacks / Breakfast / Swag, scan, get a big green or red result with name, team and room. Search fallback without a QR |
| Staff | `/` -> `/scan.html` or `/admin/` | Google sign-in for an authorized staff/admin email, or an emailed 6-digit code |
| Organizer | `/admin/` | **Two locks**: emailed code, then the organizer passcode. Import, searchable table of every column, teams, rooms and shuffle, scans (with undo), email queue, announcements, help inbox, staff, event details, backup, audit log |

The admin console is a separate page with its own separate API (`/api/admin/*`, plus `/api/gate/*` for the passcode). Admin data is refused until both locks are passed, and the passcode check is rate limited (6 tries per 15 minutes per account).

**How participant sign-in works:** Google OAuth verifies the Google account's email, and the server only signs in a participant if that normalized address exactly matches an email in the Unstop import. Members also provide their team's current invite code the first time; the Google subject is then linked to that participant record. Organizer/staff addresses must match `ADMIN_EMAILS` or a staff record. Sessions last 30 days. Email-code/password login is retained as a fallback; passwords are salted and hashed with scrypt.

**How the rotating QR works:** each person has a secret on the server. Their phone receives it once at sign-in and computes `HMAC-SHA256(secret, time/30s)` itself, so 1,300 phones cost no server requests for QR refreshes. At a counter the server recomputes the code (accepting one 30-second window either side). A screenshot expires within about a minute, and a unique database index prevents duplicate scans per person and scan type. The pass requests a screen wake lock where the browser supports it; websites cannot directly set a phone's brightness, so set brightness manually if needed.

## 2. Email: connect Gmail (free, no domain needed)
1. Use a Gmail account for the club (or yours). Open *Google Account -> Security -> 2-Step Verification* and turn it on.
2. Open *Google Account -> Security -> App passwords* (search "app passwords" in the account search box if you cannot find it). Create one named "hackpass". Google shows a 16-character code.
3. Put the Gmail address in `SMTP_USER` and the code (no spaces) in `SMTP_PASS`.
4. Leave `EMAIL_FROM` empty. Mails will show as "Hack a League 5.0 <your address>".

Limits: a free Gmail account can send to about **500 recipients per rolling 24 hours** (Google's current figure; Workspace is 2,000), and going over can block sending for up to a day. The app caps total sends at `MAIL_DAILY_CAP` and reserves `MAIL_OTP_RESERVE` sends for email-code sign-ins; both are enforced across rolling 24-hour periods. Google sign-in avoids sending participant login codes. If all 1,300 participants instead use email-code/password setup, set `MAIL_OTP_RESERVE=340` with `MAIL_DAILY_CAP=400` and spread setup over at least four days; that leaves only 60 daily sends for announcements. Use WhatsApp for event-week updates. Mails sent by hand from the same Gmail count toward Google's own limit but are not visible to the app's counter, so leave a safety margin.

Prefer another provider? Set `EMAIL_PROVIDER=brevo` or `resend`, add `EMAIL_API_KEY` and `EMAIL_FROM`. Resend's free plan needs a domain you own and allows 100/day.

## 3. Test locally, then deploy
```bash
npm install
npm run setup-db        # connects to Atlas, creates indexes and the default scan types
npm test                # automated tests
npx netlify dev         # http://localhost:8888
```
For a first local test without email, temporarily set `EMAIL_PROVIDER=console`: login codes then print in the terminal.
`npm run sample` creates `sample-unstop.xlsx` (300 fake teams) for a dry run.

**Atlas must accept Netlify:** *Atlas -> Network Access -> Add IP Address -> Allow access from anywhere (0.0.0.0/0)*. Netlify has no fixed IP.

**Deploy (automatic updates from GitHub):**
1. Create a private GitHub repo and push this folder. `.env` is ignored automatically; double-check it is not in the repo.
2. Netlify -> *Add new site -> Import an existing project* -> choose the repo. Build settings are already in `netlify.toml`.
3. *Site configuration -> Environment variables*: add the variables from `.env` (Netlify can import a `.env` file there, or add them one by one). Set `GOOGLE_REDIRECT_URI` to your exact Netlify callback URL. Then deploy.
4. Every push to `main` redeploys. The build fails safely, keeping the live version, if a function cannot bundle. GitHub Actions also runs the tests on each push.

### Configure Google sign-in
1. In Google Cloud Console, create an OAuth client ID with application type **Web application**.
2. Add the site origin (for local testing, `http://localhost:8888`) as an authorized JavaScript origin.
3. Add the exact redirect URI `https://YOUR-SITE.netlify.app/api/auth/google/callback` as an authorized redirect URI. For local testing, add `http://localhost:8888/api/auth/google/callback` too.
4. Put the client ID, client secret, and matching redirect URI in `.env` for local work and Netlify's environment variables for deployment: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`. Never commit the client secret. Google sign-in checks the verified email against the imported participant email or the staff/admin allowlist; it does not create unregistered accounts.
5. Add Google OAuth test users in the Cloud Console if the consent screen is still in testing. Admins must still enter the organizer passcode after Google sign-in.

## 4. Netlify limits: read before the event
Netlify's free plan is credit-based. When I checked: **300 credits/month**, **15 credits per production deploy**, 2 credits per 10,000 web requests (page, asset and function requests), 20 credits per GB of bandwidth, 10 credits per GB-hour of function compute. Branch deploys and previews are free; the Personal plan was $9/month with 1,000 credits. Confirm on netlify.com/pricing.

My rough estimate for ~1,300 people is well under 300 credits, **but deploys are the risk**: 20 production deploys would use the whole budget.
- Develop on a `dev` branch; merge to `main` only when ready. **Freeze `main` 48 hours before the event.**
- Check *Usage* before the event. A one-month Personal plan is cheap insurance (I could not confirm exactly what happens when free credits run out, so assume the site could stop).
- The mail worker (every 10 minutes) uses a little compute. Delete `netlify/functions/mail-worker.mjs` if you prefer to press "Send queued now" manually.

## 5. First-run checklist (15 minutes)
1. Configure the required credentials, deploy, open the site, and sign in with the Google account whose email is in `ADMIN_EMAILS`. You land on `/admin/` and enter the organizer passcode.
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
- Security: Google email verification and signed OAuth state, nonce and PKCE; Google email must match the imported roster or staff/admin allowlist; signed HttpOnly cookie sessions; participant password fallback uses salted scrypt hashes; first-time email codes are hashed, expire in 10 minutes and allow 5 attempts; rate limits on logins, scans, help and the passcode; roles enforced on the server for every call; strict security headers in `netlify.toml`; audit log of admin actions. Logging out also removes the locally cached pass.
- A hidden URL is not security: `/admin/` is simply not linked, and the real protection is the two locks.
- You hold personal data (names, emails, phones, colleges): keep the admin list short, do not share backups, delete the database after the event.
- Teammates must provide their leader's current invite code during first-time setup, in addition to verifying their own registered email. The password is then used for later sign-ins, and attempts are rate limited.

## 8. Troubleshooting
| Symptom | Check |
|---|---|
| No login code email | **Mail** tab shows failures. Gmail: App Password wrong or 2-Step Verification off (error 535); daily limit reached; check spam |
| "Server is not configured" | `SESSION_SECRET` or `MONGODB_URI` missing in Netlify variables; redeploy after adding |
| "Database is busy or unreachable" | Atlas Network Access must allow 0.0.0.0/0; cluster paused; special characters in the password must be URL-encoded |
| Admin page says "Enter the passcode" again | The 24-hour admin session ended; enter it again |
| Google sign-in says account is not registered | Use the Google account whose verified email exactly matches the email in the Unstop import; members need the leader's invite code on their first Google sign-in |
| Scanner: "Pass is expired or fake" | The phone's clock is wrong or the page was left offline. Refresh the pass |
| Import skips rows | The report lists each skipped row (bad or duplicate email) |
| Camera will not start | Allow camera permission (HTTPS is provided by Netlify) |

## What was tested here and what was not
`npm test` covers salted password hashing, code rotation and window rules, QR image -> scanner library -> server verification, Excel mapping, room allocation, session tampering/expiry, role separation, the organizer passcode gate, SMTP behavior against a fake server, login-code quota handling, CSRF guard, clean errors without a database, and UI smoke tests in a simulated browser. `npm run check` separately bundles all 7 functions.
**Not tested here** (needs your accounts and devices): your live MongoDB cluster, Gmail itself, a phone camera, a real Netlify deploy. The checklist in section 5 proves each one.

## Layout
```
netlify/functions/   auth, me, staff, admin, admin-gate, health, mail-worker (scheduled)
netlify/lib/         db, session, password, google-oauth, http (router, rate limit), gate, mail (queue, SMTP/Resend/Brevo), alloc, teams
public/              pages, css, js (totp.js and mapper.js are shared by browser and server), vendor libs (no CDN)
scripts/             setup-db, make-sample-xlsx, check-bundle
test/                27 automated tests
```
The bundled `xlsx` (0.18.5) only reads your own export in the admin page; do not upload spreadsheets from strangers there.
