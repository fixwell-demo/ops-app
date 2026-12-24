# Fixwell operations app

[![CI](https://github.com/fixwell-demo/ops-app/actions/workflows/ci.yml/badge.svg)](https://github.com/fixwell-demo/ops-app/actions/workflows/ci.yml)

The back-office app of the fictional Fixwell Home Services: inquiries, jobs, approvals and deposits. Next.js, Supabase, Stripe Connect (test mode).

Part of the **Fixwell demo lab** by Andrei Hurjui. Fixwell is a fictional company
and all data is made up.

## What is in here

- **Next.js** App Router + TypeScript
- **Supabase**: Auth, row-level security per company, Realtime, Edge Functions, Storage
- Database tests in **pgTAP** that prove tenants cannot read each other's data
- **Stripe Connect** in test mode: customer deposit, payout to the subcontractor
- An approval queue for AI-drafted replies

## Demonstrated features

| Feature | Status |
|---|---|
| Row-level security per tenant, proven by pgTAP tests | planned |
| Live job board on Supabase Realtime | planned |
| Edge Functions for signed webhooks | planned |
| Supabase Auth with roles, and Storage with signed links | planned |
| Next.js App Router application on Supabase | planned |
| Stripe Connect in test mode: deposit, hold and payout | planned |
| Approval queue for AI-drafted customer replies | planned |

`showcase.yml` lists each feature with its live address, how to try it, and where
its source and tests are.

## Tenancy and row-level security

The tenant is the company. Every table carries a `company_id`, has row-level security
enabled, and is reachable only through explicit grants: nothing is granted to `anon`.
What a signed-in user can read or change comes from their row in `memberships` and its
role (`admin`, `manager`, `dispatcher`, `technician`), never from data the user can edit.

| Table | Read | Create | Change | Delete |
|---|---|---|---|---|
| `companies` | members | nobody | admin | nobody |
| `memberships` | members | server side only | admin (role and display name) | admin |
| `inquiries` | admin, manager, dispatcher | admin, manager, dispatcher | admin, manager, dispatcher | admin, manager |
| `jobs` | admin, manager, dispatcher; a technician only the jobs assigned to them | admin, manager, dispatcher | admin, manager, dispatcher; a technician only notes and the next status (assigned, in progress, done) of their own jobs | admin, manager |

The schema and policies are in `supabase/migrations/`. The pgTAP tests in
`supabase/tests/` exercise every cell of this table for every role, from both
companies, and check that a row cannot be moved or linked across companies, and that a
company cannot lose its last admin. The seed (`supabase/seed.sql`, which calls
`private.seed_demo()`) creates two fictional companies with demo users and data. The demo accounts share a published password, so a
trigger keeps their password, email and metadata as seeded whatever is sent to the Auth API.

`/demo/rls` lets anyone check this without signing in: the server signs in as each demo
manager, on a session of its own that the visitor's cookies play no part in, and the
database counts under that manager's row-level security what the manager can read of its
own company and of the other one. The result is cached for a minute.

## Signing in

The login page lists the demo accounts of two fictional companies, Fixwell Home Services
and Harbourline Property Care: a manager, a dispatcher and two technicians each. One
click signs in; the password is the same for all of them and is shown on the page.
Each company's admin account exists in the data but cannot be signed in to.

| Role | Inquiries | Jobs |
|---|---|---|
| Manager | read, create, change, delete | read, create, change, assign, delete |
| Dispatcher | read, create, change | read, create, change, assign |
| Technician | none | their own jobs: notes and the next status |

The screens offer what the role allows, every server action checks the role again on the
server, and row-level security enforces the same rules in the database. Sign-in is rate
limited per visitor, and the session is verified on every request before a protected
page is rendered.

## Live job board

`/board` shows the company's jobs by status and changes on its own when anyone in the company creates, changes or deletes a job.

- A database trigger sends a signal (job id, operation and status, never the row) on the private Realtime channel `company:<id>:jobs`.
- Only the office roles of that company can listen (admin, manager, dispatcher), enforced by a policy on `realtime.messages`. No client can send.
- On a signal the page has its server-rendered data read again, so what a visitor sees is always what row-level security returns to them.
- Migration: `supabase/migrations/20261224105135_realtime_job_board.sql`. Tests: `supabase/tests/080_realtime_jobs.test.sql` and `e2e/board.spec.ts`.

## Inbound webhook

Another system delivers a new inquiry to the Edge Function `supabase/functions/inbound-inquiry/`: a `POST` of an `inquiry.created` event (`contracts/inquiry.created.json`) with `X-Fixwell-Event`, `X-Fixwell-Delivery`, `X-Fixwell-Timestamp` (unix seconds) and `X-Fixwell-Signature`, which is `sha256=` plus the hex HMAC-SHA256 of `<timestamp>.<raw body>` with a shared secret.

Checks, in order: method, size (32 KiB), signature and timestamp (within 300 seconds) over the raw bytes, then the event header and the schema. Nothing unverified is parsed. A caller refused too often for size or signature gets 429 (best effort, per function instance); a correctly signed delivery is never limited.

| Status | When |
|---|---|
| 202, 200 | accepted; already delivered (same `inquiry_id`) |
| 401, 422 | signature or timestamp refused; event not valid |
| 405, 413, 429 | not `POST`; over 32 KiB; refused too often |
| 409 | the event id was already used by another company: do not retry |
| 503 | database unavailable: deliver again |

The event `id` is the idempotency key: retries and replays create no second inquiry. The delivery log (`inbound_events`, readable by the company's office roles) keeps a masked summary of the sender; function logs hold the delivery id, outcome, status and duration.

To try it locally, run `npm run stack:start` and `npm run env:local`, then:

```sh
node scripts/send-inquiry.mjs --fixture plumbing                       # 202
node scripts/send-inquiry.mjs --fixture plumbing --keep-id --repeat 2  # the second is 200
node scripts/send-inquiry.mjs --fixture plumbing --bad-signature       # 401
node scripts/send-inquiry.mjs --fixture plumbing --stale               # 401
```

## Approval queue

No reply to a customer is queued until a person approves it (`/approvals`).

- Drafts: an inquiry that arrives through the webhook gets one from a sample template; a separate drafting service is to follow. The seed adds some.
- Draft text is untrusted input: length-capped, stored and shown as plain text, never as HTML or a link.
- Admins, managers and dispatchers of the company can read drafts; only admins and managers can edit, approve or reject.
- A draft goes from pending to approved or rejected (a rejection needs a note), once. The decision is kept, and its inquiry can then no longer be deleted.
- An approval is tied to the address the approver saw: if the inquiry's address has changed, it is refused.
- An approved reply is queued in the `outbox` table. The demo has no mail provider and does not send email.
- Migration: `supabase/migrations/20261224121203_reply_drafts.sql`. Tests: `supabase/tests/110_reply_drafts.test.sql` and `e2e/approvals.spec.ts`.

## Job files

Photos and PDFs attached to a job, kept in the private Storage bucket `job-files` under `<company id>/<job id>/<file id>.<ext>`.

- Who can see a job can see its files: office roles of the company and the assigned technician. They can also add files unless the job is cancelled.
- Admins and managers delete any file; an uploader deletes their own while the job is not done.
- Row-level policies on `job_files` and `storage.objects` enforce this, with every call made in the user's own session.
- The app takes JPEG, PNG, WebP and PDF, decided by the file's leading bytes, not its name.
- The type check from the file's bytes runs in the app's upload action. A signed-in user who may attach to a job can also upload through the Storage API directly, where only the declared type and the bucket's limits apply, which is why files are never embedded or served from the app's origin and are always downloaded under a name rebuilt from their type.
- The app asks for links that last 60 seconds. A user who can read a file can also request a link for it through the Storage API with their own token.
- A job with files cannot be deleted until they are removed. A user may have at most three unfinished uploads, and can remove their own even on a done job.
- The app limits each user and address to 10 uploads, 60 links and 30 deletions a minute.
- Limits: 5 MB per file, 10 files per job, 60 per company until the nightly reset.
- Migration: `supabase/migrations/20261224125045_job_files.sql`. Tests: `supabase/tests/120_job_files.test.sql`, `e2e/job-files.spec.ts` and `e2e/job-files-api.spec.ts`.

## Deposits and payouts

A manager asks a customer for a deposit on a job (`/jobs/<id>`). A card payment holds it for a subcontractor; once the job is done the manager releases the payout, less a 10 % fee.

It runs against Stripe's mock server (`stripe-mock`) and locally signed events: no Stripe account is connected and no money moves. Connecting a test account needs its test key on the server, a webhook endpoint for account and for connected-account events with their two signing secrets, and `npm run stripe:setup`: see [docs/deploy.md](docs/deploy.md#payments-stripe).

- No Stripe id comes from an API caller. The server creates every Checkout Session and payout from the stored deposit and stamps the deposit's id into it.
- Events are verified, then matched on that stamp plus account, amount and currency, and are idempotent on the event id. Only they mark a deposit paid or paid out.
- A release is reserved in the database before the payout is created. Before paying, the server asks Stripe whether the charge was refunded, whether this attempt's payout exists already and whether the balance covers it.
- **Cancel** ends the Checkout Session at Stripe, and Stripe's event closes the deposit. When Stripe does not answer, nothing changes. A session lives 24 hours; from 23 hours after the request Stripe is no longer asked, and the database closes the request from 24 hours and 5 minutes.
- A payment that arrives after its request was closed is recorded as `paid_late`: it is never paid out, the job can take a new request, and an operator refunds it.
- Outbound events have no scheduled drain yet: a failed delivery is retried on the next Stripe event, up to five tries.

### Paying in test mode

Once a Stripe test account is connected, pay with `4000 0000 0000 0077` (or `4000 0037 2000 0278`, the international one): Stripe's [testing page](https://docs.stripe.com/testing#available-balance) says these add the funds to the available balance at once. With other test cards the funds stay pending for a while, and **Release payout** answers that they are not available on the subcontractor's balance yet.

### Refunds

There is no refund button: an operator refunds in Stripe. For a destination charge the refund has to [reverse the transfer](https://docs.stripe.com/connect/destination-charges#issue-refunds) and refund the application fee, the API's `reverse_transfer=true` and `refund_application_fee=true`; without them the subcontractor keeps the money and the platform keeps its fee.

- A full refund blocks every later payout of the deposit and frees its job for a new request.
- After a release, a payout already sent is for the operator to recover.
- Partial refunds (ignored) and disputes are out of scope, as is real money.

### Limits and what a demo login can use up

Everyone shares the demo logins, so one visitor's actions are felt by the next, until the nightly reset clears the deposits.

- 5.00 to 500.00 EUR, one deposit in progress per job, 20 requests per company a day. A job with a deposit cannot be deleted.
- Stripe [keeps the answer to an idempotency key](https://docs.stripe.com/api/idempotent_requests), a refusal included, for 24 hours at least. A payout attempt that Stripe refused is answered the same way for about that long.
- A Checkout Session opened shortly before the reset outlives its deposit. A payment on it is then ignored.

- Migration: `supabase/migrations/20261224201601_stripe_deposits.sql`. Function: `supabase/functions/stripe-webhook/`. Tests: `supabase/tests/160_deposits.test.sql`, `e2e/deposit.spec.ts` and `e2e/deposit-api.spec.ts`.

To try it locally, run `npm run dev`, request a deposit as a manager, then send its events (`payout.paid` after releasing):

```sh
npx supabase db query "select id from deposits order by created_at desc limit 1"
npm run send:stripe-event -- --type checkout.session.completed --deposit <id>
```

## Run log

`GET /demo/runs?skill=<slug>` returns the last 50 runs of a feature in the shape of
`contracts/runs.schema.json`: when, what came in, what went out, how long, and `ok` or
`error`. The database logs a run when:

| Skill | A run is |
|---|---|
| `supabase-rls` | an isolation check |
| `supabase-edge-functions` | a webhook delivery, a repeated one included |
| `supabase-realtime` | a job change signalled to the board |
| `supabase-auth-storage` | a file attached to a job |
| `nextjs-supabase-app` | an inquiry created outside the webhook, or a job made from an inquiry |
| `human-approval-queue` | a reply approved or rejected |

- One statement is one run: a change of several rows logs their number.
- At most 20 runs of each skill are logged a minute, so not every action shows up. The newest
  200 of each skill are kept.
- Every string is composed in the database from masked names, enum values, counts and
  sizes, so nothing a person typed is repeated. A name is masked to at most two initials
  (`T*** C***`).
- The isolation check is counted inside the database, as the signed-in manager and under
  that manager's row-level security; the app only shows the numbers. The database logs a
  company's check at most once a minute.
- No API role can read or write the table. It is written by database functions and
  triggers and read through `demo_runs_for`, which the endpoint calls with the publishable
  key and no session.
- A browser on another origin may read it only from the hub (`HUB_ORIGIN`, default
  `https://fixwelldemo.com`): `GET` and `OPTIONS`, without credentials. The app and the
  browser keep an answer for 30 seconds, and an address is limited to 60 requests a minute.
  When the log cannot be read the list is empty and the answer is not cached.

## Nightly reset

`scripts/reset-demo.mjs` puts the demo back to its fixtures, in this order:

1. `reset_demo()` deletes all demo data and users and seeds them again, in one transaction
   with a time limit of its own. A deadlock, a lock not had in time, that time limit or a
   network error is tried again, up to three times;
2. the objects of the `job-files` bucket that have no `job_files` row are removed through the
   Storage API, until the database names none. A file attached meanwhile has its row and stays;
3. the two sample files of each company are uploaded again.

It needs `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY` in the
environment. It prints one line with counts and timings and exits non-zero on any failure,
a missing key included (the line names the variable). Without `SUPABASE_URL` there is no
database to reset: it says so and exits 0. The run log is kept. The server runs it every
night as `docker compose run --rm -T reset`, the only container that is given
`SUPABASE_SECRET_KEY`.

## Limits

Anyone may sign in with the demo logins, so what they can pile up is capped, and all of it
is cleared by the nightly reset.

- A company holds at most 300 inquiries and 300 jobs. After that the forms say so, and the
  webhook answers 503 so that the sender tries again later.
- A job holds at most 10 files and a company 60, each a JPEG, PNG, WebP or PDF of at most
  5 MB.

## Running it locally

Prerequisites: Node 22 and Docker.

```sh
npm ci
npm run stack:start   # local Supabase: database, auth, REST, realtime, storage
npm run env:local     # writes the local settings to .env.local, those for stripe-mock included
npm run stripe:mock:start  # Stripe's mock server, in Docker; stripe:mock:stop ends it
npm run stripe:setup  # test payout accounts for the subcontractors; again after a database reset
npm run seed:files    # uploads two sample job files per company
npm run dev
```

Then open http://localhost:3100. `npx supabase db reset` rebuilds the database and seeds it
(`supabase/seed.sql` calls `private.seed_demo()`), and
`npm run stack:stop` stops the stack.

## Tests

With Docker running, the stack started (`npm run stack:start`, `npm run env:local`) and the
Stripe mock set up (`npm run stripe:mock:start`, `npm run stripe:setup`), one command runs everything:

```sh
npm run check
```

It covers:

- ESLint, the TypeScript type check and Prettier
- Vitest unit tests: input schemas, the permission table, every server action's
  forbidden-role and invalid-input branches, the rate limiter, the request proxy
- A bundle check that no server-only secret reaches client JavaScript, and that the Supabase
  settings are not built into the output
- pgTAP database tests: every row-level security policy for every role, from both companies
- Playwright on desktop and on a 375 px phone viewport: sign-in per role, tenant
  isolation, the inquiry-to-job workflow, session protection, the live job board across two
  sessions and two companies, the approval queue from webhook to decision, job files with
  their type, size and delete rules, a deposit from request to payout; and once over plain
  HTTP, the inbound webhook with bad signatures, replays and concurrent deliveries, the Stripe
  webhook with forged, replayed, mismatching and out-of-order events, and the Storage and
  database APIs with each user's token

## Configuration

Settings come from environment variables. Copy `.env.example` to `.env` and fill it
in. No secret is stored in this repository.

`SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` are read while the app runs, never at build
time, so one image works everywhere. Without them the app still starts: the home page and
`/api/health` work, the login page says the database is not connected, and the other pages
answer 503.

## Deployment

`Dockerfile` builds a self-contained server on port 3000 that runs as an unprivileged user
with a read-only root filesystem (it needs a tmpfs on `/tmp` and `/app/.next/cache`).
`deploy/compose.yml` runs it on the server, where that project's `.env` file holds
`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and, for the nightly reset only,
`SUPABASE_SECRET_KEY` (the web container gets that one empty); the Compose file sets the
rest. A merge to `main` builds the image, pushes it to GHCR and deploys it.

[docs/deploy.md](docs/deploy.md) is the runbook for the hosted Supabase project: the
[rollout workflow](.github/workflows/supabase-rollout.yml), the settings in
`deploy/hosted/`, and what to do when something goes wrong.

`npm run verify:deployment` checks a deployed project from the outside, with the publishable
key and the demo logins only: sign-in rules, grants, tenant isolation, Realtime, Storage, the
webhook, the run log and, with `APP_URL`, the app.

## Licence

MIT
