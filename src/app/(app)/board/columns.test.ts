import { describe, expect, it } from 'vitest';
import { BOARD_STATUSES, recentDoneFilter } from './columns';

describe('board columns', () => {
  it('leaves cancelled jobs off the board', () => {
    expect(BOARD_STATUSES).toEqual(['scheduled', 'assigned', 'in_progress', 'done']);
  });

  it('keeps done jobs for 7 days after their last change', () => {
    expect(recentDoneFilter(Date.parse('2026-12-24T12:00:00Z'))).toBe(
      'status.neq.done,updated_at.gte.2026-12-17T12:00:00.000Z',
    );
  });
});
