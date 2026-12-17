# Accounts, verification, Google sign-in & onboarding email

Operational guide for the verified-registration / Google / password-reset /
onboarding-email system (migration `0006_add_verified_auth_and_email_system`).

## How it works (one screen)

| Flow | Endpoints | Notes |
|---|---|---|
| Email sign-up | `POST /api/auth/register` → `POST /api/auth/verify-email` (+ `resend-verification`) | No org, user or tokens until the 6-digit code is verified. Code: 10 min, 5 attempts, 60 s resend cooldown, max 5 codes/h, HMAC-stored. Existing emails get an "account exists" notice instead of a code (identical API response). |
| Google | `POST /api/auth/google/nonce` → `POST /api/auth/google` → (new users) `POST /api/auth/google/complete` | ID token verified server-side with `google-auth-library` (signature, iss, aud, exp) + signed single-use nonce. Linked by immutable `sub`. Existing email/password accounts are never auto-linked (`link_required`); link from **Settings → Sign-in & security** (`POST /api/auth/google/link`, authenticated). Google's verified email is accepted for every domain — no emailed code. |
| Password reset | `POST /api/auth/forgot-password` → `POST /api/auth/reset-password` | Neutral response. 256-bit token, SHA-256 stored, 30 min, single use, link built from `APP_URL` with the token in the URL **fragment**. Success bumps `session_version`, clears the refresh token, emails a confirmation. Google-only accounts get sign-in guidance plus an opt-in "set a password" link. |
| Historical accounts | `POST /api/auth/email-verification` (+ `/confirm`) | Still sign in normally; dashboard banner offers code verification. Never enrolled in onboarding email. |
| Onboarding email | queue in `email_jobs`; worker `GET/POST /api/cron/process-emails` | Welcome (sent inline right after verified sign-up, queue as fallback) + one reminder at +24 h evaluated at send time with `loadOnboardingStatus`: skipped when activated, project-personalized when a project exists, generic otherwise. |
| Delivery events | `POST /api/webhooks/resend` | Signature-verified (raw body), deduplicated by webhook id, forward-only status, hard bounce / complaint → suppression + cancel pending onboarding mail. |
| Unsubscribe | page `/unsubscribe?token=…`, `POST /api/email/unsubscribe` | Signed token; GET never changes anything; RFC 8058 one-click via `List-Unsubscribe-Post`. Security email is unaffected. |
| Activity | `POST /api/activity` | Sent by the web app on load/focus + onboarding/editor milestones; updates `last_active_at` (≤ 1 write / 15 min) and daily `active_day` events. Token refresh is **not** activity. |
| Admin report | `GET /api/admin/retention?days=30`, page `/admin/retention` | Platform admins only (`SCENE_ASSET_PLATFORM_ADMIN_EMAILS` + owner role, checked against the DB row). |

Session revocation: tokens carry an `sv` claim. `/api/auth/refresh` refuses
tokens whose `sv` predates a password reset, and `/auth/me`, `/activity`,
admin, linking and email-verification routes reject them immediately. Other
existing data routes are guarded by the Edge middleware, which cannot reach
MySQL, so a pre-reset **access** token stays usable there until it expires
(`JWT_ACCESS_EXPIRES`, 15 min). The web app pings `/activity` on load and on
focus, so revoked browser sessions are signed out promptly.

## Environment variables

See `.env.example`. Server-only (API project): `APP_URL`, `API_PUBLIC_URL`,
`RESEND_API_KEY`, `EMAIL_FROM` (or `RESEND_FROM_EMAIL` + `RESEND_FROM_NAME`),
`EMAIL_REPLY_TO`, `RESEND_WEBHOOK_SECRET`, `EMAIL_VERIFICATION_SECRET`,
`CRON_SECRET`, `GOOGLE_CLIENT_ID`, `ONBOARDING_EMAILS_ENABLED`, optional
`EMAIL_POSTAL_ADDRESS`. Web project: `NEXT_PUBLIC_GOOGLE_CLIENT_ID`.
Development-only: `EMAIL_DELIVERY_MODE`, `EMAIL_DEV_ALLOWED_RECIPIENTS`,
`EMAIL_WORKER_ALLOW_NON_PRODUCTION`.

Generate secrets with `openssl rand -base64 48`.

## Google Cloud Console

1. **APIs & Services → OAuth consent screen** (Google Auth Platform → Branding):
   User type *External*; app name *CabinetFlow*; support email; logo optional;
   **Authorized domains**: your web app's registrable domain; developer contact.
   Scopes: only `openid`, `email`, `profile` (non-sensitive — no review needed).
   Publish the app (*In production*) so non-test users can sign in.
