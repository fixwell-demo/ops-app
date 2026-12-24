// Proves from the outside that a deployed project behaves as this repository says: auth, the Data
// API, tenant isolation, Realtime, Storage, the webhook, the run log and, with APP_URL, the app.
//   SUPABASE_URL=... SUPABASE_PUBLISHABLE_KEY=... npm run verify:deployment
// APP_URL adds the app checks, INBOUND_HMAC_SECRET the signed deliveries to the webhook.
// It uses public values and the published demo logins only, never the secret key.
// One line per check, "ok | FAIL | skip  <name>  <detail>", and exit code 1 if any failed.
// A detail is made of statuses, error codes and counts: no message of a service is printed, since
// it can quote a key, a token or a signed address.
//
// What it writes: a note on one job (put back), an inquiry through the webhook (the nightly reset
// removes it) and rows of the run log. Everything else is an attempt that has to be refused.
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { PASSWORD, PNG, rowFor, SAMPLES } from './seed-job-files.mjs';
import { buildRequest } from './send-inquiry.mjs';

const TIMEOUT_MS = 30_000;
// A first connection to Realtime can take a while.
const REALTIME_MS = 15_000;
// How long one change may take to be signalled, and how many are tried.
const SIGNAL_MS = 4_000;
const SIGNAL_ATTEMPTS = 5;
// Long enough for a broadcast that should not arrive to arrive.
const SILENCE_MS = 3_000;
const HUB_ORIGIN = 'https://fixwelldemo.com';
const BUCKET = 'job-files';

const COMPANY_IDS = {
  fixwell: '11111111-0000-4000-8000-000000000000',
  harbourline: '22222222-0000-4000-8000-000000000000',
};
export const DEMO_ACCOUNTS = Object.keys(COMPANY_IDS).flatMap((company) =>
  ['manager', 'dispatcher', 'tech1', 'tech2'].map((role) => `${company}.${role}`),
);
const ADMIN_ACCOUNTS = Object.keys(COMPANY_IDS).map((company) => `${company}.admin`);
const emailOf = (account) => `${account}@example.com`;

const TABLES = [
  'companies',
  'memberships',
  'inquiries',
  'jobs',
  'reply_drafts',
  'outbox',
  'job_files',
  'inbound_events',
  'demo_runs',
];

export class Failed extends Error {}
export class Skipped extends Error {}

function ensure(condition, detail) {
  if (!condition) throw new Failed(detail);
}

/** @param {'ok' | 'FAIL' | 'skip'} status */
export const formatLine = (status, name, detail = '') =>
  `${status.padEnd(4)}  ${name}  ${detail}`.trimEnd();

export const exitCode = (statuses) => (statuses.includes('FAIL') ? 1 : 0);

/**
 * A second guard behind the rule above: takes out the values given to the script and anything
 * shaped like a key or a token.
 *
 * @param {string} line
 * @param {(string | undefined)[]} secrets
 */
export function redact(line, secrets) {
  const known = secrets
    .filter(Boolean)
    .reduce((text, secret) => text.replaceAll(secret, '[hidden]'), line);
  return known
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, '[hidden]')
    .replace(/sb_(publishable|secret)_[\w-]+|sbp_\w+/g, '[hidden]')
    .replace(/([?&]token=)[^&\s]+/g, '$1[hidden]');
}

/** What may be said about an error nobody expected: its kind, never its message. */
const kindOf = (error) => {
  const code = error?.cause?.code ?? error?.code;
  return [error?.name ?? 'unknown error', typeof code === 'string' ? code : ''].join(' ').trim();
};

/**
 * Collects the outcome of each check. A check returns its detail, or throws `Failed`, `Skipped`
 * or anything else, which counts as a failure.
 */
export function createReport(print, secrets = []) {
  const statuses = [];
  const add = (status, name, detail) => {
    statuses.push(status);
    print(redact(formatLine(status, name, detail), secrets));
  };
  return {
    statuses,
    async check(name, work) {
      try {
        add('ok', name, await work());
      } catch (error) {
        if (error instanceof Skipped) add('skip', name, error.message);
        else if (error instanceof Failed) add('FAIL', name, error.message);
        else add('FAIL', name, kindOf(error));
      }
    },
  };
}

