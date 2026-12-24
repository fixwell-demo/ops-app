import { describe, expect, it } from 'vitest';
import {
  createInquirySchema,
  createJobSchema,
  inquiryIdSchema,
  statusFilterSchema,
  updateStatusSchema,
} from './schemas';

const ID = '11111111-1111-4000-8000-000000000001';
const valid = {
  customerName: 'Avery Pemberton',
  customerEmail: 'avery.pemberton@example.com',
  customerPhone: '555-0110',
  serviceType: 'plumbing',
  source: 'phone',
  message: 'Water under the sink.',
};
const accepts = (change: Partial<Record<keyof typeof valid, unknown>>) =>
  createInquirySchema.safeParse({ ...valid, ...change }).success;

describe('createInquirySchema', () => {
  it('accepts a complete inquiry and trims it', () => {
    expect(createInquirySchema.parse({ ...valid, customerName: '  Avery  ' })).toEqual({
      ...valid,
      customerName: 'Avery',
    });
  });

  it.each(['', '   ', null])('turns an empty email or phone (%j) into null', (empty) => {
    expect(
      createInquirySchema.parse({ ...valid, customerEmail: empty, customerPhone: empty }),
    ).toMatchObject({ customerEmail: null, customerPhone: null });
  });

  // The same addresses the browser's email field and the inbound webhook take.
  it.each(['a&b@example.com', 'a/b@example.com', 'a#b@example.com', 'a=b@example.com'])(
    'accepts the address %s',
    (customerEmail) => {
      expect(accepts({ customerEmail })).toBe(true);
    },
  );

  it.each(['a b@x.com', '<x>@x.com'])('refuses the address %s', (customerEmail) => {
    expect(accepts({ customerEmail })).toBe(false);
  });

  it('keeps to the database bounds', () => {
    expect(accepts({ customerName: 'a'.repeat(200) })).toBe(true);
    expect(accepts({ customerName: 'a'.repeat(201) })).toBe(false);
    expect(accepts({ customerName: ' ' })).toBe(false);
    expect(accepts({ customerPhone: '5'.repeat(40) })).toBe(true);
    expect(accepts({ customerPhone: '5'.repeat(41) })).toBe(false);
    expect(accepts({ customerEmail: `${'a'.repeat(309)}@example.com` })).toBe(false);
    expect(accepts({ customerEmail: 'not-an-address' })).toBe(false);
    expect(accepts({ message: 'a'.repeat(5000) })).toBe(true);
    expect(accepts({ message: 'a'.repeat(5001) })).toBe(false);
    expect(accepts({ message: '' })).toBe(false);
    expect(accepts({ message: null })).toBe(false);
  });

  it('counts a line break once, however the browser sends it', () => {
    expect(createInquirySchema.parse({ ...valid, message: 'a\r\nb' }).message).toBe('a\nb');
  });

  it('only accepts the enum values', () => {
    expect(accepts({ serviceType: 'roofing' })).toBe(false);
    expect(accepts({ source: 'fax' })).toBe(false);
  });
});

describe('the other inquiry inputs', () => {
  it('requires uuid ids', () => {
    expect(inquiryIdSchema.safeParse(ID).success).toBe(true);
    expect(inquiryIdSchema.safeParse('1').success).toBe(false);
  });

  it('checks a status change', () => {
    const change = { id: ID, status: 'closed', updatedAt: '2027-07-01T09:30:00.123456+00:00' };
    const accepts = (other: object) =>
      updateStatusSchema.safeParse({ ...change, ...other }).success;

    expect(updateStatusSchema.parse(change)).toEqual(change);
    expect(accepts({ status: 'lost' })).toBe(false);
    expect(accepts({ id: 'x' })).toBe(false);
    expect(accepts({ updatedAt: undefined })).toBe(false);
    expect(accepts({ updatedAt: '2027-07-01' })).toBe(false);
  });

  it('requires a title and an address for a job', () => {
    const job = { inquiryId: ID, title: 'Fix the sink', address: '1 Quay, Northbay' };
    expect(createJobSchema.safeParse(job).success).toBe(true);
    expect(createJobSchema.safeParse({ ...job, address: ' ' }).success).toBe(false);
    expect(createJobSchema.safeParse({ ...job, address: 'a'.repeat(501) }).success).toBe(false);
    expect(createJobSchema.safeParse({ ...job, title: 'a'.repeat(201) }).success).toBe(false);
  });

  it('ignores a status filter it does not know', () => {
    expect(statusFilterSchema.parse('new')).toBe('new');
    expect(statusFilterSchema.parse('lost')).toBeUndefined();
    expect(statusFilterSchema.parse(['new', 'closed'])).toBeUndefined();
    expect(statusFilterSchema.parse(undefined)).toBeUndefined();
  });
});
