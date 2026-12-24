import { once } from 'node:events';
import { createServer, request, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// Loading it is what installs it, as `node --require` does.
import { STRIPPED_HEADERS, stripInternalHeaders } from './strip-internal-headers.cjs';

type Seen = Pick<IncomingMessage, 'headers' | 'headersDistinct' | 'rawHeaders'>;

let port: number;
let seen: Seen;
const server = createServer((req, res) => {
  seen = { headers: req.headers, headersDistinct: req.headersDistinct, rawHeaders: req.rawHeaders };
  res.end();
});

beforeAll(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  port = (server.address() as AddressInfo).port;
});

afterAll(() => {
  server.close();
});

async function send(headers: Record<string, string | string[]>): Promise<Seen> {
  const sent = request({ host: '127.0.0.1', port, headers });
  sent.end();
  const [response] = (await once(sent, 'response')) as [IncomingMessage];
  response.resume();
  await once(response, 'end');
  return seen;
}

const names = (raw: string[]) => raw.filter((_, i) => i % 2 === 0).map((n) => n.toLowerCase());

describe('the list', () => {
  it('holds both on-demand revalidation headers', () => {
    expect(STRIPPED_HEADERS).toEqual([
      'x-prerender-revalidate',
      'x-prerender-revalidate-if-generated',
    ]);
  });
});

describe('a server in a process that loaded the preload', () => {
  it('sees none of the listed headers, however they are written or repeated', async () => {
    const got = await send({
      'X-Prerender-Revalidate': ['one', 'two'],
      'x-prerender-revalidate-if-generated': '1',
      'x-kept': 'yes',
    });

    for (const name of STRIPPED_HEADERS) {
      expect(got.headers).not.toHaveProperty(name);
      expect(got.headersDistinct).not.toHaveProperty(name);
      expect(names(got.rawHeaders)).not.toContain(name);
    }
    expect(got.headers['x-kept']).toBe('yes');
    expect(got.headersDistinct['x-kept']).toEqual(['yes']);
    expect(got.rawHeaders).toContain('yes');
    expect(got.rawHeaders).not.toContain('one');
  });
});

describe('stripInternalHeaders', () => {
  it('removes the name and value pairs from all three views', () => {
    const message = {
      headers: { 'x-prerender-revalidate': 'id', host: 'a' },
      headersDistinct: { 'x-prerender-revalidate': ['id'], host: ['a'] },
      rawHeaders: ['X-Prerender-Revalidate', 'id', 'Host', 'a'],
    };

    stripInternalHeaders(message);

    expect(message).toEqual({
      headers: { host: 'a' },
      headersDistinct: { host: ['a'] },
      rawHeaders: ['Host', 'a'],
    });
  });
});
