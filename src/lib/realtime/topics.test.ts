import { describe, expect, it } from 'vitest';
import { JOB_CHANGED_EVENT, jobsTopic, parseJobChange } from './topics';

const companyId = '11111111-0000-4000-8000-000000000000';
const jobId = '11111111-2222-4000-8000-000000000001';
const payload = { job_id: jobId, op: 'UPDATE', status: 'assigned' };

describe('jobsTopic', () => {
  it('names the private channel of a company', () => {
    expect(jobsTopic(companyId)).toBe(`company:${companyId}:jobs`);
    expect(JOB_CHANGED_EVENT).toBe('job_changed');
  });
});

describe('parseJobChange', () => {
  const change = { jobId, op: 'UPDATE', status: 'assigned' };

  it('reads a change', () => {
    expect(parseJobChange(payload)).toEqual(change);
  });

  it('tolerates the message id that realtime.send adds', () => {
    expect(parseJobChange({ ...payload, id: 'b0f7c1de-9a3e-4a51-8f5e-0d6a3f1c2b10' })).toEqual(
      change,
    );
  });

  it.each(['INSERT', 'UPDATE', 'DELETE'])('accepts %s', (op) => {
    expect(parseJobChange({ ...payload, op })?.op).toBe(op);
  });

  it('accepts a change without a status', () => {
    expect(parseJobChange({ ...payload, status: null })?.status).toBeNull();
  });

  it.each([
    ['a job id that is not a uuid', { ...payload, job_id: '42' }],
    ['an unknown op', { ...payload, op: 'TRUNCATE' }],
    ['an unknown status', { ...payload, status: 'paused' }],
    ['no job id', { op: 'UPDATE', status: 'done' }],
    ['no op', { job_id: jobId, status: 'done' }],
    ['no status', { job_id: jobId, op: 'UPDATE' }],
    ['a string', 'job_changed'],
    ['null', null],
    ['undefined', undefined],
    ['an array', [payload]],
  ])('rejects %s', (_, value) => {
    expect(parseJobChange(value)).toBeNull();
  });
});
