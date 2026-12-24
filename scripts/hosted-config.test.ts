import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/** `section.key` to the value as written: enough for the plain lines of these two files. */
function settings(path: string): Map<string, string> {
  const found = new Map<string, string>();
  let section = '';
  for (const line of readFileSync(new URL(path, import.meta.url), 'utf8').split('\n')) {
    const header = /^\[([\w.-]+)\]/.exec(line);
    if (header) section = `${header[1]}.`;
    const pair = /^(\w+)\s*=\s*(.+?)\s*$/.exec(line);
    if (pair) found.set(section + pair[1], pair[2]);
  }
  return found;
}

const local = settings('../supabase/config.toml');
const hosted = settings('../deploy/hosted/supabase/config.toml');

// What is meant to differ on the hosted project.
const OWN = {
  'auth.site_url': '"https://app.fixwelldemo.com"',
  'auth.additional_redirect_urls': '["https://app.fixwelldemo.com"]',
  'storage.s3_protocol.enabled': 'false',
};

it('the hosted settings have the addresses of the app and no S3 protocol', () => {
  for (const [name, value] of Object.entries(OWN)) expect(hosted.get(name), name).toBe(value);
});

it('every other hosted setting is what local development and CI run with', () => {
  const shared = [...hosted].filter(([name]) => !(name in OWN));

  expect(shared.length).toBeGreaterThan(20);
  expect(Object.fromEntries(shared)).toEqual(
    Object.fromEntries(shared.map(([name]) => [name, local.get(name)])),
  );
});

// Named one by one: a line that is deleted leaves the setting as the platform has it.
const REQUIRED = {
  'auth.enable_signup': 'false',
  'auth.enable_anonymous_sign_ins': 'false',
  'auth.email.enable_confirmations': 'true',
  'auth.enable_manual_linking': 'false',
  'auth.mfa.totp.enroll_enabled': 'false',
  'auth.mfa.phone.enroll_enabled': 'false',
  'auth.site_url': '"https://app.fixwelldemo.com"',
  'storage.s3_protocol.enabled': 'false',
};

/** A list of strings as written in these files. */
const list = (name: string): string[] => {
  const value = hosted.get(name);
  expect(value, name).toBeDefined();
  return JSON.parse(value ?? '[]') as string[];
};

it.each(Object.entries(REQUIRED))('the hosted settings have %s = %s', (name, value) => {
  expect(hosted.get(name)).toBe(value);
});

it('the hosted settings redirect to the app alone, over https', () => {
  const urls = list('auth.additional_redirect_urls');

  expect(urls.length).toBeGreaterThan(0);
  for (const url of urls) expect(new URL(url).origin).toBe('https://app.fixwelldemo.com');
});

it('the hosted settings expose no schema of the platform', () => {
  const schemas = list('api.schemas');

  expect(schemas).toContain('public');
  for (const closed of ['realtime', 'storage', 'auth', 'private']) {
    expect(schemas).not.toContain(closed);
  }
});
