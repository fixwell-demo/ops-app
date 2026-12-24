import { describe, expect, it } from 'vitest';
import { canBecomeJob, showsJobs } from './rules';

describe('canBecomeJob', () => {
  it.each([
    ['new', true],
    ['in_review', true],
    ['converted', false],
    ['closed', false],
  ] as const)('%s: %s', (status, expected) => {
    expect(canBecomeJob(status)).toBe(expected);
  });
});

describe('showsJobs', () => {
  it('hides the jobs of a closed inquiry only', () => {
    expect(showsJobs('converted')).toBe(true);
    expect(showsJobs('new')).toBe(true);
    expect(showsJobs('in_review')).toBe(true);
    expect(showsJobs('closed')).toBe(false);
  });
});
