import { describe, expect, it } from 'vitest';
import { safeNextPath } from './next-path';

describe('safeNextPath', () => {
  it.each(['/', '/jobs', '/jobs/123?tab=notes', '/inquiries?status=new#top', '/jobs?q=%2F%2Fx'])(
    'keeps %s',
    (value) => {
      expect(safeNextPath(value, '/fallback')).toBe(value);
    },
  );

  it.each<[string, unknown]>([
    ['an absolute URL', 'https://evil.example'],
    ['a protocol-relative URL', '//evil.example'],
    ['a backslash after the slash', '/\\evil.example'],
    ['a backslash later on', '/jobs\\..\\x'],
    // Stays on this origin as written, but turns into "//evil.example" if anything
    // decodes it once. No route starts like that, so it is refused.
    ['encoded slashes after the slash', '/%2F%2Fevil.example'],
    ['an encoded backslash after the slash', '/%5Cevil.example'],
    ['dot segments that leave a double slash', '/..//evil.example'],
    ['encoded dot segments that leave a double slash', '/%2e%2e//evil.example'],
    ['a script URL', 'javascript:alert(1)'],
    ['a relative path', 'jobs'],
    ['a tab between slashes', '/\t/evil.example'],
    ['a newline', '/jobs\nSet-Cookie: a=b'],
    ['a NUL byte', '/jobs\u0000'],
    ['an empty string', ''],
    ['an array', ['/jobs']],
    ['undefined', undefined],
    ['null', null],
    ['a number', 1],
  ])('refuses %s', (_label, value) => {
    expect(safeNextPath(value, '/fallback')).toBe('/fallback');
  });
});
