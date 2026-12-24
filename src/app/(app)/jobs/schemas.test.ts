import { describe, expect, it } from 'vitest';
import { progressSchema, statusFilterSchema, updateJobSchema } from './schemas';

const ID = '11111111-2222-4000-8000-000000000001';
const TECH = '11111111-0000-4000-8000-000000000004';
const valid = {
  id: ID,
  title: 'Fix the sink',
  serviceType: 'plumbing',
  address: '1 Quay, Northbay',
  scheduledFor: '2027-07-15T10:30',
  assignedTo: TECH,
  status: 'assigned',
  updatedAt: '2027-07-01T09:30:00.123456+00:00',
};
const accepts = (change: Partial<Record<keyof typeof valid, unknown>>) =>
  updateJobSchema.safeParse({ ...valid, ...change }).success;

describe('updateJobSchema', () => {
  it('reads the schedule as Northbay time and stores UTC', () => {
    expect(updateJobSchema.parse(valid)).toEqual({
      ...valid,
      scheduledFor: '2027-07-15T07:30:00.000Z',
    });
  });

  it('turns an empty schedule and assignee into null', () => {
    expect(updateJobSchema.parse({ ...valid, scheduledFor: '', assignedTo: '' })).toMatchObject({
      scheduledFor: null,
      assignedTo: null,
    });
  });

  it('keeps to the bounds, enums and ids', () => {
    expect(accepts({ title: 'a'.repeat(200) })).toBe(true);
    expect(accepts({ title: 'a'.repeat(201) })).toBe(false);
    expect(accepts({ title: ' ' })).toBe(false);
    expect(accepts({ address: 'a'.repeat(500) })).toBe(true);
    expect(accepts({ address: 'a'.repeat(501) })).toBe(false);
    expect(accepts({ id: '1' })).toBe(false);
    expect(accepts({ assignedTo: 'sam' })).toBe(false);
    expect(accepts({ scheduledFor: 'tomorrow' })).toBe(false);
    expect(accepts({ serviceType: 'roofing' })).toBe(false);
    expect(accepts({ status: 'paused' })).toBe(false);
  });
});

describe('progressSchema', () => {
  const { updatedAt } = valid;

  it('accepts the two steps forward, with notes', () => {
    expect(
      progressSchema.parse({ id: ID, status: 'in_progress', notes: 'a\r\nb', updatedAt }),
    ).toEqual({
      updatedAt,
      id: ID,
      status: 'in_progress',
      notes: 'a\nb',
    });
    expect(progressSchema.safeParse({ id: ID, status: 'done', notes: '', updatedAt }).success).toBe(
      true,
    );
  });

  it('rejects other statuses and long notes', () => {
    for (const status of ['scheduled', 'assigned', 'cancelled']) {
      expect(progressSchema.safeParse({ id: ID, status, notes: '', updatedAt }).success).toBe(
        false,
      );
    }
    expect(
      progressSchema.safeParse({ id: ID, status: 'done', notes: 'a'.repeat(5001), updatedAt })
        .success,
    ).toBe(false);
  });
});

describe('statusFilterSchema', () => {
  it('ignores a status it does not know', () => {
    expect(statusFilterSchema.parse('in_progress')).toBe('in_progress');
    expect(statusFilterSchema.parse('new')).toBeUndefined();
  });
});
