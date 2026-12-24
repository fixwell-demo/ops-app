import { describe, expect, it } from 'vitest';
import { approveSchema, finalTextToSend, rejectSchema, viewSchema } from './schemas';

const ID = '11111111-3333-4000-8000-000000000001';
const approve = (fields: Record<string, unknown>) =>
  approveSchema.safeParse({
    id: ID,
    finalBody: 'Hello',
    expectedToEmail: 'avery@example.com',
    ...fields,
  });
const reject = (fields: Record<string, unknown>) => rejectSchema.safeParse({ id: ID, ...fields });

describe('approveSchema', () => {
  it('turns the line breaks of a browser into one character and trims', () => {
    expect(approve({ finalBody: ' One\r\nTwo \r\n', note: '\r\na\r\nb ' }).data).toEqual({
      id: ID,
      finalBody: 'One\nTwo',
      note: 'a\nb',
      expectedToEmail: 'avery@example.com',
    });
  });

  it('counts a browser line break as one character against the limit', () => {
    const lines = `${'a\r\n'.repeat(1999)}ab`;

    expect(approve({ finalBody: lines }).success).toBe(true);
  });

  it('accepts 4000 characters and refuses 4001', () => {
    expect(approve({ finalBody: 'a'.repeat(4000) }).success).toBe(true);
    expect(approve({ finalBody: 'a'.repeat(4001) }).success).toBe(false);
  });

  it('counts characters as the database does, not UTF-16 units', () => {
    expect(approve({ finalBody: '\u{1F527}'.repeat(4000) }).success).toBe(true);
    expect(approve({ note: '\u{1F527}'.repeat(1000) }).success).toBe(true);
  });

  it('takes a note of up to 1000 characters and leaves out an empty one', () => {
    expect(approve({ note: 'n'.repeat(1000) }).success).toBe(true);
    expect(approve({ note: 'n'.repeat(1001) }).success).toBe(false);
    expect(approve({ note: '  ' }).data?.note).toBeUndefined();
    expect(approve({}).data?.note).toBeUndefined();
  });

  it('needs the address that was shown, of 1 to 320 characters', () => {
    expect(approve({ expectedToEmail: undefined }).success).toBe(false);
    expect(approve({ expectedToEmail: '  ' }).success).toBe(false);
    expect(approve({ expectedToEmail: 'a'.repeat(320) }).success).toBe(true);
    expect(approve({ expectedToEmail: 'a'.repeat(321) }).success).toBe(false);
    expect(approve({ expectedToEmail: ' a@example.com ' }).data?.expectedToEmail).toBe(
      'a@example.com',
    );
  });

  it('refuses an id that is not a uuid', () => {
    expect(approve({ id: 'x' }).success).toBe(false);
  });
});

describe('finalTextToSend', () => {
  it('sends nothing for an unchanged draft', () => {
    expect(finalTextToSend('One\nTwo', 'One\nTwo')).toBeUndefined();
    expect(finalTextToSend('One\nTwo', 'One\r\nTwo')).toBeUndefined();
  });

  it('sends nothing when only the surrounding white space differs, or all is blank', () => {
    expect(finalTextToSend('Hello', '  Hello\n\n')).toBeUndefined();
    expect(finalTextToSend(approve({ finalBody: ' \r\n\t' }).data!.finalBody, 'Hello')).toBe(
      undefined,
    );
  });

  it('sends an edited text', () => {
    expect(finalTextToSend('Hello there', 'Hello')).toBe('Hello there');
  });
});

describe('rejectSchema', () => {
  it('needs a note', () => {
    expect(reject({}).success).toBe(false);
    expect(reject({ note: ' \r\n ' }).success).toBe(false);
  });

  it('trims the note and normalises its line breaks', () => {
    expect(reject({ note: ' Out of date.\r\nDone. ' }).data?.note).toBe('Out of date.\nDone.');
  });

  it('refuses 1001 characters', () => {
    expect(reject({ note: 'n'.repeat(1000) }).success).toBe(true);
    expect(reject({ note: 'n'.repeat(1001) }).success).toBe(false);
  });
});

describe('viewSchema', () => {
  it.each([
    [undefined, 'pending'],
    ['pending', 'pending'],
    ['decided', 'decided'],
    ['approved', 'pending'],
    [['decided', 'decided'], 'pending'],
  ])('%j is %s', (value, view) => {
    expect(viewSchema.parse(value)).toBe(view);
  });
});
