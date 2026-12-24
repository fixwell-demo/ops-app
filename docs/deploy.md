# Connecting the hosted database

The app runs at `https://app.fixwelldemo.com` and says that its database is not connected.
These steps connect it to a hosted Supabase project. Each step says who does it: **browser**
(the owner, in a dashboard), **laptop** (a command in a clone of this repository, signed in
with `gh`) or **server** (a command on the server, as root).

Stripe is optional and comes last: see [Payments](#payments-stripe). Without it the app says
that payments are not connected.

## 1. Create the project (browser)

1. Create an account at <https://supabase.com> and, in it, an organisation on the Free plan.
2. Create a project in an EU region, for example Central EU (Frankfurt).
3. Generate the database password there and keep it in a password manager.
4. Leave the Data API enabled. The migrations set the grants themselves.

## 2. Collect the values (browser)

| Value | Where | Secret |
|---|---|---|
| Project ref | Project Settings > General, "Project ID": 20 lower-case letters | no, kept as one anyway |
| Project URL | `https://<project ref>.supabase.co`, also shown under "Connect" | no |
| Publishable key (`sb_publishable_...`) | Project Settings > API Keys | no |
| Secret key named `default` (`sb_secret_...`) | Project Settings > API Keys. The function uses it; Supabase gives it to the function | yes |
| Secret key for the server | Project Settings > API Keys: create a second secret key, named `server` | yes |
| Database password | chosen in step 1; reset under Database > Settings | yes |
| Access token (`sbp_...`) | <https://supabase.com/dashboard/account/tokens>: generate a token, scoped if offered (see below) | yes |

The legacy `anon` and `service_role` keys are not used.

If the dashboard offers a scoped access token, take one limited to this project: a classic
personal token reaches every project of the account.

## 3. Give the values to GitHub (laptop)

The secrets belong to the environment `production`, which is limited to the `main` branch: a
workflow on another branch gets none of them.

Each command asks for the value. Do not put a value on the command line: it would stay in the
shell history.

```sh
gh secret set SUPABASE_ACCESS_TOKEN --env production
gh secret set SUPABASE_DB_PASSWORD  --env production
gh secret set SUPABASE_PROJECT_REF  --env production
gh secret set INBOUND_HMAC_SECRET   --env production
gh variable set SUPABASE_URL             --env production
gh variable set SUPABASE_PUBLISHABLE_KEY --env production
```

`INBOUND_HMAC_SECRET` is new, for the hosted project only: make it with
`openssl rand -hex 32`, store it in the password manager and paste it at the prompt. GitHub
does not show it again, and whoever sends to the webhook needs the same value.

## 4. Set what the command line cannot (browser)

One setting: **Realtime > Settings**, turn **"Allow public access to channels"** off. The
verification fails while it is on.

Everything else the app depends on is pushed by the workflow from
`deploy/hosted/supabase/config.toml`: self-signup and anonymous sign-ins off, email
confirmations on, manual identity linking off, MFA enrolment off, the phone provider off, the
site and redirect URLs, the auth rate limits (every sign-in and session refresh comes from the
app server's address, hence the high `token_refresh`), the exposed API schemas (`realtime` is
not one) and the S3 protocol off.

## 5. Roll out (laptop)

The workflow runs from `main`. First a dry run, which changes nothing and lists the
migrations and the settings that differ:

```sh
gh workflow run supabase-rollout.yml -f dry_run=true -f seed=true
gh run watch
```

Then for real, with the demo data:

```sh
gh workflow run supabase-rollout.yml -f dry_run=false -f seed=true
gh run watch
```

It pushes the settings, applies the migrations, checks the Realtime policies and the bucket,
sets the function's secrets, deploys the function, uploads the sample files and runs
`scripts/verify-deployment.mjs`. The app is not connected yet, so it warns that the app checks
are left out. The settings go first so that the demo accounts, whose password is published,
never exist while self-signup is as a new project has it.

With `seed=true` the verification also tries to change a demo account (see "The checks that
change a demo account" below).

`seed=true` is for a database without the demo data. If the run failed **after** "Apply the
migrations", the data is there: run it again with `seed=false`. If the sample files are still
missing then, step 7 uploads them.

## 6. Connect the app (server, then laptop)

1. **Server**: add these three names with their values to `/opt/fixwell/ops-app/.env`
   (owner root, mode 600), for example with `sudoedit`:

   ```
   SUPABASE_URL=
   SUPABASE_PUBLISHABLE_KEY=
   SUPABASE_SECRET_KEY=
   ```

   `SUPABASE_SECRET_KEY` is the key named `server`. Only the nightly `reset` service receives
   it; the Compose file blanks it for the web app.

2. **Laptop**: a change to `.env` takes effect at the next deploy. Re-run the `deploy` job of
   the latest run of CI on `main`, in the browser (Actions > CI > the run > `deploy` >
   re-run) or:

   ```sh
   run=$(gh run list --workflow ci.yml --branch main --limit 1 --json databaseId --jq '.[0].databaseId')
   gh run view "$run" --json jobs --jq '.jobs[] | select(.name == "deploy") | .databaseId'
   gh run rerun --job <the number printed>
   ```

   A re-run reuses the earlier result of `migrate`. If `SUPABASE_ROLLOUT_ENABLED` was switched
   on after that run, a re-run of `deploy` alone may be skipped: push a commit instead, or unset
   the variable for the re-run.

## 7. Reset once, then verify

1. **Server**: run the nightly reset now, or wait for 03:00 UTC:

   ```sh
   cd /opt/fixwell/ops-app && sudo docker compose run --rm -T reset
   ```

   It prints one line with `"reset":"ok"`. It also puts the sample files back.

2. **Laptop**: verify everything, the app included. Both values are public.

   ```sh
   npm ci
   read -r SUPABASE_URL          # paste the project URL
   read -r SUPABASE_PUBLISHABLE_KEY
   read -rs INBOUND_HMAC_SECRET  # not shown
   export SUPABASE_URL SUPABASE_PUBLISHABLE_KEY INBOUND_HMAC_SECRET
   APP_URL=https://app.fixwelldemo.com npm run verify:deployment
   ```

   No line says `FAIL` and the exit code is 0. Without `INBOUND_HMAC_SECRET` the signed
   webhook checks are skipped, and the account-change checks are skipped unless asked for.

### The checks that change a demo account

Three checks send the Auth API a new password, email and metadata for a demo technician, and
expect the database to leave the account as it was. The auth service ends every other session
of an account whose password it is sent, so they **sign out everyone using that demo login**.
They run only when asked: `npm run verify:deployment -- --account-changes`, or
`VERIFY_ACCOUNT_CHANGES=1`. The rollout workflow asks on a run with `seed=true` (a fresh
project nobody is using yet); CI does not.

Each passes only if the service accepts the request (200) and nothing changes. The email change
also has the service send a confirmation message: where it cannot (the local stack started by
`npm run stack:start`, or a project without a mail provider for that address), it answers with
an error. That line is then `skip`, the database's protection not having been exercised, as long
as the email is unchanged and the published password still signs in; otherwise it is `FAIL`.

## 8. Keep it in step (laptop)

```sh
gh variable set SUPABASE_ROLLOUT_ENABLED   # type: true
```

This one is a repository variable, not one of the `production` environment. From then on a
merge to `main` applies new migrations and deploys the function before the app is deployed,
and verifies the deployment afterwards. A failed migration stops the deploy.

Settings are not pushed by CI: after a change to `deploy/hosted/supabase/config.toml` or to a
function secret, run the rollout workflow with `dry_run=false` and `seed=false`.

## Payments (Stripe)

For when a Stripe account exists. Test mode only: the app refuses a live key, and the database
refuses a live event.

1. **Browser**: create the account at <https://stripe.com>, stay in test mode (a sandbox) and
   enable Connect for the platform. Copy the test secret key (`sk_test_…`).
2. **Browser**: add **two** webhook endpoints (Workbench > Webhooks), both with the address
   `https://<project ref>.supabase.co/functions/v1/stripe-webhook` and API version
   `2026-12-16.endive`:

   | Events from | Events |
   |---|---|
   | Your account | `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded` |
   | Connected accounts (Connect) | `payout.paid`, `payout.failed`, `payout.canceled` |

   Each endpoint has its own [signing secret](https://docs.stripe.com/connect/webhooks), and
   both are needed: one for the platform's events and one for those of the connected accounts.
   Without the second one no payout is ever confirmed.
3. **Laptop**: give the signing secrets to GitHub and roll out. They become function secrets;
   the web app never has them.

   ```sh
   gh secret set STRIPE_WEBHOOK_SECRET         --env production   # endpoint "Your account"
   gh secret set STRIPE_CONNECT_WEBHOOK_SECRET --env production   # endpoint "Connected accounts"
   gh workflow run supabase-rollout.yml -f dry_run=false -f seed=false
   ```

4. **Server**: add `STRIPE_SECRET_KEY=` with the test key to `/opt/fixwell/ops-app/.env`
   (nothing else of Stripe belongs there: the Compose file blanks the `STRIPE_API_*` settings,
   which are for the mock), then re-run the deploy job as in step 6.
5. **Laptop**: give every subcontractor a test connected account. The nightly reset keeps them.
   With `STRIPE_API_HOST` set, the script refuses any database that is not local.

   ```sh
   export SUPABASE_URL=https://<project ref>.supabase.co
   read -rs SUPABASE_SECRET_KEY   # not shown
   read -rs STRIPE_SECRET_KEY     # not shown
   export SUPABASE_SECRET_KEY STRIPE_SECRET_KEY
   node scripts/stripe-setup.mjs   # not `npm run`, which would read the mock from .env.local
   unset SUPABASE_SECRET_KEY STRIPE_SECRET_KEY
   ```

**Events for the automation project** (`contracts/deposit.paid.json`): set
`AUTOMATION_WEBHOOK_URL` (https) and `OUTBOUND_HMAC_SECRET` (`openssl rand -hex 32`, the same
value at the receiver) as secrets of the environment in the same way, and roll out. With either
missing, events wait in the database. There is no scheduled drain yet: they are sent after a
verified Stripe event, so after a failed delivery the next try waits for the next such event;
after five tries an event is `failed`.

**Trying a payment**: pay with the test card `4000 0000 0000 0077` (international:
`4000 0037 2000 0278`), whose funds Stripe
[adds to the available balance at once](https://docs.stripe.com/testing#available-balance).
With other test cards, **Release payout** answers that the funds are not available on the
subcontractor's balance yet until Stripe has settled them. Neither has been tried here
against a Stripe account.

**Refunds** are made by an operator in Stripe. For a destination charge, create the refund with
`reverse_transfer=true` (takes the money back from the connected account) and
`refund_application_fee=true` (returns the platform's fee):
[issue refunds](https://docs.stripe.com/connect/destination-charges#issue-refunds). A full
refund blocks every later payout in this app. Partial refunds and disputes are out of scope.

**`paid_late`**: the job page says that a payment arrived after its request was closed. Refund
it in the same way. No webhook warning is logged for it.

Removing a GitHub secret does not remove the function's: use `npx supabase secrets unset`.

Without `STRIPE_WEBHOOK_SECRET` the webhook answers 503 and the verification skips its
unsigned-POST check.

## What to check afterwards

- The login page lists the demo logins, and each company sees only its own data
  (`/demo/rls`).
- The next morning: the reset ran at 03:00 UTC (on the server, the reset's log shows
  `"reset":"ok"`).
- Browser: Advisors > Security Advisor, for warnings the local stack does not show.
- A Free project is paused after a week without activity. The nightly reset is that activity;
  if the project is paused all the same, restore it in the dashboard.

## When something goes wrong

**The verification fails.** Each line names the check. A visitor can delete a sample file or a
job that a check uses: run the reset and verify again.

**A bad migration.** Migrations only go forward. Write a new one that undoes the damage (the
head of each migration says how), and merge it. Do not delete or edit a migration that has
been applied: the push then refuses to run.

**A bad release of the app or the function.** Revert the change in a pull request, keeping
applied migration files, and merge it: CI deploys the app image of that commit and, with the
rollout enabled, the function. To put back an earlier app image at once, re-run the `deploy`
job of the earlier run of CI on `main`.

## Rotating secrets

**`INBOUND_HMAC_SECRET`** (laptop): make a new one, `gh secret set INBOUND_HMAC_SECRET --env
production`, run the rollout with `dry_run=false` and `seed=false`, then give it to the
sender. Deliveries signed with the old one are refused from the moment the function has the
new one, so change both close together.

**The server's secret key** (browser, server): create a new secret key, put it in
`/opt/fixwell/ops-app/.env`, re-run the deploy job, then delete the old key.

**The `default` secret key** (browser), only if it has leaked: delete it and at once create a
new one named `default`, then run the rollout workflow and check that the webhook checks
pass. The webhook answers 503 in between and senders deliver again.

**The publishable key**: create a new one; `gh variable set SUPABASE_PUBLISHABLE_KEY --env
production`; put it in the server's `.env`; re-run the deploy job; delete the old one.

**The access token and the database password**: make a new one in the dashboard, set the
GitHub secret again, then revoke the old token.
