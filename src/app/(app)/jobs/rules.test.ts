import { describe, expect, it } from 'vitest';
import { nextProgressStep, statusForAssignee } from './rules';

describe('statusForAssignee', () => {
  it.each([
    ['scheduled', 'tech', 'assigned'],
    ['assigned', null, 'scheduled'],
    ['scheduled', null, 'scheduled'],
    ['assigned', 'tech', 'assigned'],
    ['in_progress', null, 'in_progress'],
    ['done', 'tech', 'done'],
    ['cancelled', 'tech', 'cancelled'],
  ] as const)('%s with assignee %s becomes %s', (status, assignee, expected) => {
    expect(statusForAssignee(status, assignee)).toBe(expected);
  });
});

describe('nextProgressStep', () => {
  it('offers only the next step forward', () => {
    expect(nextProgressStep('assigned')).toEqual({ status: 'in_progress', label: 'Start job' });
    expect(nextProgressStep('in_progress')).toEqual({ status: 'done', label: 'Mark done' });
    expect(nextProgressStep('scheduled')).toBeNull();
    expect(nextProgressStep('done')).toBeNull();
    expect(nextProgressStep('cancelled')).toBeNull();
  });
});
