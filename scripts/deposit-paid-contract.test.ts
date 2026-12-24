// contracts/deposit.paid.json against events of the shape `apply_stripe_event` builds (the pgTAP
// test of the deposits asserts that shape).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { schemaErrors } from './verify-deployment.mjs';

const schema = JSON.parse(readFileSync('contracts/deposit.paid.json', 'utf8'));
const customer = schema.properties.data.properties.customer;

const event = (data: object = {}, envelope: object = {}) => ({
  id: '0f0e0d0c-0000-4000-8000-000000000001',
  type: 'deposit.paid',
  version: 1,
  occurred_at: '2026-12-24T09:30:00.000Z',
  source: 'ops-app',
  data: {
    deposit_id: '0f0e0d0c-0000-4000-8000-000000000002',
    job_id: '0f0e0d0c-0000-4000-8000-000000000003',
    company: 'fixwell',
    amount_minor: 15000,
    fee_minor: 1500,
    currency: 'eur',
    customer: 'R*** S***',
    ...data,
  },
  ...envelope,
});

describe('contracts/deposit.paid.json', () => {
  it('accepts the event of a paid deposit, with and without a customer', () => {
    expect(schemaErrors(schema, event())).toEqual([]);
    expect(schemaErrors(schema, event({ customer: null }))).toEqual([]);
  });

  it.each([
    ['another type', event({}, { type: 'deposit.released' }), '$.type const'],
    ['another version', event({}, { version: 2 }), '$.version const'],
    ['another currency', event({ currency: 'usd' }), '$.data.currency const'],
    ['an amount as text', event({ amount_minor: '15000' }), '$.data.amount_minor type'],
    ['an amount too small', event({ amount_minor: 499 }), '$.data.amount_minor minimum'],
    ['an email address', event({ email: 'a@example.com' }), '$.data.email not allowed'],
    ['a field beside data', event({}, { note: 'x' }), '$.note not allowed'],
  ])('refuses %s', (_name, value, error) => {
    expect(schemaErrors(schema, value)).toContain(error);
  });

  it.each(['deposit_id', 'customer', 'company'])('requires data.%s', (field) => {
    const value = event();
    delete (value.data as Record<string, unknown>)[field];

    expect(schemaErrors(schema, value)).toContain(`$.data.${field} missing`);
  });

  it('has additionalProperties false on every object', () => {
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.data.additionalProperties).toBe(false);
  });

  // private.mask_name: the first letter of the first two words, "***" for anything else.
  it.each(['R*** S***', 'A***', '***', '*** P***'])('takes the masked name "%s"', (name) => {
    expect(schemaErrors(schema, event({ customer: name }))).toEqual([]);
  });

  it.each(['Robin Sample', 'R. S.', 'Ro*** S***', 'R*** S*** T***', 'é***', ''])(
    'refuses the name "%s"',
    (name) => {
      expect(new RegExp(customer.pattern).test(name)).toBe(false);
      expect(schemaErrors(schema, event({ customer: name }))).not.toEqual([]);
    },
  );
});
