import { describe, expect, it } from 'vitest';
import nextConfig from '../../../next.config';
import { MAX_FILE_BYTES } from './types';

describe('the body limit of server actions', () => {
  it('takes one file of the largest size with its form, and little more', () => {
    const limit = nextConfig.experimental?.serverActions?.bodySizeLimit;
    const bytes = Number(/^(\d+)kb$/.exec(String(limit))?.[1]) * 1024;

    expect(bytes).toBeGreaterThanOrEqual(MAX_FILE_BYTES + 32 * 1024);
    expect(bytes).toBeLessThan(MAX_FILE_BYTES + 256 * 1024);
  });
});
