import { describe, expect, it } from 'vitest';
import { can, type Action } from './permissions';
import type { Role } from './session';

// The role table of the row-level security policies (board:read: who may join the job channel).
const TABLE: [Action, Record<Role, boolean>][] = [
  ['inquiry:read', { admin: true, manager: true, dispatcher: true, technician: false }],
  ['inquiry:write', { admin: true, manager: true, dispatcher: true, technician: false }],
  ['inquiry:delete', { admin: true, manager: true, dispatcher: false, technician: false }],
  ['job:read', { admin: true, manager: true, dispatcher: true, technician: true }],
  ['job:write', { admin: true, manager: true, dispatcher: true, technician: false }],
  ['job:delete', { admin: true, manager: true, dispatcher: false, technician: false }],
  ['job:progress', { admin: true, manager: true, dispatcher: true, technician: true }],
  ['board:read', { admin: true, manager: true, dispatcher: true, technician: false }],
  ['draft:read', { admin: true, manager: true, dispatcher: true, technician: false }],
  ['draft:decide', { admin: true, manager: true, dispatcher: false, technician: false }],
  ['file:read', { admin: true, manager: true, dispatcher: true, technician: true }],
  ['file:attach', { admin: true, manager: true, dispatcher: true, technician: true }],
  ['file:delete', { admin: true, manager: true, dispatcher: false, technician: false }],
];

const cases = TABLE.flatMap(([action, roles]) =>
  Object.entries(roles).map(([role, allowed]) => ({ role: role as Role, action, allowed })),
);

describe('can', () => {
  it.each(cases)('$role, $action: $allowed', ({ role, action, allowed }) => {
    expect(can(role, action)).toBe(allowed);
  });
});
