// Proves from the outside that a deployed project behaves as this repository says: auth, the Data
// API, tenant isolation, Realtime, Storage, the webhook, the run log and, with APP_URL, the app.
//   SUPABASE_URL=... SUPABASE_PUBLISHABLE_KEY=... npm run verify:deployment
// APP_URL adds the app checks, INBOUND_HMAC_SECRET the signed deliveries to the webhook.
// --account-changes (or VERIFY_ACCOUNT_CHANGES=1) adds the attempts to change a demo account. The
// auth service ends every other session of an account whose password is sent to it, so they sign
// out whoever is using that demo login.
// It uses public values and the published demo logins only, never the secret key.
// One line per check, "ok | FAIL | skip  <name>  <detail>", and exit code 1 if any failed.
// A detail is made of statuses, error codes and counts: no message of a service is printed, since
// it can quote a key, a token or a signed address.
//
// What it writes: a note on one job (put back), an inquiry through the webhook (the nightly reset
// removes it) and rows of the run log. Everything else is an attempt that has to be refused.
// A check passes on the answer it names and on nothing else: no answer, a renamed endpoint and a
// fault of a service are failures.
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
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

/** What refuses each kind of request: the HTTP status and the code of the service. */
const REFUSALS = {
  // 401 without a session, 403 with one: PostgREST for Postgres's "insufficient privilege".
  dataApi: [
    [401, '42501'],
    [403, '42501'],
  ],
  unexposedSchema: [[406, 'PGRST106']],
  wrongPassword: [[400, 'invalid_credentials']],
  signUp: [[422, 'signup_disabled']],
  anonymousSignIn: [
    [422, 'anonymous_provider_disabled'],
    [422, 'signup_disabled'],
  ],
  // Storage answers 400 and says in the code what it means. A route it does not have is a 404.
  storageRead: [[400, 'NoSuchKey']],
  storageWrite: [[400, 'AccessDenied']],
  // A copy is refused at the source, which the caller cannot see, or at the destination.
  storageCopy: [
    [400, 'NoSuchKey'],
    [400, 'AccessDenied'],
  ],
  publicUrl: [[400, 'NoSuchBucket']],
};

/** How Realtime words the refusal of a channel. */
const JOIN_REFUSALS = { private: 'Unauthorized:', public: 'PrivateOnly:' };

/** The accepted message of Realtime's HTTP broadcast, whether or not the sender may send it. */
const BROADCAST_ACCEPTED = 202;

/**
 * Passes only on a refusal of the kind named. The status is read from the error, or else from the
 * answer around it, which is where PostgREST's client puts it.
 *
 * @param {keyof typeof REFUSALS} kind
 * @param {{ error: { status?: number, code?: string } | null, status?: number }} answer
 * @param {string} [what] put before the detail of a failure
 */
export function refusalOf(kind, answer, what) {
  const said = (detail) => (what ? `${what}: ${detail}` : detail);
  const { error } = answer;
  ensure(error, said('it went through'));
  const status = error.status ?? answer.status;
  const got = `${status || 'no answer'} ${error.code || ''}`.trim();
  ensure(
    REFUSALS[kind].some(([one, code]) => one === status && code === error.code),
    said(`not the refusal expected: ${got}`),
  );
  return got;
}

/**
 * A socket that fails to open ends in CHANNEL_ERROR too, so the reason has to be the refusal.
 *
 * @param {keyof typeof JOIN_REFUSALS} kind
 * @param {{ status: string, error?: Error }} join
 */
export function joinRefusalOf(kind, { status, error }) {
  ensure(status !== 'SUBSCRIBED', 'it joined');
  ensure(
    status === 'CHANNEL_ERROR' && error?.message?.startsWith(JOIN_REFUSALS[kind]),
    `not refused: ${status}`,
  );
  return 'refused';
}

export function ensureStatus(what, status, expected) {
  ensure(status === expected, `${what}: ${status || 'no answer'}, not ${expected}`);
}

/**
 * What an attempt to change a demo account showed. It has to be accepted for the database to have
 * undone it. A change of email also sends a message, so without a mailer it is answered with an
 * error and shows nothing: a skip, provided the account is as it was.
 *
 * @param {'password' | 'email' | 'metadata'} what
 * @param {number} status the answer to the change
 * @param {() => Promise<void>} ensureUnchanged throws `Failed` if the account is not as it was
 */
