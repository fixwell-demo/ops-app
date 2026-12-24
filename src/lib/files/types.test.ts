import { describe, expect, it } from 'vitest';
import nextConfig from '../../../next.config';
import { MAX_FILE_BYTES } from './types';

const bytesOf = (limit: unknown) => Number(/^(\d+)kb$/.exec(String(limit))?.[1]) * 1024;

describe('the body limit of server actions', () => {
  it('takes one file of the largest size with its form, and little more', () => {
    const limit = nextConfig.experimental?.serverActions?.bodySizeLimit;
    const bytes = bytesOf(limit);

    expect(bytes).toBeGreaterThanOrEqual(MAX_FILE_BYTES + 32 * 1024);
    expect(bytes).toBeLessThan(MAX_FILE_BYTES + 256 * 1024);
  });
});

describe('what the proxy buffers of a body', () => {
  it('is just above the limit of a server action, so that the action is what refuses', () => {
    const action = bytesOf(nextConfig.experimental?.serverActions?.bodySizeLimit);
    const proxy = bytesOf(nextConfig.experimental?.proxyClientMaxBodySize);

    expect(proxy).toBeGreaterThan(action);
    expect(proxy).toBeLessThan(action + 256 * 1024);
  });
});
