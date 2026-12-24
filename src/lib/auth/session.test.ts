import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@/lib/supabase/server';
import { ForbiddenError, getSessionContext, requireRole } from './session';

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

const eq = vi.fn();
let claims: { sub: string } | null;
let row: object | null;

const query = {
  select: () => query,
  eq: (column: string, value: string) => {
    eq(column, value);
    return query;
  },
  order: () => query,
  limit: () => query,
  maybeSingle: async () => ({ data: row, error: null }),
};

const client = {
  auth: { getClaims: async () => ({ data: claims && { claims }, error: null }) },
  from: () => query,
};

beforeEach(() => {
  vi.clearAllMocks();
  claims = { sub: 'user-1' };
  row = {
    company_id: 'company-1',
    role: 'dispatcher',
    display_name: 'Someone',
    companies: { name: 'A company' },
  };
  vi.mocked(createClient).mockResolvedValue(
    client as unknown as Awaited<ReturnType<typeof createClient>>,
  );
});

describe('getSessionContext', () => {
  it('reads the membership of the verified user only', async () => {
    expect(await getSessionContext()).toEqual({
      userId: 'user-1',
      companyId: 'company-1',
      companyName: 'A company',
      role: 'dispatcher',
      displayName: 'Someone',
    });
    expect(eq).toHaveBeenCalledWith('user_id', 'user-1');
  });

  it('is null without a verified user', async () => {
    claims = null;

    expect(await getSessionContext()).toBeNull();
    expect(eq).not.toHaveBeenCalled();
  });

  it('is null without a membership', async () => {
    row = null;

    expect(await getSessionContext()).toBeNull();
  });
});

describe('requireRole', () => {
  it('returns the session for an allowed role', async () => {
    await expect(requireRole(['dispatcher'])).resolves.toMatchObject({ userId: 'user-1' });
  });

  it('throws for another role and without a session', async () => {
    await expect(requireRole(['manager'])).rejects.toThrow(ForbiddenError);
    claims = null;
    await expect(requireRole(['dispatcher'])).rejects.toThrow(ForbiddenError);
  });
});
