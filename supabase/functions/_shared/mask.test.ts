import { describe, expect, it } from 'vitest';
import { maskEmail, maskName, maskPhone } from './mask.ts';

describe('maskName', () => {
  it.each([
    ['Avery Pemberton', 'A*** P***'],
    ['  Avery   van  Pemberton ', 'A*** v*** P***'],
    ['A', 'A***'],
    ['\u{1F600} Lee', '\u{1F600}*** L***'],
    ['', '***'],
    ['   ', '***'],
  ])('masks %j', (name, masked) => {
    expect(maskName(name)).toBe(masked);
  });

  it('stays short whatever it is given', () => {
    expect(maskName('ab '.repeat(500)).length).toBeLessThan(40);
  });
});

describe('maskEmail', () => {
  it.each([
    ['avery.pemberton@example.com', 'a***@e***.com'],
    // A family's own domain would give the surname back.
    ['a@pemberton-family.example', 'a***@p***.example'],
    ['avery@mail.pemberton.co.uk', 'a***@m***.uk'],
    ['avery@pemberton', 'a***@p***'],
    ['a@b@example.com', 'a***@e***.com'],
    ['@example.com', '***@e***.com'],
    ['avery@', '***'],
    ['avery', '***'],
    ['', '***'],
  ])('masks %j', (email, masked) => {
    expect(maskEmail(email)).toBe(masked);
  });
});

describe('maskPhone', () => {
  it.each([
    ['555-0134', '***34'],
    ['+1 (555) 01 34', '***34'],
    ['5', '***'],
    ['call me', '***'],
    ['', '***'],
    [null, null],
  ])('masks %j', (phone, masked) => {
    expect(maskPhone(phone)).toBe(masked);
  });
});