2. **Credentials → Create credentials → OAuth client ID → Web application**.
   - **Authorized JavaScript origins**: the exact web origin(s), e.g.
     `https://app.example.com`, plus `http://localhost` and
     `http://localhost:3000` for local development. Add each Vercel preview
     origin you want to test on (wildcards are not allowed).
   - **Authorized redirect URIs**: none (the popup/callback flow doesn't redirect).
3. Copy the client ID into `GOOGLE_CLIENT_ID` (API) and
   `NEXT_PUBLIC_GOOGLE_CLIENT_ID` (web). No client secret is used.

## Resend

**Domain** (Resend → Domains → Add domain). Using a subdomain such as
`mail.example.com` keeps marketing reputation separate from your root domain.
Add the DNS records Resend shows at your DNS host:
- `TXT resend._domainkey.<domain>` — DKIM
- `MX send.<domain>` → `feedback-smtp.<region>.amazonses.com` (priority 10) — bounce return path
- `TXT send.<domain>` → `v=spf1 include:amazonses.com ~all` — SPF
- Recommended: `TXT _dmarc.<domain>` → `v=DMARC1; p=none; rua=mailto:<you>`
  (tighten to `quarantine` once reports are clean).

Click **Verify** and wait for all records to show *Verified*. In the domain's
settings turn **off open tracking and click tracking** — auth emails must not
be rewritten, and CTA attribution already uses the `?src=` parameter.
`EMAIL_FROM` must use the verified domain. `EMAIL_REPLY_TO` should be a
monitored inbox (founder replies).

**Webhook** (Resend → Webhooks → Add endpoint):
- URL: `https://<api-domain>/api/webhooks/resend`
- Events: `email.sent`, `email.delivered`, `email.delivery_delayed`,
  `email.bounced`, `email.complained`, `email.failed`, `email.suppressed`
  (opened/clicked optional).
- Copy the signing secret (`whsec_…`) into `RESEND_WEBHOOK_SECRET`.

## Scheduling the worker

The worker endpoint requires `Authorization: Bearer $CRON_SECRET`.

- **Vercel** (`apps/api/vercel.json`): ships with a **daily** cron
  (`0 15 * * *`), which Hobby allows. Vercel sends the bearer header
  automatically once `CRON_SECRET` is set on the API project. On **Pro**, change
  the schedule to `*/15 * * * *` for 15-minute processing.
- **Hostinger VPS** (recommended on Hobby): install `scripts/email-cron.sh`
  and run it every 15 minutes (instructions in the script header). Both
  schedulers may run at once — jobs are claimed atomically.

The worker also purges expired pending registrations, codes, reset tokens and
rate-limit buckets (7-day / 2-day retention).

## Local testing

The root `.env` currently points `DATABASE_URL` at production. **Use a
disposable MySQL** (packages/db/MIGRATIONS.md → "local Docker MySQL"), apply
migrations with `npm run --prefix packages/db db:migrate:prod`, then:

```bash
npm run dev                          # web :3000, api :3001
# Emails go to <tmp>/cabinetflow-outbox/*.txt (EMAIL_DELIVERY_MODE=log default)
curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3001/api/cron/process-emails
#   (requires EMAIL_WORKER_ALLOW_NON_PRODUCTION=true — disposable DB only)
npm test --workspace @woodcraft/api  # account/email services (in-memory, no DB/network)
npm test --workspace @woodcraft/shared
```

To send real mail from dev: `EMAIL_DELIVERY_MODE=resend` and
`EMAIL_DEV_ALLOWED_RECIPIENTS=you@example.com` (everything else is refused).

## Production deployment order

1. Take a Hostinger backup; run the read-only pre-flight query in the
   migration header (expect zero rows).
2. Apply the migration from a trusted machine:
   `npm run --prefix packages/db db:migrate:prod`. It is additive; the
   currently deployed code keeps working on the new schema.
3. Configure Resend (domain + webhook) and Google (client ID).
4. Set the Vercel env vars on both projects, with
   `ONBOARDING_EMAILS_ENABLED=false`.
5. Deploy **API, then web immediately after** (the register page and API
   changed together; keep the window short).
6. Smoke-test with your own addresses: email sign-up + code, Google sign-up,
   password reset, unsubscribe link, `/admin/retention`.
7. Start the scheduler (Hostinger cron and/or Vercel cron), then set
   `ONBOARDING_EMAILS_ENABLED=true` and redeploy the API.

## Rollback

- **Code**: Vercel → Deployments → *Promote/Instant Rollback* the previous
  deployment of each project. Remove the Hostinger crontab line.
  Note: accounts created with Google after launch have no password; the old
  code cannot sign them in until the new code is restored (or they set a
  password via reset while the new code is live).
- **Email only**: set `ONBOARDING_EMAILS_ENABLED=false` — scheduled jobs are
  skipped at send time; security email continues.
- **Schema**: leave migration 0006 in place (additive, old code ignores it).
  If it must go, use a compensating forward migration (see the rollback note at
  the bottom of the migration file), or `prisma migrate resolve` for a failed
  apply as described in packages/db/MIGRATIONS.md.
