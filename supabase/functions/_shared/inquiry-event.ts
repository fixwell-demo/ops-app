/** `contracts/inquiry.created.json` as a schema, and its mapping to an inquiry. */
import { z } from 'zod';

/** JSON Schema and the database count characters; `.max()` would count UTF-16 units. */
const upTo = <T extends z.ZodType<string>>(schema: T, max: number) =>
  schema.refine((value) => [...value].length <= max);

const text = (max: number) => upTo(z.string().min(1), max);

const SERVICES = {
  plumbing: 'plumbing',
  electrical: 'electrical',
  cleaning: 'cleaning',
  'appliance-repair': 'appliance_repair',
  other: 'other',
} as const;

// The contract's producer is the website; the voice desk and the mail intake send the same shape.
const SOURCES = { website: 'form', email: 'email', voice: 'voice' } as const;

const keys = <T extends string>(record: Record<T, unknown>) => Object.keys(record) as T[];

export const inquiryCreatedSchema = z.strictObject({
  // Any UUID, as "format": "uuid" does, not only the versions of RFC 9562.
  id: z.guid(),
  type: z.literal('inquiry.created'),
  version: z.literal(1),
  occurred_at: z.iso.datetime({ offset: true }),
  source: z.enum(keys(SOURCES)),
  data: z.strictObject({
    inquiry_id: z.int().min(1),
    name: text(120),
    // The browser's rule; zod's default refuses addresses the contract allows, such as a&b@.
    email: upTo(z.email({ pattern: z.regexes.html5Email }), 254),
    phone: upTo(z.string(), 40).nullish(),
    service: z.enum(keys(SERVICES)),
    message: text(2000),
    preferred_date: z.iso.date().nullish(),
    postcode: upTo(z.string(), 16).nullish(),
    consent: z.literal(true),
    page_url: upTo(z.url(), 300).nullish(),
  }),
});

export type InquiryCreatedEvent = z.infer<typeof inquiryCreatedSchema>;

export type InquiryRow = {
  source: (typeof SOURCES)[keyof typeof SOURCES];
  service_type: (typeof SERVICES)[keyof typeof SERVICES];
  customer_name: string;
  customer_email: string;
  customer_phone: string | null;
  message: string;
};

/** The fields without a column of their own, so that staff still see them. */
function withDetails({ message, preferred_date, postcode }: InquiryCreatedEvent['data']): string {
  const details = [
    ['Preferred date', preferred_date],
    ['Postcode', postcode?.trim()],
  ].filter(([, value]) => value);
  const lines = details.map(([label, value]) => `${label}: ${value}`);
  return lines.length ? `${message}\n\n${lines.join('\n')}` : message;
}

export function toInquiryRow({ source, data }: InquiryCreatedEvent): InquiryRow {
  return {
    source: SOURCES[source],
    service_type: SERVICES[data.service],
    customer_name: data.name,
    customer_email: data.email,
    // The contract allows "", the table does not.
    customer_phone: data.phone?.trim() || null,
    message: withDetails(data),
  };
}
