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

## Running it locally

Prerequisites: Node 22 and Docker.

```sh
npm ci
npm run db:start
npm run dev
```

Then open http://localhost:3100.

## Tests

With Docker running and the database started (`npm run db:start`), one command runs
everything:

```sh
npm run check
```

It covers:

- ESLint
- TypeScript type check
- Prettier formatting
- Vitest unit tests
- A bundle check that no server-only secret reaches client JavaScript
- pgTAP database tests
- Playwright on desktop and on a 375 px phone viewport

## Configuration

Settings come from environment variables. Copy `.env.example` to `.env` and fill it
in. No secret is stored in this repository.

## Licence

MIT
