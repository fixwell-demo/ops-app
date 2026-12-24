// Published on purpose: visitors sign in with these accounts (see supabase/seed.sql).
// Admin accounts have a password nobody knows, so they are not listed.
export const DEMO_PASSWORD = 'northbay-demo-login';

const ROLES = [
  { user: 'manager', role: 'Manager' },
  { user: 'dispatcher', role: 'Dispatcher' },
  { user: 'tech1', role: 'Technician' },
  { user: 'tech2', role: 'Technician' },
];

const accounts = (slug: string) =>
  ROLES.map(({ user, role }) => ({ role, email: `${slug}.${user}@example.com` }));

export const DEMO_COMPANIES = [
  { name: 'Fixwell Home Services', accounts: accounts('fixwell') },
  { name: 'Harbourline Property Care', accounts: accounts('harbourline') },
];
