import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inquiryCreatedSchema } from '../supabase/functions/_shared/inquiry-event.ts';
import { verifySignature } from '../supabase/functions/_shared/signature.ts';
import { buildRequest, readOptions } from './send-inquiry.mjs';

const SECRET = 'test-secret-not-real';
const DIR = new URL('../fixtures/inquiry.created/', import.meta.url);
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`${name}.json`, DIR), 'utf8'));
const NOW = new Date('2026-12-24T10:00:00Z');

async function verified(request: ReturnType<typeof buildRequest>) {
  return verifySignature({
    secret: SECRET,
    timestamp: request.headers['X-Fixwell-Timestamp'],
    signature: request.headers['X-Fixwell-Signature'],
    rawBody: new TextEncoder().encode(request.body),
    nowSeconds: NOW.getTime() / 1000,
  });
}

const send = (over: object = {}) =>
  buildRequest({ event: fixture('plumbing'), secret: SECRET, now: NOW, ...over });

describe('readOptions', () => {
  it('has a local default URL', () => {
    expect(readOptions(['--fixture', 'plumbing'])).toEqual({
      fixture: 'plumbing',
      url: 'http://127.0.0.1:54321/functions/v1/inbound-inquiry',
      badSignature: false,
      stale: false,
      repeat: 1,
      keepId: false,
    });
  });

  it('reads every flag', () => {
    const argv = '--fixture minimal --url http://x --bad-signature --stale --repeat 3 --keep-id';

    expect(readOptions(argv.split(' '))).toEqual({
      fixture: 'minimal',
      url: 'http://x',
      badSignature: true,
      stale: true,
      repeat: 3,
      keepId: true,
    });
  });

  it.each([
    [],
    ['--fixture', '../../.env'],
    ['--fixture', 'plumbing', '--repeat', '0'],
    ['--fixture', 'plumbing', '--repeat', 'many'],
    ['--fixture', 'plumbing', '--nope'],
  ])('refuses %j', (...argv) => {
    expect(() => readOptions(argv)).toThrow();
  });
});

describe('buildRequest', () => {
  it('signs what it sends, as the function verifies it', async () => {
    const request = send();

    expect(await verified(request)).toEqual({ ok: true });
    expect(request.headers['X-Fixwell-Event']).toBe('inquiry.created');
    expect(request.headers['Content-Type']).toBe('application/json');
    expect(request.headers['X-Fixwell-Delivery']).not.toBe(send().headers['X-Fixwell-Delivery']);
  });

  it('gives each send a new event id and time, unless the id is kept', () => {
    const first = JSON.parse(send().body);

    expect(first.id).not.toBe(fixture('plumbing').id);
    expect(first.id).not.toBe(JSON.parse(send().body).id);
    expect(first.occurred_at).toBe(NOW.toISOString());
    expect(JSON.parse(send({ keepId: true }).body)).toEqual(fixture('plumbing'));
  });

  it('can send a wrong signature or an old timestamp', async () => {
    expect(await verified(send({ badSignature: true }))).toEqual({
      ok: false,
      reason: 'mismatch',
    });
    expect(await verified(send({ stale: true }))).toEqual({ ok: false, reason: 'stale' });
  });
});

describe('fixtures', () => {
  const names = readdirSync(DIR).map((file) => file.replace('.json', ''));

  it.each(names)('%s is fictional and as valid as its name says', (name) => {
    const event = fixture(name);

    expect(inquiryCreatedSchema.safeParse(event).success).toBe(!name.startsWith('invalid'));
    expect(event.data.email).toMatch(/@example\.com$/);
    if (event.data.phone) expect(event.data.phone).toMatch(/555-01\d\d$/);
  });
});
