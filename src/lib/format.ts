// Instants are stored in UTC and shown in the company's zone, whatever the server's zone is.
const TIME_ZONE = 'Europe/Bucharest';

const DATE = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

const DATE_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const PARTS = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

const DAY = 24 * 60 * 60 * 1000;

export function formatDate(instant: string): string {
  return DATE.format(new Date(instant));
}

export function formatDateTime(instant: string): string {
  return DATE_TIME.format(new Date(instant));
}

const UNITS = [
  ['day', DAY],
  ['hour', 60 * 60 * 1000],
  ['minute', 60 * 1000],
] as const;

/** How long ago an instant was, in its largest whole unit. */
export function formatAge(instant: string, now = Date.now()): string {
  const elapsed = now - new Date(instant).getTime();
  for (const [unit, length] of UNITS) {
    const count = Math.floor(elapsed / length);
    if (count >= 1) return `${count} ${unit}${count === 1 ? '' : 's'}`;
  }
  return 'less than a minute';
}

/** The wall clock in the company's zone at an instant, written as if it were UTC. */
function wallClock(instant: number): number {
  const parts = Object.fromEntries(
    PARTS.formatToParts(instant).map(({ type, value }) => [type, Number(value)]),
  );
  const { year, month, day, hour, minute, second } = parts;
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

const offset = (instant: number) => wallClock(instant) - Math.floor(instant / 1000) * 1000;

/** A stored instant as the value of a datetime-local input. */
export function toDateTimeInput(instant: string): string {
  return new Date(wallClock(new Date(instant).getTime())).toISOString().slice(0, 16);
}

/**
 * The value of a datetime-local input (a time in the company's zone) as a UTC instant, or
 * null if it is not one. A time skipped by the spring clock change moves an hour on; one
 * that happens twice in autumn means the first.
 */
export function fromDateTimeInput(value: string): string | null {
  if (!/^20\d\d-\d\d-\d\dT\d\d:\d\d$/.test(value)) return null;
  const wall = Date.parse(`${value}:00Z`);
  // Date.parse rolls 30 February over into March.
  if (Number.isNaN(wall) || new Date(wall).toISOString().slice(0, 16) !== value) return null;

  // The offsets in force around that day: they differ only next to a clock change.
  const before = offset(wall - DAY);
  const matches = [before, offset(wall + DAY)]
    .map((candidate) => wall - candidate)
    .filter((instant) => wallClock(instant) === wall);
  return new Date(matches.length > 0 ? Math.min(...matches) : wall - before).toISOString();
}

/** Kilobytes of 1024 bytes, so that the limit of 5 MB reads as 5.0 MB. */
export function formatFileSize(bytes: number): string {
  const kilobytes = Math.max(1, Math.round(bytes / 1024));
  return kilobytes < 1024 ? `${kilobytes} kB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** An amount in minor units of a currency with two decimals. */
export function formatMoney(minor: number, currency: string): string {
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(minor / 100);
}
