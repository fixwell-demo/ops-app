import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inquiryCreatedSchema, toInquiryRow } from './inquiry-event.ts';

const contract = JSON.parse(
  readFileSync(new URL('../../../contracts/inquiry.created.json', import.meta.url), 'utf8'),
);

const event = () => ({
  id: '0f0e0d0c-0000-4000-8000-000000000001',
  type: 'inquiry.created',
  version: 1,
  occurred_at: '2026-12-24T09:30:00Z',
  source: 'website',
  data: {
    inquiry_id: 42,
    name: 'Avery Pemberton',
    email: 'avery@example.com',
    phone: '555-0134',
    service: 'plumbing',
    message: 'The kitchen tap drips.',
    preferred_date: '2027-01-05',
    postcode: 'NB1 2AB',
    consent: true,
    page_url: 'https://site.example.com/contact',
  },
});

type Loose = Record<string, unknown> & { data: Record<string, unknown> };
const changed = (change: (value: Loose) => void) => {
  const value = event() as unknown as Loose;
  change(value);
  return inquiryCreatedSchema.safeParse(value).success;
};

describe('inquiryCreatedSchema', () => {
  it('accepts a full event', () => {
    expect(inquiryCreatedSchema.parse(event())).toEqual(event());
  });

  it.each(contract.required as string[])('requires %s', (field) => {
    expect(changed((e) => delete e[field])).toBe(false);
  });

  it.each(contract.properties.data.required as string[])('requires data.%s', (field) => {
    expect(changed((e) => delete e.data[field])).toBe(false);
  });

  it('knows exactly the fields of the contract', () => {
    expect(Object.keys(inquiryCreatedSchema.shape)).toEqual(Object.keys(contract.properties));
    expect(Object.keys(inquiryCreatedSchema.shape.data.shape)).toEqual(
      Object.keys(contract.properties.data.properties),
    );
  });

  it('takes the optional fields absent or null', () => {
    for (const field of ['phone', 'preferred_date', 'postcode', 'page_url']) {
      expect(
        changed((e) => delete e.data[field]),
        field,
      ).toBe(true);
      expect(
        changed((e) => (e.data[field] = null)),
        field,
      ).toBe(true);
    }
  });

  it('refuses extra properties', () => {
    expect(changed((e) => (e.extra = 1))).toBe(false);
    expect(changed((e) => (e.data.extra = 1))).toBe(false);
  });

  it('requires consent to be true', () => {
    for (const consent of [false, 'true', 1, null]) {
      expect(changed((e) => (e.data.consent = consent))).toBe(false);
    }
  });

  it.each([
    ['id', 'not-a-uuid'],
    ['type', 'inquiry.updated'],
    ['version', 2],
    ['version', '1'],
    ['occurred_at', 'yesterday'],
    ['occurred_at', '2026-12-24'],
    ['source', 'fax'],
  ])('refuses %s = %j', (field, value) => {
    expect(changed((e) => (e[field] = value))).toBe(false);
  });

  it.each(['website', 'email', 'voice'])('accepts the source %s', (source) => {
    expect(changed((e) => (e.source = source))).toBe(true);
  });

  it.each(['name', 'email', 'phone', 'message', 'postcode', 'page_url'])(
    'caps data.%s where the contract does',
    (field) => {
      const max: number = contract.properties.data.properties[field].maxLength;
      const ofLength = (length: number) => {
        if (field === 'email')
          return `${'a'.repeat(60)}@${'b.'.repeat(length)}`.slice(0, length - 4) + '.com';
        if (field === 'page_url') return 'https://example.com/'.padEnd(length, 'a');
        return 'a'.repeat(length);
      };

      expect(changed((e) => (e.data[field] = ofLength(max)))).toBe(true);
      expect(changed((e) => (e.data[field] = ofLength(max + 1)))).toBe(false);
    },
  );

  // JSON Schema and the database count characters, not UTF-16 units.
  it('counts an emoji as one character', () => {
    expect(changed((e) => (e.data.name = '\u{1F600}'.repeat(120)))).toBe(true);
    expect(changed((e) => (e.data.name = '\u{1F600}'.repeat(121)))).toBe(false);
  });

  it('refuses empty required strings', () => {
    for (const field of ['name', 'email', 'message']) {
      expect(
        changed((e) => (e.data[field] = '')),
        field,
      ).toBe(false);
    }
  });

  // The contract says "format": "email", which is wider than zod's default.
  it.each([
    'a&b@example.com',
    'a/b@example.com',
    'a%b@example.com',
    'a#b@example.com',
    'a=b@example.com',
    'user@xn--e1afmkfd.xn--p1ai',
  ])('accepts the address %s', (email) => {
    expect(changed((e) => (e.data.email = email))).toBe(true);
  });

  it.each(['a b@x.com', '<x>@x.com'])('refuses the address %s', (email) => {
    expect(changed((e) => (e.data.email = email))).toBe(false);
  });

  it.each([
    ['inquiry_id', 0],
    ['inquiry_id', 1.5],
    ['inquiry_id', '1'],
    ['email', 'not-an-email'],
    ['service', 'appliance_repair'],
    ['preferred_date', '05/01/2027'],
    ['page_url', 'not a url'],
  ])('refuses data.%s = %j', (field, value) => {
    expect(changed((e) => (e.data[field] = value))).toBe(false);
  });
});