export async function judgeChange(what, status, ensureUnchanged) {
  if (what !== 'email') ensureStatus(`the change of ${what}`, status, 200);
  await ensureUnchanged();
  if (status !== 200) {
    throw new Skipped(`auth service answered ${status}; the freeze trigger was not exercised`);
  }
  return 'accepted, unchanged afterwards';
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
 * The part of JSON Schema that contracts/runs.schema.json and contracts/deposit.paid.json use.
 * Returns where a value does not fit, never the value itself. `format` is not checked.
 *
 * @returns {string[]}
 */
export function schemaErrors(schema, value, at = '$') {
  const types = {
    object: (v) => typeof v === 'object' && v !== null && !Array.isArray(v),
    array: Array.isArray,
    string: (v) => typeof v === 'string',
    integer: Number.isInteger,
    null: (v) => v === null,
  };
  if (schema.type && ![schema.type].flat().some((type) => types[type]?.(value))) {
    return [`${at} type`];
  }
  const isText = typeof value === 'string';
  const broken = [
    ['const', 'const' in schema && value !== schema.const],
    ['enum', schema.enum && !schema.enum.includes(value)],
    ['minLength', isText && schema.minLength !== undefined && value.length < schema.minLength],
    ['maxLength', isText && schema.maxLength !== undefined && value.length > schema.maxLength],
    ['pattern', isText && schema.pattern && !new RegExp(schema.pattern).test(value)],
    ['minimum', schema.minimum !== undefined && value < schema.minimum],
    ['maximum', schema.maximum !== undefined && value > schema.maximum],
    ['maxItems', schema.maxItems !== undefined && value.length > schema.maxItems],
  ].flatMap(([rule, isBroken]) => (isBroken ? [`${at} ${rule}`] : []));
  const missing = (schema.required ?? [])
    .filter((name) => !(name in value))
    .map((name) => `${at}.${name} missing`);
  const extra =
    schema.additionalProperties === false
      ? Object.keys(value)
          .filter((name) => !Object.hasOwn(schema.properties ?? {}, name))
          .map((name) => `${at}.${name} not allowed`)
      : [];
  const properties = Object.entries(schema.properties ?? {}).flatMap(([name, child]) =>
    name in value ? schemaErrors(child, value[name], `${at}.${name}`) : [],
  );
  const items = schema.items
    ? value.flatMap((item, i) => schemaErrors(schema.items, item, `${at}[${i}]`))
    : [];
  return [...broken, ...missing, ...extra, ...properties, ...items];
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
    /** For a session the service may have ended: the next `session` signs in again. */
    forget(account) {
      sessions.delete(account);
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

async function authChecks({ check }, context, accountChanges) {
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
      return refusalOf('wrongPassword', { error });
    });
  }

  await check('auth: self-signup refused', async () => {
    const { error } = await context.newClient().auth.signUp({
      email: `verify-${randomUUID()}@example.com`,
      password: `Aa1-${randomUUID()}`,
    });
    return refusalOf('signUp', { error });
  });

  await check('auth: anonymous sign-in refused', async () => {
    const { error } = await context.newClient().auth.signInAnonymously();
    return refusalOf('anonymousSignIn', { error });
  });

  await accountChangeChecks({ check }, context, accountChanges);
}

const CHANGED_ACCOUNT = 'fixwell.tech2';
const ACCOUNT_CHANGES = {
  password: (marker) => ({ password: marker }),
  email: (marker) => ({ email: `${marker}@example.com` }),
  metadata: (marker) => ({ data: { verification: marker } }),
};

