import { crc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { DEMO_PASSWORD } from '../src/lib/auth/demo-logins';
import { PASSWORD, PNG, rowFor, SAMPLES, samplePdf, settingsFrom } from './seed-job-files.mjs';

/** The chunk types of a PNG, each checked against its CRC. */
function chunks(png: Buffer) {
  const types: string[] = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    const end = at + 8 + length;
    expect(png.readUInt32BE(end)).toBe(crc32(png.subarray(at + 4, end)));
    types.push(png.toString('latin1', at + 4, at + 8));
    at = end + 4;
  }
  return types;
}

describe('the sample files', () => {
  it('are a PNG and a PDF for each of the two companies, each with its own id', () => {
    expect(SAMPLES.map((s) => `${s.company} ${s.ext}`)).toEqual([
      'fixwell png',
      'fixwell pdf',
      'harbourline png',
      'harbourline pdf',
    ]);
    expect(new Set(SAMPLES.map((s) => s.fileId)).size).toBe(SAMPLES.length);
  });

  it('include a whole PNG of image chunks only, with no metadata', () => {
    expect(PNG.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(chunks(PNG)).toEqual(['IHDR', 'IDAT', 'IEND']);
  });

  it('include a one-page PDF whose cross-reference table points at its objects', () => {
    const pdf = samplePdf().toString('latin1');
    expect(pdf.startsWith('%PDF-1.4\n')).toBe(true);
    expect(pdf.endsWith('%%EOF\n')).toBe(true);
    expect(pdf).toContain('/Count 1');
    expect(pdf).not.toContain('/Info');

    const xref = Number(/startxref\n(\d+)\n/.exec(pdf)?.[1]);
    expect(pdf.slice(xref, xref + 5)).toBe('xref\n');
    const offsets = [...pdf.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    expect(offsets.length).toBeGreaterThan(0);
    offsets.forEach((offset, i) => {
      expect(pdf.slice(offset).startsWith(`${i + 1} 0 obj\n`)).toBe(true);
    });
  });
});

describe('rowFor', () => {
  it('builds the row whose path the database accepts', () => {
    const [sample] = SAMPLES;
    expect(rowFor(sample, 'a-user')).toEqual({
      id: sample.fileId,
      company_id: sample.companyId,
      job_id: sample.jobId,
      object_path: `${sample.companyId}/${sample.jobId}/${sample.fileId}.png`,
      original_name: sample.name,
      content_type: 'image/png',
      size_bytes: PNG.length,
      uploaded_by: 'a-user',
    });
  });

  it('gives the size of the bytes that are uploaded', () => {
    const sample = SAMPLES[1];
    expect(rowFor(sample, 'a-user').size_bytes).toBe(samplePdf().length);
  });
});

describe('the demo sign-in', () => {
  it('uses the published demo password', () => {
    expect(PASSWORD).toBe(DEMO_PASSWORD);
  });
});

describe('the settings', () => {
  const file = 'SUPABASE_URL=http://127.0.0.1:1\nSUPABASE_PUBLISHABLE_KEY=from-file\n';

  it('are read from the env file under the names the app uses', () => {
    expect(settingsFrom({}, file)).toEqual(['http://127.0.0.1:1', 'from-file']);
  });

  it('come from the environment first', () => {
    expect(settingsFrom({ SUPABASE_PUBLISHABLE_KEY: 'from-env' }, file)).toEqual([
      'http://127.0.0.1:1',
      'from-env',
    ]);
  });

  it('are asked for by name when one is missing', () => {
    expect(() => settingsFrom({}, '')).toThrow('SUPABASE_URL is not set. Run: npm run env:local');
  });
});
