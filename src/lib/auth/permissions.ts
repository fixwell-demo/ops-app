import type { Role } from './session';

export type Action =
  | 'inquiry:read'
  | 'inquiry:write'
  | 'inquiry:delete'
  | 'job:read'
  | 'job:write'
  | 'job:delete'
  | 'job:progress'
  | 'board:read'
  | 'draft:read'
  | 'draft:decide'
  | 'file:read'
  | 'file:attach'
  | 'file:delete'
  | 'deposit:read'
  | 'deposit:manage';

const OFFICE: readonly Action[] = [
  'inquiry:read',
  'inquiry:write',
  'job:read',
  'job:write',
  'job:progress',
  'board:read',
  'draft:read',
  'file:read',
  'file:attach',
  'deposit:read',
];
const EVERYTHING: readonly Action[] = [
  ...OFFICE,
  'inquiry:delete',
  'job:delete',
  'draft:decide',
  'file:delete',
  'deposit:manage',
];

// Mirrors the row-level security policies, which are what actually enforce it.
const ALLOWED: Record<Role, readonly Action[]> = {
  admin: EVERYTHING,
  manager: EVERYTHING,
  dispatcher: OFFICE,
  // The row-level rules narrow these to the technician's own jobs.
  technician: ['job:read', 'job:progress', 'file:read', 'file:attach'],
};

export function can(role: Role, action: Action): boolean {
  return ALLOWED[role].includes(action);
}

/** The roles to hand to requireRole for an action. */
export function rolesWith(action: Action): Role[] {
  return (Object.keys(ALLOWED) as Role[]).filter((role) => can(role, action));
}

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  manager: 'Manager',
  dispatcher: 'Dispatcher',
  technician: 'Technician',
};

/** Where a role lands after signing in. */
export function roleHome(role: Role): '/jobs' | '/inquiries' {
  return can(role, 'inquiry:read') ? '/inquiries' : '/jobs';
}
