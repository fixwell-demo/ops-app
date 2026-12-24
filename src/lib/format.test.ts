import { describe, expect, it } from 'vitest';
import {
  formatDate,
  formatDateTime,
  fromDateTimeInput,
  toDateTimeInput,
  formatAge,
  formatFileSize,
  formatMoney,
} from './format';

describe('display', () => {
  it('shows a stored UTC instant in Northbay time (Europe/Bucharest)', () => {
    expect(formatDateTime('2026-12-24T22:30:00+00:00')).toBe('25 Dec 2026, 00:30');
    expect(formatDateTime('2026-07-01T09:05:00Z')).toBe('1 Jul 2026, 12:05');
    expect(formatDate('2026-12-24T22:30:00Z')).toBe('25 Dec 2026');
  });
});

describe('date-time input', () => {
  it.each([
    ['2027-01-15T10:30', '2027-01-15T08:30:00.000Z'], // winter, UTC+2
    ['2027-07-15T10:30', '2027-07-15T07:30:00.000Z'], // summer, UTC+3
    // Clocks go forward on 28 March 2027 at 03:00 and back on 31 October at 04:00.
    ['2027-03-28T02:59', '2027-03-28T00:59:00.000Z'],
    ['2027-03-28T04:00', '2027-03-28T01:00:00.000Z'],
    ['2027-03-28T03:30', '2027-03-28T01:30:00.000Z'], // does not exist: moved an hour on
    ['2027-10-31T03:30', '2027-10-31T00:30:00.000Z'], // happens twice: the first one
    ['2027-10-31T04:00', '2027-10-31T02:00:00.000Z'],
  ])('reads %s as %s', (local, utc) => {
    expect(fromDateTimeInput(local)).toBe(utc);
  });

  it.each(['', 'soon', '2027-02-30T10:00', '2027-01-15T24:00', '2027-01-15', '1800-01-01T10:00'])(
    'rejects %j',
    (value) => {
      expect(fromDateTimeInput(value)).toBeNull();
    },
  );

  it('writes a stored instant back the way the input wants it', () => {
    expect(toDateTimeInput('2027-07-15T07:30:00+00:00')).toBe('2027-07-15T10:30');
    expect(toDateTimeInput('2027-01-14T22:00:00Z')).toBe('2027-01-15T00:00');
  });
});

describe('formatAge', () => {
  const now = Date.parse('2027-07-10T12:00:00Z');
  const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();

  it.each([
    [-5, 'less than a minute'],
    [59, 'less than a minute'],
    [60, '1 minute'],
    [59 * 60, '59 minutes'],
    [60 * 60, '1 hour'],
    [23 * 60 * 60, '23 hours'],
    [24 * 60 * 60, '1 day'],
    [9 * 24 * 60 * 60 + 5, '9 days'],
  ])('%i seconds: %s', (seconds, age) => {
    expect(formatAge(ago(seconds), now)).toBe(age);
  });
});

describe('formatFileSize', () => {
  it.each([
    [1, '1 kB'],
    [70, '1 kB'],
    [2048, '2 kB'],
    [1024 * 1024 - 600, '1023 kB'],
    [1024 * 1024 - 1, '1.0 MB'],
    [1.25 * 1024 * 1024, '1.3 MB'],
    [5 * 1024 * 1024, '5.0 MB'],
  ])('writes %i bytes as %s', (bytes, written) => {
    expect(formatFileSize(bytes)).toBe(written);
  });
});

describe('formatMoney', () => {
  it.each([
    [500, 'eur', '€5.00'],
    [15050, 'eur', '€150.50'],
    [50000, 'eur', '€500.00'],
  ])('writes %i %s as %s', (minor, currency, written) => {
    expect(formatMoney(minor, currency)).toBe(written);
  });
});