/**
 * The part of JSON Schema that contracts/runs.schema.json uses. Returns where a value does not
 * fit, never the value itself.
 *
 * @returns {string[]}
 */
export function schemaErrors(schema, value, at = '$') {
  const types = {
    object: (v) => typeof v === 'object' && v !== null && !Array.isArray(v),
    array: Array.isArray,
    string: (v) => typeof v === 'string',
    integer: Number.isInteger,
  };
  if (schema.type && !types[schema.type]?.(value)) return [`${at} type`];
  const broken = [
    ['enum', schema.enum && !schema.enum.includes(value)],
    ['maxLength', schema.maxLength !== undefined && value.length > schema.maxLength],
    ['pattern', schema.pattern && !new RegExp(schema.pattern).test(value)],
    ['minimum', schema.minimum !== undefined && value < schema.minimum],
    ['maximum', schema.maximum !== undefined && value > schema.maximum],
    ['maxItems', schema.maxItems !== undefined && value.length > schema.maxItems],
  ].flatMap(([rule, isBroken]) => (isBroken ? [`${at} ${rule}`] : []));
  const missing = (schema.required ?? [])
    .filter((name) => !(name in value))
    .map((name) => `${at}.${name} missing`);
  const properties = Object.entries(schema.properties ?? {}).flatMap(([name, child]) =>
    name in value ? schemaErrors(child, value[name], `${at}.${name}`) : [],
  );
  const items = schema.items
    ? value.flatMap((item, i) => schemaErrors(schema.items, item, `${at}[${i}]`))
    : [];
  return [...broken, ...missing, ...properties, ...items];
}

const isLocal = (url) => ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname);

const timedFetch = (input, init = {}) =>
  fetch(input, { ...init, signal: init.signal ?? AbortSignal.timeout(TIMEOUT_MS) });

/** The clients of one run: anonymous, and one signed-in session per demo account. */
function createContext(env) {
  const url = env.SUPABASE_URL.replace(/\/+$/, '');
  const key = env.SUPABASE_PUBLISHABLE_KEY;
  const clients = [];
  const newClient = () => {
    const client = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: timedFetch },
    });
    clients.push(client);
    return client;
  };
  const sessions = new Map();

  async function signIn(account) {
    const client = newClient();
    const { data, error } = await client.auth.signInWithPassword({
      email: emailOf(account),
      password: PASSWORD,
    });
    ensure(!error, `sign-in of ${account}: ${error?.code ?? error?.status}`);
    return { client, userId: data.user.id, token: data.session.access_token };
  }

  return {
    url,
    key,
    newClient,
    anon: newClient(),
    signIn,
    session(account) {
      if (!sessions.has(account)) sessions.set(account, signIn(account));
      return sessions.get(account);
    },
    async close() {
      // This session only: the default would sign out every visitor using the same login.
      await Promise.allSettled(
        clients.map(async (client) => {
          await client.removeAllChannels();
          await client.auth.signOut({ scope: 'local' });
        }),
      );
    },
  };
}

/** The rows of a query that has to succeed. */
async function rowsOf(query, what) {
  const { data, error, status } = await query;
  ensure(!error, `${what}: ${error?.code || status}`);
  return data;
}