describe('toInquiryRow', () => {
  const row = (change: (value: Loose) => void = () => {}) => {
    const value = event() as unknown as Loose;
    change(value);
    return toInquiryRow(inquiryCreatedSchema.parse(value));
  };

  it('maps the event to the columns of an inquiry', () => {
    expect(row()).toEqual({
      source: 'form',
      service_type: 'plumbing',
      customer_name: 'Avery Pemberton',
      customer_email: 'avery@example.com',
      customer_phone: '555-0134',
      message: 'The kitchen tap drips.\n\nPreferred date: 2027-01-05\nPostcode: NB1 2AB',
    });
  });

  const tap = 'The kitchen tap drips.';
  it.each<[string | null | undefined, string | null | undefined, string]>([
    ['2027-01-05', 'NB1 2AB', `${tap}\n\nPreferred date: 2027-01-05\nPostcode: NB1 2AB`],
    ['2027-01-05', undefined, `${tap}\n\nPreferred date: 2027-01-05`],
    [null, 'NB1 2AB', `${tap}\n\nPostcode: NB1 2AB`],
    [undefined, undefined, tap],
    [null, null, tap],
    [null, '  ', tap],
  ])('with date %j and postcode %j stores the message %j', (date, postcode, message) => {
    const stored = row((e) => {
      e.data.preferred_date = date;
      e.data.postcode = postcode;
    });

    expect(stored.message).toBe(message);
  });

  it('keeps the longest message within the 5000 characters of the table', () => {
    const stored = row((e) => {
      e.data.message = '\u{1F600}'.repeat(2000);
      e.data.postcode = 'x'.repeat(16);
    });

    expect([...stored.message].length).toBeLessThanOrEqual(5000);
  });

  it.each([
    ['website', 'form'],
    ['email', 'email'],
    ['voice', 'voice'],
  ])('maps the source %s to %s', (from, to) => {
    expect(row((e) => (e.source = from)).source).toBe(to);
  });

  it.each([
    ['plumbing', 'plumbing'],
    ['electrical', 'electrical'],
    ['cleaning', 'cleaning'],
    ['appliance-repair', 'appliance_repair'],
    ['other', 'other'],
  ])('maps the service %s to %s', (from, to) => {
    expect(row((e) => (e.data.service = from)).service_type).toBe(to);
  });

  it.each(['', '   ', null])('turns the phone %j into null', (phone) => {
    expect(row((e) => (e.data.phone = phone)).customer_phone).toBeNull();
  });

  it('turns an absent phone into null', () => {
    expect(row((e) => delete e.data.phone).customer_phone).toBeNull();
  });
});
