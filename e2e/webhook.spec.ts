/**
 * The inbound webhook over HTTP, against the function the local stack serves. No browser: what a
 * signed-in user then sees is in webhook-app.spec.ts.
 */
import { execFile } from 'node:child_process';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { promisify, stripVTControlCharacters } from 'node:util';
import { test as base, expect, type APIRequestContext } from '@playwright/test';
import {
  bytes,
  expectAccepted,
  expectAnswer,
  inquiriesOf,
  inquiryEvent,
  localEnv,
  markerFixture,
  newAddress,
  nowSeconds,
  post,
  removeInquiry,
  rows,
  send,
  signedDelivery,
  UUID,
  webhookUrl,
  type Delivery,
} from './webhook-helpers';

const test = base.extend<{ marker: string }>({ marker: markerFixture });

const MAX_BODY_BYTES = 32 * 1024;
const UNAUTHORIZED = { error: 'unauthorized' };
const INVALID = { error: 'invalid_payload' };
const TOO_LARGE = { error: 'payload_too_large' };
const FIXWELL_ID = '11111111-0000-4000-8000-000000000000';

// The runtime starts the function on its first request, which can take a while on a new machine.
test.beforeAll(async ({ playwright }) => {
  test.setTimeout(90_000);
  const request = await playwright.request.newContext();
  await expect
    .poll(async () => (await request.get(webhookUrl())).status(), { timeout: 60_000 })
    .toBe(405);
  await request.dispose();
});

/** A refused delivery left neither an entry in the delivery log nor an inquiry. */
async function expectNothingStored(request: APIRequestContext, eventId: string, marker: string) {
  expect(await rows(request, 'fixwell.manager', 'inbound_events', { id: `eq.${eventId}` })).toEqual(
    [],
  );
  expect(await inquiriesOf(request, marker)).toEqual([]);
}

