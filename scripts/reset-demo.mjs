// Puts the demo back to its fixtures. The server runs this every night in a container of its
// own (service `reset` in deploy/compose.yml), the only one that is given the secret key.
//   1. reset_demo() restores the data, in one transaction.
//   2. Every object of the bucket `job-files` that has no row in job_files is removed: only the
//      Storage API removes the stored bytes. A file attached meanwhile has its row, and stays.
//   3. The sample files are uploaded again, as scripts/seed-job-files.mjs does.
// Prints one line of JSON with counts and timings. A failure names the step and an error code:
// messages can quote addresses and keys, so none is printed.
import { realpathSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { connector, seed } from './seed-job-files.mjs';

const BUCKET = 'job-files';
const BATCH = 100;
/** job_file_orphans answers with at most 1000 names, so it is asked again. */
const MAX_ROUNDS = 20;
// A deadlock, a lock not had in time, the statement time limit: worth another try.
const PASSING = new Set(['40P01', '55P03', '57014']);
const MAX_RETRIES = 3;
const PAUSE_MS = 2_000;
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

// A request that never got there has an empty code, or none, and no status.
const codeOf = (error, status) =>
  String(error.code || error.statusCode || status || error.status || 'network');

function refuse(name, error, status) {
  if (error) throw new StepError(name, codeOf(error, status));
}

/** reset_demo() is one transaction, so running it again is safe whatever became of a try. */
async function restoreDatabase(supabase, sleep) {
  return step('database', async () => {
    for (let attempt = 1; ; attempt += 1) {
      const { data, error, status } = await supabase.rpc('reset_demo');
      if (!error) return { attempts: attempt, counts: data };
      const code = codeOf(error, status);
      if (attempt > MAX_RETRIES || !(PASSING.has(code) || code === 'network')) {
        refuse('database', error, status);
      }
      await sleep(PAUSE_MS);
    }
  });
}

/** Removes the objects that have no row, and returns how many there were. */
async function removeOrphans(supabase) {
  return step('storage', async () => {
    const bucket = supabase.storage.from(BUCKET);
    let removed = 0;
    for (let round = 0; ; round += 1) {
      const { data, error, status } = await supabase.rpc('job_file_orphans');
      refuse('storage', error, status);
      if (!Array.isArray(data) || !data.every((name) => typeof name === 'string')) {
        throw new StepError('storage', 'bad_names');
      }
      if (data.length === 0) return removed;
      if (round === MAX_ROUNDS) throw new StepError('storage', 'orphans_remain');
      for (let at = 0; at < data.length; at += BATCH) {
        const refused = await bucket.remove(data.slice(at, at + BATCH));
        refuse('storage', refused.error);
      }
      removed += data.length;
    }
  });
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
 * @param {(ms: number) => Promise<unknown>} [deps.sleep]
 * @param {(line: string) => void} [deps.print]
 * @returns {Promise<number>} the exit code
 */
export async function run(env, deps = {}) {
  const {
    print = (line) => console.log(line),
    seedFiles = uploadSamples,
    sleep = setTimeout,
  } = deps;
  const { SUPABASE_URL: url, SUPABASE_SECRET_KEY: secretKey } = env;
  // Not connected to a database yet: the nightly job must not fail for that.
  if (!url) {
    print('nothing to reset: Supabase is not configured');
    return 0;
  }

  const started = Date.now();
  try {
    const publishableKey = env.SUPABASE_PUBLISHABLE_KEY;
    // Without the publishable key the sample files could not be put back.
    for (const [name, value] of [
      ['SUPABASE_SECRET_KEY', secretKey],
      ['SUPABASE_PUBLISHABLE_KEY', publishableKey],
    ]) {
      if (!value) throw new StepError('settings', `${name} is not set`);
    }
    const supabase = await step('settings', () =>
      (deps.createAdmin ?? createAdmin)(url, secretKey),
    );

    const { attempts, counts } = await restoreDatabase(supabase, sleep);
    const removed = await removeOrphans(supabase);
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
