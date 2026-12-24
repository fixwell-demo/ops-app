import { describe, expect, it } from 'vitest';
import { loginSchema, nextParamSchema } from './schemas';

const valid = { email: 'a@example.com', password: 'x' };

describe('loginSchema', () => {
  it('accepts an email and a password, trimming the email only', () => {
    const parsed = loginSchema.parse({ email: ' a@example.com ', password: ' p ' });

    expect(parsed).toEqual({ email: 'a@example.com', password: ' p ' });
  });

  it.each([
    ['not an email', { ...valid, email: 'nope' }],
    ['an overlong email', { ...valid, email: `${'a'.repeat(320)}@example.com` }],
    ['an empty password', { ...valid, password: '' }],
    ['a password over 200 characters', { ...valid, password: 'x'.repeat(201) }],
    ['missing fields', {}],
    ['fields that are not text', { email: null, password: null }],
  ])('rejects %s', (_name, input) => {
    expect(loginSchema.safeParse(input).success).toBe(false);
  });

  it('accepts a password of 200 characters', () => {
    expect(loginSchema.safeParse({ ...valid, password: 'x'.repeat(200) }).success).toBe(true);
  });
});

describe('nextParamSchema', () => {
  it('keeps a string and drops anything else', () => {
    expect(nextParamSchema.parse('/jobs')).toBe('/jobs');
    expect(nextParamSchema.parse(['/jobs', '/x'])).toBeUndefined();
    expect(nextParamSchema.parse(undefined)).toBeUndefined();
    expect(nextParamSchema.parse(`/${'a'.repeat(2000)}`)).toBeUndefined();
  });
});