test.describe('accepted and repeated deliveries', () => {
  test('a signed event is accepted as one inquiry of Fixwell', async ({ request, marker }) => {
    const event = inquiryEvent(marker);

    const id = await expectAccepted(await send(request, event));

    expect(await inquiriesOf(request, marker)).toMatchObject([
      {
        id,
        company_id: FIXWELL_ID,
        source: 'form',
        service_type: 'plumbing',
        customer_name: event.data.name,
        customer_email: event.data.email,
        customer_phone: '555-0142',
        message: event.data.message,
        status: 'new',
      },
    ]);
  });

  test('the sender retrying an event is told the inquiry it already made', async ({
    request,
    marker,
  }) => {
    const body = bytes(inquiryEvent(marker));
    const id = await expectAccepted(await post(request, await signedDelivery(body)));

    // A retry has the same event id and a new delivery id and timestamp.
    const retry = await signedDelivery(body, { timestamp: nowSeconds() + 5 });

    await expectAnswer(await post(request, retry), 200, { status: 'duplicate', inquiry_id: id });
    expect(await inquiriesOf(request, marker)).toHaveLength(1);
  });

  test('a captured request sent again unchanged makes no second inquiry', async ({
    request,
    marker,
  }) => {
    const captured = await signedDelivery(bytes(inquiryEvent(marker)));
    const id = await expectAccepted(await post(request, captured));

    await expectAnswer(await post(request, captured), 200, {
      status: 'duplicate',
      inquiry_id: id,
    });

    expect(await inquiriesOf(request, marker)).toHaveLength(1);
  });

  test('eight identical deliveries at once make one inquiry', async ({ request, marker }) => {
    const delivery = await signedDelivery(bytes(inquiryEvent(marker)));

    const responses = await Promise.all(Array.from({ length: 8 }, () => post(request, delivery)));

    const answers = await Promise.all(
      responses.map(async (response) => ({
        code: response.status(),
        ...((await response.json()) as { status: string; inquiry_id: string }),
      })),
    );
    const id = answers[0].inquiry_id;
    expect(id).toMatch(UUID);
    expect(answers.sort((a, b) => a.code - b.code)).toEqual([
      ...Array(7).fill({ code: 200, status: 'duplicate', inquiry_id: id }),
      { code: 202, status: 'accepted', inquiry_id: id },
    ]);
    expect(await inquiriesOf(request, marker)).toMatchObject([{ id }]);
  });

  for (const [what, phone] of [
    ['a null', null],
    ['an empty', ''],
  ] as const) {
    test(`${what} phone is accepted and stored as none`, async ({ request, marker }) => {
      await expectAccepted(await send(request, inquiryEvent(marker, { phone })));

      expect(await inquiriesOf(request, marker)).toMatchObject([{ customer_phone: null }]);
    });
  }

  for (const [service, stored] of [
    ['appliance-repair', 'appliance_repair'],
    ['other', 'other'],
  ]) {
    test(`the service ${service} is stored as ${stored}`, async ({ request, marker }) => {
      await expectAccepted(await send(request, inquiryEvent(marker, { service })));

      expect(await inquiriesOf(request, marker)).toMatchObject([{ service_type: stored }]);
    });
  }

  test('2000 emoji sent as \\u escapes are accepted', async ({ request, marker }) => {
    const message = '\u{1F600}'.repeat(2000);
    const escaped = JSON.stringify(inquiryEvent(marker, { message })).replace(
      /[^\x20-\x7e]/g,
      (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );
    expect(escaped.length).toBeGreaterThan(24_000);

    await expectAccepted(await post(request, await signedDelivery(Buffer.from(escaped))));

    expect(await inquiriesOf(request, marker)).toMatchObject([{ message }]);
  });

  test('a name of 120 characters is accepted', async ({ request, marker }) => {
    const name = marker.padEnd(120, 'a');

    await expectAccepted(await send(request, inquiryEvent(marker, { name })));

    expect(await inquiriesOf(request, marker)).toMatchObject([{ customer_name: name }]);
  });
});

test.describe('the signature covers the bytes as sent', () => {
  test('a pretty-printed body signed as it is sent is accepted', async ({ request, marker }) => {
    const pretty = Buffer.from(JSON.stringify(inquiryEvent(marker), null, 2) + '\n');

    await expectAccepted(await post(request, await signedDelivery(pretty)));
  });

  test('the same object serialised differently does not match that signature', async ({
    request,
    marker,
  }) => {
    const event = inquiryEvent(marker);
    const { headers } = await signedDelivery(Buffer.from(JSON.stringify(event, null, 2)));

    const response = await post(request, { headers, body: bytes(event) });

    await expectAnswer(response, 401, UNAUTHORIZED);
    await expectNothingStored(request, event.id, marker);
  });
});

test.describe('refused as unauthorized', () => {
  const without = (name: string) => (delivery: Delivery) => {
    delete delivery.headers[name];
  };
  const signature = (change: (value: string) => string) => (delivery: Delivery) => {
    delivery.headers['X-Fixwell-Signature'] = change(delivery.headers['X-Fixwell-Signature']);
  };

  const cases: [string, (delivery: Delivery) => void][] = [
    ['no signature header', without('X-Fixwell-Signature')],
    ['no timestamp header', without('X-Fixwell-Timestamp')],
    ['a signature without the sha256= prefix', signature((value) => value.slice(7))],
    [
      'a signature in upper-case hex',
      signature((value) => `sha256=${value.slice(7).toUpperCase()}`),
    ],
    [
      'a signature for another timestamp',
      (delivery) => {
        const sent = Number(delivery.headers['X-Fixwell-Timestamp']);
        delivery.headers['X-Fixwell-Timestamp'] = String(sent - 1);
      },
    ],
    [
      'a body altered by one byte after signing',
      (delivery) => {
        const at = delivery.body.indexOf('Message of');
        expect(at).toBeGreaterThan(0);
        delivery.body[at] = 'm'.charCodeAt(0);
      },
    ],
  ];

  for (const [what, tamper] of cases) {
    test(what, async ({ request, marker }) => {
      const event = inquiryEvent(marker);
      const delivery = await signedDelivery(bytes(event));
      tamper(delivery);

      await expectAnswer(await post(request, delivery), 401, UNAUTHORIZED);

      await expectNothingStored(request, event.id, marker);
    });
  }

  test('a signature made with another secret', async ({ request, marker }) => {
    const event = inquiryEvent(marker);
    const delivery = await signedDelivery(bytes(event), { secret: 'not-the-shared-secret' });

    await expectAnswer(await post(request, delivery), 401, UNAUTHORIZED);

    await expectNothingStored(request, event.id, marker);
  });

  /**
   * Sends and gets the answer within one second of the clock, so that the receiver counts from
   * the same second as the sender: 301 seconds ahead must not arrive as 300.
   */
  async function postOffset(request: APIRequestContext, body: Buffer, offset: number) {
    for (;;) {
      const second = nowSeconds();
      const delivery = await signedDelivery(body, { timestamp: second + offset });
      const response = await post(request, delivery);
      if (nowSeconds() === second) return response;
    }
  }

  for (const [what, offset] of [
    ['301 seconds old', -301],
    ['301 seconds in the future', 301],
  ] as const) {
    test(`a timestamp ${what}`, async ({ request, marker }) => {
      const event = inquiryEvent(marker);

      await expectAnswer(await postOffset(request, bytes(event), offset), 401, UNAUTHORIZED);

      await expectNothingStored(request, event.id, marker);
    });
  }

  for (const [what, offset] of [
    ['290 seconds old', -290],
    ['290 seconds in the future', 290],
  ] as const) {
    test(`but a timestamp ${what} is accepted`, async ({ request, marker }) => {
      const body = bytes(inquiryEvent(marker));
      const delivery = await signedDelivery(body, { timestamp: nowSeconds() + offset });

      await expectAccepted(await post(request, delivery));
    });
  }
});

test.describe('refused as an invalid payload', () => {
  type Event = ReturnType<typeof inquiryEvent>;

  const cases: [string, (event: Event) => Buffer][] = [
    ['a signed body that is not JSON', (event) => Buffer.from(`${JSON.stringify(event)}}`)],
    ['no consent', (event) => bytes({ ...event, data: { ...event.data, consent: undefined } })],
    ['an extra property', (event) => bytes({ ...event, extra: 'x' })],
    ['an extra property in data', (event) => bytes({ ...event, data: { ...event.data, x: 1 } })],
    [
      'a service that is not in the list',
      (event) => bytes({ ...event, data: { ...event.data, service: 'roofing' } }),
    ],
    [
      'a name of 121 characters',
      (event) =>
        bytes({
          ...event,
          data: { ...event.data, name: String(event.data.name).padEnd(121, 'a') },
        }),
    ],
  ];

  for (const [what, change] of cases) {
    test(what, async ({ request, marker }) => {
      const event = inquiryEvent(marker);

      const response = await post(request, await signedDelivery(change(event)));

      await expectAnswer(response, 422, INVALID);
      await expectNothingStored(request, event.id, marker);
    });
  }

  test('another X-Fixwell-Event', async ({ request, marker }) => {
    const event = inquiryEvent(marker);
    const delivery = await signedDelivery(bytes(event));
    delivery.headers['X-Fixwell-Event'] = 'inquiry.updated';

    await expectAnswer(await post(request, delivery), 422, INVALID);

    await expectNothingStored(request, event.id, marker);
  });
});

test.describe('method and size', () => {
  for (const method of ['GET', 'PUT', 'DELETE', 'OPTIONS']) {
    test(`${method} is not allowed, however well it is signed`, async ({ request, marker }) => {
      const event = inquiryEvent(marker);
      const signed = await signedDelivery(bytes(event));
      // A GET has no body.
      const delivery = method === 'GET' ? { ...signed, body: Buffer.alloc(0) } : signed;

      const response = await post(request, delivery, method);

      await expectAnswer(response, 405, { error: 'method_not_allowed' });
      await expectNothingStored(request, event.id, marker);
    });
  }

  /** The event followed by as many spaces as it takes: still the same JSON. */
  const padded = (event: unknown, size: number) => {
    const body = Buffer.alloc(size, ' ');
    bytes(event).copy(body);
    return body;
  };

  test('a signed body of exactly 32 KiB is accepted', async ({ request, marker }) => {
    const body = padded(inquiryEvent(marker), MAX_BODY_BYTES);

    await expectAccepted(await post(request, await signedDelivery(body)));
  });

  test('a signed body one byte over 32 KiB is too large', async ({ request, marker }) => {
    const event = inquiryEvent(marker);
    const body = padded(event, MAX_BODY_BYTES + 1);

    await expectAnswer(await post(request, await signedDelivery(body)), 413, TOO_LARGE);

    await expectNothingStored(request, event.id, marker);
  });

  test('a large body that states no length is too large', async ({ request, marker }) => {
    const event = inquiryEvent(marker);
    const { headers, body } = await signedDelivery(padded(event, 2 * MAX_BODY_BYTES));

    const answer = await new Promise<{
      status: number | undefined;
      headers: IncomingHttpHeaders;
      text: string;
    }>((resolve, reject) => {
      const outgoing = httpRequest(webhookUrl(), { method: 'POST', headers }, (incoming) => {
        let text = '';
        incoming.setEncoding('utf8');
        incoming.on('data', (chunk) => (text += chunk));
        incoming.on('end', () =>
          resolve({ status: incoming.statusCode, headers: incoming.headers, text }),
        );
        incoming.on('error', reject);
      });
      outgoing.on('error', reject);
      // Written before the end, so it goes out chunked, without a Content-Length.
      outgoing.write(body);
      outgoing.end();
    });

    expect(answer.status).toBe(413);
    expect(answer.text).toBe(JSON.stringify(TOO_LARGE));
    expect(answer.headers['content-type']).toBe('application/json');
    expect(answer.headers['cache-control']).toBe('no-store');
    await expectNothingStored(request, event.id, marker);
  });
});

test('the delivery log holds a masked summary that only Fixwell office staff read', async ({
  request,
  marker,
}) => {
  const event = inquiryEvent(marker);
  const id = await expectAccepted(await send(request, event));
  const filter = { id: `eq.${event.id}` };

  const log = await rows(request, 'fixwell.manager', 'inbound_events', filter);

  expect(log).toMatchObject([
    {
      id: event.id,
      company_id: FIXWELL_ID,
      type: 'inquiry.created',
      source: 'website',
      inquiry_id: id,
    },
  ]);
  // The first letter of each word of the name, of the email before the @ and of its domain.
  expect(log[0].summary).toEqual({
    name: `E*** ${marker.split(' ')[1][0]}*** Q***`,
    email: 'q***@e***.com',
    service: 'plumbing',
  });
  const stored = JSON.stringify(log[0]);
  for (const personal of [event.data.name, event.data.email, event.data.phone, marker]) {
    expect(stored).not.toContain(personal);
  }
  for (const account of ['harbourline.manager', 'fixwell.tech1'] as const) {
    expect(await rows(request, account, 'inbound_events', filter), account).toEqual([]);
  }
  expect(await rows(request, 'harbourline.manager', 'inquiries', { id: `eq.${id}` })).toEqual([]);
});

// The count is held in memory by each instance of the function, and the runtime may run several:
// concurrent requests start more of them. So an instance never blocks before its 10th refusal,
// but which request is the first to be blocked depends on how many there are. That the 11th is,
// with one instance, is in supabase/functions/_shared/refused-limiter.test.ts.
test('an address refused too often gets 429, but never for a correctly signed delivery', async ({
  request,
  marker,
}) => {
  const address = newAddress();
  const event = inquiryEvent(marker);
  const forged = await signedDelivery(bytes(event), { address, secret: 'not-the-shared-secret' });
  const tooMany = { error: 'too_many_requests' };

  for (let refusal = 1; refusal <= 10; refusal++) {
    await expectAnswer(await post(request, forged), 401, UNAUTHORIZED);
  }
  // Until every instance has blocked the address: a run of 429 longer than there are instances.
  let inARow = 0;
  for (let sent = 0; sent < 1000 && inARow < 40; sent++) {
    const response = await post(request, forged);
    if (response.status() === 429) {
      await expectAnswer(response, 429, tooMany);
      inARow++;
    } else {
      await expectAnswer(response, 401, UNAUTHORIZED);
      inARow = 0;
    }
  }
  expect(inARow, '429 responses in a row').toBe(40);

  // The count is only of refusals: whoever holds the secret is still let in from there.
  const good = await signedDelivery(bytes(event), { address });
  await expectAccepted(await post(request, good));
  expect(await inquiriesOf(request, marker)).toHaveLength(1);

  // Another address has no refusals of its own.
  const other = await signedDelivery(bytes(event), { secret: 'not-the-shared-secret' });
  await expectAnswer(await post(request, other), 401, UNAUTHORIZED);
});

test('the sender script delivers a fixture and does not print the secret', async ({ request }) => {
  const secret = localEnv('INBOUND_HMAC_SECRET');
  // So that the script reads .env.local, as it does for someone trying it.
  const env = { ...process.env };
  delete env.INBOUND_HMAC_SECRET;

  const { stdout, stderr } = await promisify(execFile)(
    process.execPath,
    ['scripts/send-inquiry.mjs', '--fixture', 'plumbing'],
    { env },
  );

  // Not `not.toContain`, which would print the secret when it fails.
  expect((stdout + stderr).includes(secret), 'the secret is in the output').toBe(false);
  expect(stderr).toBe('');
  const [, body] = /^202 (\{.*\})\n$/.exec(stripVTControlCharacters(stdout)) ?? [];
  expect(body, 'one line with status 202').toBeDefined();
  const answer = JSON.parse(body) as { status: string; inquiry_id: string };
  expect(answer.status).toBe('accepted');
  expect(answer.inquiry_id).toMatch(UUID);
  // The fixture's customer has no name of its own to clean up by.
  const filter = { id: `eq.${answer.inquiry_id}` };
  expect(await rows(request, 'fixwell.manager', 'inquiries', filter)).toHaveLength(1);
  await removeInquiry(request, answer.inquiry_id);
});
