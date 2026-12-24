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