async function accountChangeChecks({ check }, context, enabled) {
  // One session for all three: a change of password ends every session but the one that asked.
  let own;
  const userWith = (token) => async (method, body) => {
    const response = await timedFetch(`${context.url}/auth/v1/user`, {
      method,
      headers: {
        apikey: context.key,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body && JSON.stringify(body),
    });
    const { status } = response;
    return { status, body: status === 200 ? await response.json() : undefined };
  };

  for (const [what, change] of Object.entries(ACCOUNT_CHANGES)) {
    await check(`auth: the ${what} of a demo account cannot be changed`, async () => {
      if (!enabled) {
        throw new Skipped(
          'signs out other sessions of a shared demo login; run by hand with --account-changes',
        );
      }
      own ??= await context.signIn(CHANGED_ACCOUNT);
      const user = userWith(own.token);
      const before = await user('GET');
      ensureStatus('reading the user', before.status, 200);
      const answer = await user('PUT', change(`verify-${randomUUID()}`));
      return judgeChange(what, answer.status, async () => {
        const after = await user('GET');
        ensureStatus('reading the user back', after.status, 200);
        for (const field of ['email', 'phone', 'new_email', 'new_phone', 'user_metadata']) {
          ensure(
            JSON.stringify(after.body[field]) === JSON.stringify(before.body[field]),
            `${field} changed`,
          );
        }
        // The published password still signs in.
        await context.signIn(CHANGED_ACCOUNT);
      });
    });
  }
  // The checks after these must not use a session from before the change.
  if (enabled) context.forget(CHANGED_ACCOUNT);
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
      return refusalOf('dataApi', { error, status });
    });
  }

  for (const [name, args, options] of CLOSED_FUNCTIONS) {
    for (const caller of ['anonymous', 'fixwell.manager']) {
      await check(`data api: ${name} refused to ${caller}`, async () => {
        const client =
          caller === 'anonymous' ? context.anon : (await context.session(caller)).client;
        const { error, status } = await client.rpc(name, args, options);
        return refusalOf('dataApi', { error, status });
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
    return refusalOf('unexposedSchema', { error, status });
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

  // inbound_events is not here: the seed has none. The webhook checks cover it.
  for (const table of ['inquiries', 'jobs', 'reply_drafts', 'job_files']) {
    await check(`isolation: fixwell.manager reads no harbourline ${table}`, async () => {
      const harbourlineRows = async (account) => {
        const { client } = await context.session(account);
        const query = client.from(table).select('company_id');
        return (await rowsOf(query.eq('company_id', COMPANY_IDS.harbourline), table)).length;
      };
      // No rows says something only where there are some.
      ensure((await harbourlineRows('harbourline.manager')) > 0, 'harbourline has no row to hide');
      const rows = await harbourlineRows('fixwell.manager');
      ensure(rows === 0, `${rows} rows`);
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

async function expectRefusedJoin(client, topic, kind) {
  const channel = client.channel(topic, { config: { private: kind === 'private' } });
  const outcome = await join(channel);
  await client.removeChannel(channel);
  return joinRefusalOf(kind, outcome);
}

async function waitFor(condition, ms) {
  const deadline = Date.now() + ms;
  while (!condition() && Date.now() < deadline) await sleep(100);
  return condition();
}

async function realtimeChecks({ check }, context) {
  const topic = `company:${COMPANY_IDS.fixwell}:jobs`;
  const received = [];

  const listen = async () => {
    const { client } = await context.session('fixwell.dispatcher');
    await client.realtime.setAuth();
    const channel = client.channel(topic, { config: { private: true } });
    channel.on('broadcast', { event: 'job_changed' }, ({ payload }) => received.push(payload));
    const { status } = await join(channel);
    ensure(status === 'SUBSCRIBED', status);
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
      return expectRefusedJoin(client, topic, 'private');
    });
  }

  await check('realtime: a broadcast from a client is not delivered', async () => {
    // Silence says something only if the listener has been hearing the database.
    ensure(received.length > 0, 'the listener has received nothing');
    const marker = randomUUID();
    // A client of its own, joined like a board, and the HTTP endpoint beside the socket.
    const { client, token } = await context.signIn('fixwell.manager');
    await client.realtime.setAuth();
    const channel = client.channel(topic, { config: { private: true } });
    const { status } = await join(channel);
    ensure(status === 'SUBSCRIBED', `the sender: ${status}`);
    const sent = await channel.send({
      type: 'broadcast',
      event: 'job_changed',
      payload: { marker },
    });
    ensure(sent === 'ok', `send over the socket: ${sent}`);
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
    ensureStatus('broadcast endpoint', posted.status, BROADCAST_ACCEPTED);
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
    return expectRefusedJoin(context.newClient(), `verify-${randomUUID()}`, 'public');
  });
}

async function storageChecks({ check }, context) {
  const sample = SAMPLES.find((file) => file.company === 'fixwell');
  const { object_path: path } = rowFor(sample, '');
  const folder = path.slice(0, path.lastIndexOf('/'));
  const name = path.slice(folder.length + 1);
  const listed = async (client) => {
    // Row-level security empties a listing and raises no error.
    const { data, error } = await client.storage.from(BUCKET).list(folder);
    ensure(!error, `list: ${error?.status || 'no answer'}`);
    return data.some((object) => object.name === name);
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
      refusalOf('storageRead', await bucket.createSignedUrl(path, 60), 'sign');
      refusalOf('storageRead', await bucket.download(path), 'download');
      const open = await timedFetch(`${context.url}/storage/v1/object/public/${BUCKET}/${path}`);
      ensure(open.status !== 200, 'the bucket is public');
      const { code } = await open.json().catch(() => ({}));
      refusalOf('publicUrl', { error: { status: open.status, code } }, 'public address');
      return 'not listed, signed or downloaded';
    });
  }

  for (const account of ['fixwell.dispatcher', 'harbourline.manager']) {
    await check(`storage: upload without a row and copy refused to ${account}`, async () => {
      // A copy of a file that is not there is refused to everyone.
      const office = await context.session('fixwell.dispatcher');
      ensure(await listed(office.client), 'no sample file to copy');
      const { client } = await context.session(account);
      const bucket = client.storage.from(BUCKET);
      const own = COMPANY_IDS[account.split('.')[0]];
      const target = () => `${own}/${sample.jobId}/${randomUUID()}.png`;
      for (const [what, kind, attempt] of [
        ['upload', 'storageWrite', (to) => bucket.upload(to, PNG, { contentType: 'image/png' })],
        ['copy', 'storageCopy', (to) => bucket.copy(path, to)],
      ]) {
        const to = target();
        const { error } = await attempt(to);
        if (!error) await bucket.remove([to]);
        refusalOf(kind, { error }, what);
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
  await check('webhook: its event is hidden from Harbourline', () =>
    signed(async () => {
      ensure(inquiryId, 'no delivered event');
      const { id } = JSON.parse(delivery.body);
      const seenBy = async (account) => {
        const { client } = await context.session(account);
        const query = client.from('inbound_events').select('id').eq('id', id);
        return (await rowsOf(query, 'inbound_events')).length;
      };
      ensure((await seenBy('fixwell.manager')) === 1, 'the fixwell.manager does not see it');
      ensure((await seenBy('harbourline.manager')) === 0, 'the harbourline.manager sees it');
      return 'seen by fixwell.manager only';
    }),
  );
}

/** That it is there and refuses what Stripe did not sign. */
async function stripeWebhookChecks({ check }, context) {
  const status = async (init) =>
    (await timedFetch(`${context.url}/functions/v1/stripe-webhook`, init)).status;

  await check('stripe webhook: GET answers 405', async () => {
    ensureStatus('GET', await status({ method: 'GET' }), 405);
    return '405';
  });
  await check('stripe webhook: an unsigned POST answers 400', async () => {
    const answered = await status({ method: 'POST', body: '{}' });
    // Without its secret the function cannot verify anything, and says so to every POST.
    if (answered === 503) throw new Skipped('503: payments are not connected (no webhook secret)');
    ensureStatus('unsigned POST', answered, 400);
    return '400';
  });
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
    ensure([302, 303, 307].includes(response.status), `status ${response.status}`);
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
    ensure(other.status === 200, `status ${other.status} for another origin`);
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
 * The environment, with the flags of the command line put into it.
 *
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} env
 */
export function readEnv(argv, env) {
  const { values } = parseArgs({ args: argv, options: { 'account-changes': { type: 'boolean' } } });
  return values['account-changes'] ? { ...env, VERIFY_ACCOUNT_CHANGES: '1' } : env;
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
    await authChecks(report, context, env.VERIFY_ACCOUNT_CHANGES === '1');
    await dataApiChecks(report, context);
    await isolationChecks(report, context);
    await realtimeChecks(report, context);
    await storageChecks(report, context);
    await webhookChecks(report, context, env.INBOUND_HMAC_SECRET);
    await stripeWebhookChecks(report, context);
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
    await (async () => run(readEnv(process.argv.slice(2), process.env)))().catch((error) => {
      console.error(`verification stopped: ${kindOf(error)}`);
      return 1;
    }),
  );
}
