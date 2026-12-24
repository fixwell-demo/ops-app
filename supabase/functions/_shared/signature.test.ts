import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sign, verifySignature } from './signature.ts';

const SECRET = 'test-secret-not-real';
const NOW = 1_800_000_000;
const bytes = (text: string) => new TextEncoder().encode(text);
const BODY = bytes('{"a":1,"b":2}');

async function signed(over: Partial<Parameters<typeof verifySignature>[0]> = {}) {
  return verifySignature({
    secret: SECRET,
    timestamp: String(NOW),
    signature: await sign(SECRET, String(NOW), BODY),
    rawBody: BODY,
    nowSeconds: NOW,
    ...over,
  });
}

describe('sign', () => {
  it('is HMAC-SHA256 over "<timestamp>." and the raw bytes, as lowercase hex', async () => {
    const raw = new Uint8Array([0, 255, 10, 13, 123]);
    const expected = createHmac('sha256', SECRET).update('42.').update(raw).digest('hex');

    expect(await sign(SECRET, '42', raw)).toBe(`sha256=${expected}`);
  });

  it('refuses an empty secret', async () => {
    await expect(sign('', '42', BODY)).rejects.toThrow();
  });
});

describe('verifySignature', () => {
  it('accepts a fresh, correct signature', async () => {
    expect(await signed()).toEqual({ ok: true });
  });

  it.each([{ timestamp: null }, { signature: null }])('reports missing for %j', async (over) => {
    expect(await signed(over)).toEqual({ ok: false, reason: 'missing' });
  });

  it('requires the sha256= prefix, 64 characters and lower case', async () => {
    const good = await sign(SECRET, String(NOW), BODY);
    const hex = good.slice('sha256='.length);
    const bad = [
      hex,
      `SHA256=${hex}`,
      `sha1=${hex}`,
      `sha256=${hex.toUpperCase()}`,
      `sha256=${hex.slice(0, 63)}`,
      `sha256=${hex}0`,
      `sha256=${hex.slice(0, 63)}g`,
      ` ${good}`,
      `${good} `,
      '',
    ];

    for (const signature of bad) {
      expect(await signed({ signature }), signature).toEqual({ ok: false, reason: 'malformed' });
    }
  });

  it.each(['', 'abc', '12.5', '-5', '+5', ' 5', '5e3', '0x10'])(
    'calls the timestamp %j malformed',
    async (timestamp) => {
      expect(await signed({ timestamp })).toEqual({ ok: false, reason: 'malformed' });
    },
  );

  it.each([
    [-301, false],
    [-300, true],
    [300, true],
    [301, false],
  ])('with the sender %i seconds off the clock, accepted: %s', async (offset, accepted) => {
    const timestamp = String(NOW + offset);
    const result = await signed({ timestamp, signature: await sign(SECRET, timestamp, BODY) });

    expect(result).toEqual(accepted ? { ok: true } : { ok: false, reason: 'stale' });
  });

  it('takes the tolerance from the caller', async () => {
    expect(await signed({ nowSeconds: NOW + 11, toleranceSeconds: 10 })).toEqual({
      ok: false,
      reason: 'stale',
    });
  });

  it('refuses a signature made for another timestamp', async () => {
    const signature = await sign(SECRET, String(NOW - 1), BODY);

    expect(await signed({ signature })).toEqual({ ok: false, reason: 'mismatch' });
  });

  it('refuses another secret', async () => {
    const signature = await sign('other-secret-not-real', String(NOW), BODY);

    expect(await signed({ signature })).toEqual({ ok: false, reason: 'mismatch' });
  });

  // The signature covers bytes, not the JSON value they spell.
  it('verifies a body only against its own bytes', async () => {
    const pretty = bytes('{\n  "b": 2,\n  "a": 1\n}\n');

    expect(await signed({ rawBody: pretty })).toEqual({ ok: false, reason: 'mismatch' });
    expect(
      await signed({ rawBody: pretty, signature: await sign(SECRET, String(NOW), pretty) }),
    ).toEqual({ ok: true });
  });

  it('refuses a body with something appended', async () => {
    expect(await signed({ rawBody: bytes('{"a":1,"b":2} ') })).toEqual({
      ok: false,
      reason: 'mismatch',
    });
  });
});