async function authChecks({ check }, context) {
  for (const account of DEMO_ACCOUNTS) {
    await check(`auth: demo login ${account}`, async () => {
      await context.session(account);
      return 'signed in';
    });
  }

  for (const account of ADMIN_ACCOUNTS) {
    await check(`auth: admin login ${account} refused`, async () => {
      const { error } = await context
        .newClient()
        .auth.signInWithPassword({ email: emailOf(account), password: PASSWORD });
      ensure(error, 'it signed in');
      ensure(error.code === 'invalid_credentials', `not the refusal expected: ${error.code}`);
      return error.code;
    });
  }

  await check('auth: self-signup refused', async () => {
    const { error } = await context.newClient().auth.signUp({
      email: `verify-${randomUUID()}@example.com`,
      password: `Aa1-${randomUUID()}`,
    });
    ensure(error, 'an account was created');
    ensure(error.code === 'signup_disabled', `not the refusal expected: ${error.code}`);
    return error.code;
  });

  await check('auth: anonymous sign-in refused', async () => {
    const { error } = await context.newClient().auth.signInAnonymously();
    ensure(error, 'an anonymous session was given');
    ensure(
      error.code === 'anonymous_provider_disabled' || error.code === 'signup_disabled',
      `not the refusal expected: ${error.code}`,
    );
    return error.code;
  });

  await check('auth: a demo account cannot be changed', async () => {
    const account = 'fixwell.tech2';
    const { token } = await context.signIn(account);
    const user = async (method, body) => {
      const response = await timedFetch(`${context.url}/auth/v1/user`, {
        method,
        headers: {
          apikey: context.key,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: body && JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };
    const before = await user('GET');
    ensure(before.status === 200, `reading the user: ${before.status}`);

    const marker = `verify-${randomUUID()}`;
    // Each of these may be accepted or refused: what counts is that nothing changes.
    const answers = [];
    for (const change of [
      { password: marker },
      { data: { verification: marker } },
      { phone: '15550142000' },
      { email: `${marker}@example.com` },
    ]) {
      answers.push((await user('PUT', change)).status);
    }
    // Password and metadata have to reach the database for "unchanged" to mean something. The
    // other two send a message first, which fails where no mail or SMS provider is set up.
    ensure(answers[0] < 500 && answers[1] < 500, `changes answered ${answers.join(' ')}`);

    const after = await user('GET');
    ensure(after.status === 200, `reading the user back: ${after.status}`);
    for (const field of ['email', 'phone', 'new_email', 'new_phone', 'user_metadata']) {
      ensure(
        JSON.stringify(after.body[field]) === JSON.stringify(before.body[field]),
        `${field} changed`,
      );
    }
    await context.signIn(account);
    return `unchanged after ${answers.join(' ')}`;
  });
}

const INGEST_ARGS = {
  // No such company, so that even a call that got through would write nothing.
  p_company_slug: 'no-such-company',
  p_event_id: '00000000-0000-4000-8000-000000000000',
  p_type: 'inquiry.created',
  p_source: 'website',
  p_inquiry: {},
  p_summary: {},
  p_duration_ms: 0,
};

// Sent as GET where that keeps a call that got through from changing anything: PostgREST runs a
// GET in a read-only transaction.
const CLOSED_FUNCTIONS = [
  ['reset_demo', {}, { get: true }],
  ['ingest_inquiry_event', INGEST_ARGS, {}],
  ['job_file_orphans', {}, { get: true }],
];

async function dataApiChecks({ check }, context) {
  for (const table of TABLES) {
    await check(`data api: ${table} closed without a session`, async () => {
      const { error, status } = await context.anon.from(table).select('*').limit(1);
      ensure(error, 'it can be read');
      ensure(error.code === '42501', `not the refusal expected: ${error.code || status}`);
      return `${status} ${error.code}`;
    });
  }

  for (const [name, args, options] of CLOSED_FUNCTIONS) {
    for (const caller of ['anonymous', 'fixwell.manager']) {
      await check(`data api: ${name} refused to ${caller}`, async () => {
        const client =
          caller === 'anonymous' ? context.anon : (await context.session(caller)).client;
        const { error, status } = await client.rpc(name, args, options);
        ensure(error, 'the call went through');
        ensure(error.code === '42501', `not the refusal expected: ${error.code || status}`);
        return `${status} ${error.code}`;
      });
    }
  }

  await check('data api: demo_runs_for answers without a session', async () => {
    const rows = await rowsOf(
      context.anon.rpc('demo_runs_for', { p_skill: 'supabase-rls' }),
      'demo_runs_for',
    );
    ensure(Array.isArray(rows), 'no list');
    return `${rows.length} runs`;
  });

  await check('data api: schema realtime not exposed', async () => {
    const { error, status } = await context.anon.schema('realtime').from('messages').select('id');
    ensure(error, 'it can be queried');
    ensure(error.code === 'PGRST106', `not the refusal expected: ${error.code || status}`);
    return error.code;
  });
}

async function isolationChecks({ check }, context) {
  for (const company of Object.keys(COMPANY_IDS)) {
    await check(`isolation: the check as ${company}.manager`, async () => {
      const { client } = await context.session(`${company}.manager`);
      const counts = await rowsOf(client.rpc('run_isolation_check'), 'run_isolation_check');
      for (const table of ['inquiries', 'jobs', 'drafts']) {
        ensure(counts?.other?.[table] === 0, `reads ${counts?.other?.[table]} other ${table}`);
        ensure(counts?.own?.[table] > 0, `reads ${counts?.own?.[table]} own ${table}`);
      }
      const { own } = counts;
      return `own ${own.inquiries}/${own.jobs}/${own.drafts}, other 0/0/0`;
    });
  }

  for (const table of ['inquiries', 'jobs', 'reply_drafts', 'job_files', 'inbound_events']) {
    await check(`isolation: fixwell.manager reads no harbourline ${table}`, async () => {
      const { client } = await context.session('fixwell.manager');
      const rows = await rowsOf(
        client.from(table).select('company_id').eq('company_id', COMPANY_IDS.harbourline),
        table,
      );
      ensure(rows.length === 0, `${rows.length} rows`);
      return 'no rows';
    });
  }

  await check('isolation: a technician reads no inquiries and only own jobs', async () => {
    const { client, userId } = await context.session('fixwell.tech1');
    const inquiries = await rowsOf(client.from('inquiries').select('id'), 'inquiries');
    ensure(inquiries.length === 0, `${inquiries.length} inquiries`);
    const jobs = await rowsOf(client.from('jobs').select('assigned_to'), 'jobs');
    ensure(jobs.length > 0, 'no job of their own');
    const foreign = jobs.filter((job) => job.assigned_to !== userId).length;
    ensure(foreign === 0, `${foreign} jobs of others`);
    return `${jobs.length} own jobs`;
  });
}

/** Joins a channel and says how that ended. */
function join(channel) {
  return new Promise((resolve) => {
    channel.subscribe((status, error) => {
      if (status !== 'CLOSED') resolve({ status, error });
    }, REALTIME_MS);
  });
}

async function expectRefusedJoin(client, topic, config) {
  const channel = client.channel(topic, { config });
  const { status } = await join(channel);
  await client.removeChannel(channel);
  ensure(status === 'CHANNEL_ERROR', status === 'SUBSCRIBED' ? 'it joined' : status);
  return 'refused';
}

async function waitFor(condition, ms) {
  const deadline = Date.now() + ms;
  while (!condition() && Date.now() < deadline) await sleep(100);
  return condition();
}

async function realtimeChecks({ check }, context) {
  const topic = `company:${COMPANY_IDS.fixwell}:jobs`;
  const received = [];
  let listening = false;

  const listen = async () => {
    const { client } = await context.session('fixwell.dispatcher');
    await client.realtime.setAuth();
    const channel = client.channel(topic, { config: { private: true } });
    channel.on('broadcast', { event: 'job_changed' }, ({ payload }) => received.push(payload));
    const { status } = await join(channel);
    ensure(status === 'SUBSCRIBED', status);
    listening = true;
  };

  await check('realtime: fixwell.dispatcher receives a job change', async () => {
    await listen();
    const { client } = await context.session('fixwell.manager');
    const [job] = await rowsOf(
      client.from('jobs').select('id, notes').order('id').limit(1),
      'jobs',
    );
    ensure(job, 'no job to change');
    const setNotes = async (notes) => {
      const changed = await rowsOf(
        client.from('jobs').update({ notes }).eq('id', job.id).select('id'),
        'update of the notes',
      );
      ensure(changed.length === 1, 'the job was not changed');
    };
    let arrived = false;
    let attempt = 0;
    try {
      // Right after a first join, the service may not be reading the database's messages yet.
      while (!arrived && attempt < SIGNAL_ATTEMPTS) {
        attempt += 1;
        await setNotes(`${job.notes ?? ''} (verification ${attempt})`.trim());
        arrived = await waitFor(
          () => received.some((signal) => signal?.job_id === job.id),
          SIGNAL_MS,
        );
      }
    } finally {
      await setNotes(job.notes);
    }
    ensure(arrived, `no job_changed signal after ${attempt} changes`);
    return `job_changed received on change ${attempt}, notes put back`;
  });

  for (const account of ['harbourline.dispatcher', 'fixwell.tech1']) {
    await check(`realtime: ${account} refused the fixwell channel`, async () => {
      const { client } = await context.session(account);
      await client.realtime.setAuth();
      return expectRefusedJoin(client, topic, { private: true });
    });
  }

  await check('realtime: a broadcast from a client is not delivered', async () => {
    ensure(listening, 'nobody is listening');
    const marker = randomUUID();
    // A client of its own, joined like a board, and the HTTP endpoint beside the socket.
    const { client, token } = await context.signIn('fixwell.manager');
    await client.realtime.setAuth();
    const channel = client.channel(topic, { config: { private: true } });
    const { status } = await join(channel);
    ensure(status === 'SUBSCRIBED', `the sender: ${status}`);
    await channel.send({ type: 'broadcast', event: 'job_changed', payload: { marker } });
    const posted = await timedFetch(`${context.url}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: {
        apikey: context.key,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messages: [{ topic, event: 'job_changed', payload: { marker }, private: true }],
      }),
    });
    ensure(posted.status < 500, `broadcast endpoint ${posted.status}`);
    const arrived = await waitFor(
      () => received.some((signal) => signal?.marker === marker),
      SILENCE_MS,
    );
    ensure(!arrived, 'it was delivered');
    return 'not delivered';
  });

  await check('realtime: public channels are off', async () => {
    // The local stack has no such switch.
    if (isLocal(context.url)) throw new Skipped('local stack: a setting of the hosted project');
    return expectRefusedJoin(context.newClient(), `verify-${randomUUID()}`, { private: false });
  });
}

/** A refusal of Storage, as opposed to a request that did not get an answer. */
function ensureRefused(error, what) {
  ensure(error, `${what} went through`);
  const status = String(error.statusCode ?? error.status);
  ensure(['400', '403', '404'].includes(status), `${what}: ${status}`);
}

async function storageChecks({ check }, context) {
  const sample = SAMPLES.find((file) => file.company === 'fixwell');
  const { object_path: path } = rowFor(sample, '');
  const folder = path.slice(0, path.lastIndexOf('/'));
  const name = path.slice(folder.length + 1);
  const listed = async (client) => {
    const { data, error } = await client.storage.from(BUCKET).list(folder);
    if (error) ensureRefused(error, 'list');
    return (data ?? []).some((object) => object.name === name);
  };

  // A visitor may have given the job to the other technician since the last reset.
  const technicians = async () => {
    const { client } = await context.session('fixwell.manager');
    const [job] = await rowsOf(
      client.from('jobs').select('assigned_to').eq('id', sample.jobId),
      'the job of the sample file',
    );
    ensure(job, 'the job of the sample file is gone until the next reset');
    const second = (await context.session('fixwell.tech2')).userId;
    return job.assigned_to === second
      ? { assigned: 'fixwell.tech2', other: 'fixwell.tech1' }
      : { assigned: 'fixwell.tech1', other: 'fixwell.tech2' };
  };

  const readable = async (account) => {
    const { client } = await context.session(account);
    ensure(await listed(client), 'the sample file is not listed (npm run seed:files)');
    const { data, error } = await client.storage.from(BUCKET).createSignedUrl(path, 60);
    ensure(!error && data?.signedUrl, `no link: ${error?.statusCode}`);
    return 'listed and signed';
  };
  await check('storage: fixwell.dispatcher opens the sample file', () =>
    readable('fixwell.dispatcher'),
  );
  await check('storage: the assigned technician opens the sample file', async () =>
    readable((await technicians()).assigned),
  );

  for (const who of ['other technician', 'harbourline.manager', 'anonymous']) {
    await check(`storage: the sample file is closed to the ${who}`, async () => {
      // "Not listed" says something only about a file that is there.
      const office = await context.session('fixwell.dispatcher');
      ensure(await listed(office.client), 'no sample file to be refused');
      let client = context.anon;
      if (who !== 'anonymous') {
        const account = who === 'other technician' ? (await technicians()).other : who;
        client = (await context.session(account)).client;
      }
      const bucket = client.storage.from(BUCKET);
      ensure(!(await listed(client)), 'it is listed');
      ensureRefused((await bucket.createSignedUrl(path, 60)).error, 'sign');
      ensureRefused((await bucket.download(path)).error, 'download');
      const open = await timedFetch(`${context.url}/storage/v1/object/public/${BUCKET}/${path}`);
      ensure(open.status !== 200, 'the bucket is public');
      return 'not listed, signed or downloaded';
    });
  }

  for (const account of ['fixwell.dispatcher', 'harbourline.manager']) {
    await check(`storage: upload without a row and copy refused to ${account}`, async () => {
      const { client } = await context.session(account);
      const bucket = client.storage.from(BUCKET);
      const own = COMPANY_IDS[account.split('.')[0]];
      const target = () => `${own}/${sample.jobId}/${randomUUID()}.png`;
      for (const [what, attempt] of [
        ['upload', (to) => bucket.upload(to, PNG, { contentType: 'image/png' })],
        ['copy', (to) => bucket.copy(path, to)],
      ]) {
        const to = target();
        const { error } = await attempt(to);
        if (!error) await bucket.remove([to]);
        ensureRefused(error, what);
      }
      return 'both refused';
    });
  }
}

async function webhookChecks({ check }, context, secret) {
  const endpoint = `${context.url}/functions/v1/inbound-inquiry`;
  const answers = async (init, expected) => {
    const response = await timedFetch(endpoint, init);
    ensure(response.status === expected, `${response.status}, not ${expected}`);
    return response;
  };

  await check('webhook: GET answers 405', async () => {
    await answers({ method: 'GET' }, 405);
    return '405';
  });
  await check('webhook: an unsigned POST answers 401', async () => {
    await answers({ method: 'POST', body: '{}' }, 401);
    return '401';
  });

  const signed = async (work) => {
    if (!secret) throw new Skipped('INBOUND_HMAC_SECRET is not set');
    return work();
  };
  let delivery;
  let inquiryId;

  await check('webhook: a signed event is accepted', () =>
    signed(async () => {
      const file = new URL('../fixtures/inquiry.created/plumbing.json', import.meta.url);
      delivery = buildRequest({ event: JSON.parse(await readFile(file, 'utf8')), secret });
      const response = await answers({ method: 'POST', ...delivery }, 202);
      inquiryId = (await response.json()).inquiry_id;
      return '202';
    }),
  );
  await check('webhook: the same event again is a duplicate', () =>
    signed(async () => {
      ensure(inquiryId, 'no accepted event to repeat');
      const body = await (await answers({ method: 'POST', ...delivery }, 200)).json();
      ensure(body.status === 'duplicate' && body.inquiry_id === inquiryId, 'another inquiry');
      return '200 duplicate';
    }),
  );
  await check('webhook: its inquiry is Fixwell’s alone', () =>
    signed(async () => {
      ensure(inquiryId, 'no inquiry');
      const seenBy = async (account) => {
        const { client } = await context.session(account);
        const query = client.from('inquiries').select('id').eq('id', inquiryId);
        return (await rowsOf(query, 'inquiries')).length;
      };
      ensure((await seenBy('fixwell.manager')) === 1, 'the fixwell.manager does not see it');
      ensure((await seenBy('harbourline.manager')) === 0, 'the harbourline.manager sees it');
      return 'seen by fixwell.manager only';
    }),
  );
}

async function runLogChecks({ check }, context) {
  await check('run log: the isolation check left a run', async () => {
    const rows = await rowsOf(
      context.anon.rpc('demo_runs_for', { p_skill: 'supabase-rls' }),
      'demo_runs_for',
    );
    ensure(rows.length > 0, 'no runs');
    return `${rows.length} runs`;
  });
}

async function appChecks({ check }, appUrl) {
  const get = (path, headers) =>
    timedFetch(`${appUrl.replace(/\/+$/, '')}${path}`, { headers, redirect: 'manual' });
  const page = async (path) => {
    const response = await get(path);
    ensure(response.status === 200, `status ${response.status}`);
    return { response, html: await response.text() };
  };

  await check('app: /api/health', async () => {
    await page('/api/health');
    return '200';
  });
  await check('app: the home page', async () => {
    const { response, html } = await page('/');
    ensure(html.includes('Fictional company, demo data'), 'no demo notice');
    const csp = response.headers.get('content-security-policy') ?? '';
    ensure(csp.includes("'nonce-"), 'no Content-Security-Policy with a nonce');
    const robots = `${response.headers.get('x-robots-tag')} ${/<meta name="robots"[^>]*>/.exec(html)}`;
    ensure(robots.includes('noindex'), 'no noindex');
    return 'demo notice, CSP nonce, noindex';
  });
  await check('app: /login shows the demo logins', async () => {
    const { html } = await page('/login');
    ensure(!html.includes('not connected'), 'it says the database is not connected');
    const missing = DEMO_ACCOUNTS.filter((account) => !html.includes(emailOf(account))).length;
    ensure(missing === 0, `${missing} demo logins missing`);
    return `${DEMO_ACCOUNTS.length} logins`;
  });
  await check('app: /jobs asks for a sign-in', async () => {
    const response = await get('/jobs');
    const location = response.headers.get('location') ?? '';
    ensure(response.status >= 300 && response.status < 400, `status ${response.status}`);
    ensure(new URL(location, appUrl).pathname === '/login', 'not sent to /login');
    return `${response.status} to /login`;
  });
  await check('app: the public run log', async () => {
    const path = '/demo/runs?skill=supabase-rls';
    const response = await get(path, { origin: HUB_ORIGIN });
    ensure(response.status === 200, `status ${response.status}`);
    const allowed = response.headers.get('access-control-allow-origin');
    ensure(allowed === HUB_ORIGIN, 'no CORS header for the hub');
    const other = await get(path, { origin: 'https://other.example.com' });
    ensure(!other.headers.has('access-control-allow-origin'), 'CORS header for another origin');
    const body = await response.json();
    const schema = JSON.parse(
      await readFile(new URL('../contracts/runs.schema.json', import.meta.url), 'utf8'),
    );
    const errors = schemaErrors(schema, body);
    ensure(errors.length === 0, `not in the shape of the contract: ${errors[0]}`);
    ensure(body.runs.length > 0, 'no runs');
    return `${body.runs.length} runs, CORS for the hub only`;
  });
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {(line: string) => void} [print]
 * @returns {Promise<number>} the exit code
 */
export async function run(env, print = (line) => console.log(line)) {
  const missing = ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY'].filter((name) => !env[name]);
  if (missing.length > 0) {
    print(formatLine('FAIL', 'settings', `not set: ${missing.join(', ')}`));
    return 1;
  }
  const report = createReport(print, [env.SUPABASE_PUBLISHABLE_KEY, env.INBOUND_HMAC_SECRET]);
  const context = createContext(env);
  try {
    await authChecks(report, context);
    await dataApiChecks(report, context);
    await isolationChecks(report, context);
    await realtimeChecks(report, context);
    await storageChecks(report, context);
    await webhookChecks(report, context, env.INBOUND_HMAC_SECRET);
    await runLogChecks(report, context);
    if (env.APP_URL) await appChecks(report, env.APP_URL);
    else await report.check('app', () => Promise.reject(new Skipped('APP_URL is not set')));
  } finally {
    await context.close();
  }
  const count = (status) => report.statuses.filter((one) => one === status).length;
  print(`${count('ok')} ok, ${count('FAIL')} failed, ${count('skip')} skipped`);
  return exitCode(report.statuses);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  // Not left to end by itself: a socket of Realtime can keep the process alive.
  process.exit(
    await run(process.env).catch((error) => {
      console.error(`verification stopped: ${kindOf(error)}`);
      return 1;
    }),
  );
}
