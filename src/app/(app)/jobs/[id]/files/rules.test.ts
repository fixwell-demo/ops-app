import { describe, expect, it } from 'vitest';
import type { Role } from '@/lib/auth/session';
import { mayDeleteFile } from './rules';

describe('mayDeleteFile', () => {
  const cases: [Role, boolean, 'scheduled' | 'done', boolean][] = [
    ['admin', false, 'done', true],
    ['manager', false, 'done', true],
    ['dispatcher', true, 'scheduled', true],
    ['dispatcher', true, 'done', false],
    ['dispatcher', false, 'scheduled', false],
    ['technician', true, 'scheduled', true],
    ['technician', true, 'done', false],
    ['technician', false, 'scheduled', false],
  ];

  it.each(cases)('%s, own upload %s, job %s: %s', (role, own, status, allowed) => {
    expect(mayDeleteFile({ role, userId: 'me' }, own ? 'me' : 'someone', status)).toBe(allowed);
  });
});
