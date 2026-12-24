import { describe, expect, it } from 'vitest';
import { excerpt } from './rules';

describe('excerpt', () => {
  it('leaves a short message alone, on one line', () => {
    expect(excerpt('Water under\n\nthe  sink.')).toBe('Water under the sink.');
  });

  it('cuts at 140 characters and says so', () => {
    expect(excerpt('a'.repeat(140))).toBe('a'.repeat(140));
    expect(excerpt('a'.repeat(141))).toBe(`${'a'.repeat(140)}…`);
  });

  it('does not cut a character in half', () => {
    expect(excerpt('\u{1F527}'.repeat(141))).toBe(`${'\u{1F527}'.repeat(140)}…`);
  });
});
