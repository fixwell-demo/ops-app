// Puts the demo back to its fixtures. The server runs this every night in a container of its
// own (service `reset` in deploy/compose.yml), the only one that is given the secret key.
//   1. Every object of the bucket `job-files` is removed: the database refuses to reset while
//      it holds one, and only the Storage API removes the stored bytes.
//   2. reset_demo() restores the data, in one transaction.
//   3. The bucket is looked at once more: an upload that was allowed just before the reset can
//      arrive just after it.
//   4. The sample files are uploaded again, as scripts/seed-job-files.mjs does.
// Prints one line of JSON with counts and timings. A failure names the step and an error code:
// messages can quote addresses and keys, so none is printed.
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { connector, seed } from './seed-job-files.mjs';

const BUCKET = 'job-files';
const PAGE = 100;
/** reset_demo found an object in the bucket: one arrived after the bucket was emptied. */
const BUCKET_NOT_EMPTY = 'P0008';
const MAX_RETRIES = 5;
// Nobody watches the nightly run: a silent service must fail it, not hang it.
const TIMEOUT_MS = 30_000;

const timedFetch = (input, init) =>
  fetch(input, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });

class StepError extends Error {
  constructor(step, code) {
    super(code);
    this.step = step;
  }
}

/** Runs a step, so that whatever it throws carries the step's name and no message. */
async function step(name, work) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof StepError) throw error;
    throw new StepError(name, error instanceof Error ? error.name : 'unknown');
  }
}

function refuse(name, error) {
  if (error) throw new StepError(name, String(error.code ?? error.statusCode ?? error.name));
}

/** Every object below a folder. A listing shows one level; a folder is an entry without an id. */
async function listFiles(bucket, folder = '') {
  const paths = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await bucket.list(folder, {
      limit: PAGE,
      offset,
      sortBy: { column: 'name', order: 'asc' },
    });
    refuse('storage', error);
    for (const entry of data) {
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.id === null) paths.push(...(await listFiles(bucket, path)));
      else paths.push(path);
    }
    if (data.length < PAGE) return paths;
  }
}

/** Removes every object and returns how many there were. Listed first, so no page shifts. */
async function emptyBucket(supabase) {
  return step('storage', async () => {
    const bucket = supabase.storage.from(BUCKET);
    const paths = await listFiles(bucket);
    for (let at = 0; at < paths.length; at += PAGE) {
      const { error } = await bucket.remove(paths.slice(at, at + PAGE));
      refuse('storage', error);
    }
    return paths.length;
  });
}

async function restore(supabase) {
  let removed = 0;
  for (let attempt = 1; ; attempt += 1) {
    removed += await emptyBucket(supabase);
    const { data, error } = await step('database', () => supabase.rpc('reset_demo'));
    if (!error) {
      removed += await emptyBucket(supabase);
      return { removed, attempts: attempt, counts: data };
    }
    if (error.code !== BUCKET_NOT_EMPTY || attempt > MAX_RETRIES) refuse('database', error);
  }
}

/** Uploads the sample files; the lines of those that failed hold names and codes only. */
async function uploadSamples(url, publishableKey) {
  const lines = [];
  await seed(connector(url, publishableKey, { fetch: timedFetch }), (line) => lines.push(line));
  const failed = lines.filter((line) => line.startsWith('failed'));
  return { added: lines.length - failed.length, failed };
}

const createAdmin = (url, secretKey) =>
  createClient(url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: timedFetch },
  });

/**
 * @param {Record<string, string | undefined>} env
 * @param {object} [deps]
 * @param {(url: string, secretKey: string) => any} [deps.createAdmin]
 * @param {(url: string, publishableKey: string) => Promise<{ added: number, failed: string[] }>}
 *   [deps.seedFiles]
 * @param {(line: string) => void} [deps.print]
 * @returns {Promise<number>} the exit code
 */
export async function run(env, deps = {}) {
  const { print = (line) => console.log(line), seedFiles = uploadSamples } = deps;
  const { SUPABASE_URL: url, SUPABASE_SECRET_KEY: secretKey } = env;
  // Not connected to a database yet: the nightly job must not fail for that.
  if (!url || !secretKey) {
    print('nothing to reset: Supabase is not configured');
    return 0;
  }

  const started = Date.now();
  try {
    const publishableKey = env.SUPABASE_PUBLISHABLE_KEY;
    if (!publishableKey) throw new StepError('settings', 'SUPABASE_PUBLISHABLE_KEY is not set');
    const supabase = await step('settings', () =>
      (deps.createAdmin ?? createAdmin)(url, secretKey),
    );

    const { removed, attempts, counts } = await restore(supabase);
    const restored = Date.now();
    const files = await step('files', () => seedFiles(url, publishableKey));
    if (files.failed.length > 0) throw new StepError('files', files.failed.join('; '));

    const finished = Date.now();
    print(
      JSON.stringify({
        reset: 'ok',
        objects_removed: removed,
        attempts,
        counts,
        sample_files: files.added,
        ms: {
          database: restored - started,
          files: finished - restored,
          total: finished - started,
        },
      }),
    );
    return 0;
  } catch (error) {
    const known = error instanceof StepError;
    print(
      JSON.stringify({
        reset: 'failed',
        step: known ? error.step : 'unknown',
        code: known ? error.message : error instanceof Error ? error.name : 'unknown',
      }),
    );
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await run(process.env);
}
