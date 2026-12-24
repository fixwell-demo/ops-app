// Uploads the sample files of the demo, a PNG and a PDF for each company, the way the app does:
// the row in job_files first, then the object at the path of that row. SQL cannot seed them: a
// row of storage.objects without stored bytes is a file that cannot be opened.
//   npm run seed:files
// Signs in as each company's demo dispatcher with the publishable key, so grants and policies
// apply to it like to anyone. Safe to run again: what is there is left as it is.
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { createClient } from '@supabase/supabase-js';

const BUCKET = 'job-files';
// The published password of the demo accounts (src/lib/auth/demo-logins.ts).
export const PASSWORD = 'northbay-demo-login';

// A PNG of one pixel: the signature and the chunks IHDR, IDAT and IEND, nothing else.
export const PNG = Buffer.from(
  '89504e470d0a1a0a' +
    '0000000d4948445200000001000000010802000000907753de' +
    '0000000c49444154789c63e02fcb0300018b00f43cc5202a' +
    '0000000049454e44ae426082',
  'hex',
);

/** A PDF of one page with a line of text and no document information. */
export function samplePdf() {
  const text = 'BT /F1 14 Tf 20 100 Td (Fictional sample document) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 160] /Contents 4 0 R ' +
      '/Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  // ASCII only, so that string lengths are the byte offsets of the cross-reference table.
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  const entries = offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`);
  pdf +=
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${entries.join('')}` +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

const TYPES = { png: 'image/png', pdf: 'application/pdf' };

// The ids of supabase/seed.sql: each company's first job is assigned to technician one, its
// second to technician two. File ids use -5555- and are fixed, which is what makes a second run
// find them.
export const SAMPLES = [
  ['fixwell', '11111111', 1, 'png', 'before-the-repair.png'],
  ['fixwell', '11111111', 2, 'pdf', 'shower-checklist.pdf'],
  ['harbourline', '22222222', 1, 'png', 'gutter-before-cleaning.png'],
  ['harbourline', '22222222', 2, 'pdf', 'fuse-box-notes.pdf'],
].map(([company, prefix, n, ext, name]) => ({
  company,
  companyId: `${prefix}-0000-4000-8000-000000000000`,
  jobId: `${prefix}-2222-4000-8000-00000000000${n}`,
  fileId: `${prefix}-5555-4000-8000-00000000000${n}`,
  ext,
  type: TYPES[ext],
  name,
}));

const bytesOf = (sample) => (sample.ext === 'png' ? PNG : samplePdf());

/** The row of job_files for a sample: the database checks its path against its ids and type. */
export function rowFor(sample, uploadedBy) {
  return {
    id: sample.fileId,
    company_id: sample.companyId,
    job_id: sample.jobId,
    object_path: `${sample.companyId}/${sample.jobId}/${sample.fileId}.${sample.ext}`,
    original_name: sample.name,
    content_type: sample.type,
    size_bytes: bytesOf(sample).length,
    uploaded_by: uploadedBy,
  };
}

/**
 * The URL and the publishable key, from the environment or else from the env file.
 *
 * @param {Record<string, string | undefined>} env
 * @param {string} file content of .env.local
 */
export function settingsFrom(env, file) {
  const local = parseEnv(file);
  return ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY'].map((name) => {
    const value = env[name] || local[name];
    if (!value) throw new Error(`${name} is not set. Run: npm run env:local`);
    return value;
  });
}

async function readSettings() {
  const file = await readFile('.env.local', 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  return settingsFrom(process.env, file);
}

/** A refusal of the database or of Storage, by its code alone. */
class Refused extends Error {}

/** Adds one file. Returns false when it was there already. */
async function addFile(supabase, sample, userId) {
  const row = rowFor(sample, userId);
  const { error: rowError } = await supabase.from('job_files').insert(row);
  // 23505: the row is there from an earlier run, which may have stopped before the upload.
  if (rowError && rowError.code !== '23505') throw new Refused(`row ${rowError.code}`);

  const { error } = await supabase.storage
    .from(BUCKET)
    .upload(row.object_path, bytesOf(sample), { contentType: sample.type, upsert: false });
  if (!error) return true;
  if (String(error.statusCode) === '409') return false;

  // No row without its file: take back the one added above.
  if (!rowError) await supabase.from('job_files').delete().eq('id', row.id);
  throw new Refused(`upload ${error.statusCode}`);
}

/** An error that is no refusal can quote an address or a token, so only its name is kept. */
const reason = (error) => (error instanceof Refused ? error.message : error.name);

/**
 * Adds every sample, carrying on past one that fails.
 *
 * @param {(company: string) => Promise<any>} connect signs a company's dispatcher in: gives
 *   `{ supabase, userId, signOut }`, or `{ error }`
 * @param {(line: string) => void} print
 * @returns {Promise<number>} how many samples failed
 */
export async function seed(connect, print) {
  let failures = 0;
  const fail = (sample, why) => {
    failures += 1;
    print(`failed ${sample.company} ${sample.name}: ${why}`);
  };

  for (const company of new Set(SAMPLES.map((sample) => sample.company))) {
    const samples = SAMPLES.filter((sample) => sample.company === company);
    const session = await connect(company).catch((error) => ({ error: { code: error.name } }));
    if (session.error) {
      for (const sample of samples) fail(sample, `sign-in ${session.error.code}`);
      continue;
    }
    try {
      for (const sample of samples) {
        try {
          const added = await addFile(session.supabase, sample, session.userId);
          print(`${added ? 'added' : 'kept '} ${company} ${sample.name}`);
        } catch (error) {
          fail(sample, reason(error));
        }
      }
    } finally {
      await session.signOut();
    }
  }
  return failures;
}

/**
 * How `seed` signs a company's dispatcher in: on a client that keeps the session in memory.
 *
 * @param {string} url
 * @param {string} key the publishable key
 * @param {{ fetch?: typeof fetch }} [global] options of the client's requests
 */
export function connector(url, key, global) {
  return async (company) => {
    const supabase = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
      global,
    });
    const { data, error } = await supabase.auth.signInWithPassword({
      email: `${company}.dispatcher@example.com`,
      password: PASSWORD,
    });
    if (error) return { error: { code: error.code ?? error.status } };
    return {
      supabase,
      userId: data.user.id,
      // This session only: the default would sign out every visitor using the same login.
      signOut: () => supabase.auth.signOut({ scope: 'local' }),
    };
  };
}

async function main() {
  const [url, key] = await readSettings();
  const failures = await seed(connector(url, key), (line) => console.log(line));
  if (failures > 0) {
    console.error(`${failures} of ${SAMPLES.length} sample files failed`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  await main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
