// showcase.yml against contracts/showcase.schema.json: the hub fails its build on a file that
// does not match. Read without a YAML library: the file only uses the few forms read here.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type Value = string | null;
type Entry = Record<string, Value>;
type Showcase = { project: Value; entries: Entry[] };

function scalar(text: string): Value {
  if (text === '') return null;
  if (text.startsWith('"')) return JSON.parse(text) as string;
  if (text.startsWith("'")) return text.slice(1, -1).replaceAll("''", "'");
  // In a plain scalar these mean something else than text.
  if (/: | #|^[[{&*!|>%@`]/.test(text)) throw new Error(`Quote this value: ${text}`);
  return text;
}

function parse(yaml: string): Showcase {
  const showcase: Showcase = { project: null, entries: [] };
  for (const line of yaml.split('\n')) {
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    if (line === 'entries:') continue;
    const match = /^(| {2}- | {4})([a-z]+):(?: +(.*?))? *$/.exec(line);
    if (!match) throw new Error(`Cannot read the line: ${line}`);
    const [, indent, key, text = ''] = match;
    if (indent === '' && key === 'project') showcase.project = scalar(text);
    else if (indent === '  - ') showcase.entries.push({ [key]: scalar(text) });
    else if (indent === '    ') showcase.entries.at(-1)![key] = scalar(text);
    else throw new Error(`Unexpected key: ${line}`);
  }
  return showcase;
}

type Schema = Record<string, unknown>;
const root = JSON.parse(readFileSync('contracts/showcase.schema.json', 'utf8')) as Schema;

/** Words that describe and check nothing. */
const ANNOTATIONS = ['$schema', '$id', '$defs', 'title', 'description'];

/** The keywords this schema uses; any other one fails the test rather than being skipped. */
function violations(schema: Schema, value: unknown, path = '$'): string[] {
  return Object.entries(schema).flatMap(([keyword, rule]): string[] => {
    const fail = (ok: boolean) => (ok ? [] : [`${path}: ${keyword}`]);
    const isObject = typeof value === 'object' && value !== null && !Array.isArray(value);
    const object = (isObject ? value : {}) as Record<string, unknown>;
    const properties = (schema.properties ?? {}) as Record<string, Schema>;
    const passes = (candidate: unknown) =>
      violations(candidate as Schema, value, path).length === 0;
    switch (keyword) {
      case 'type':
        return fail(
          rule === (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value),
        );
      case 'const':
        return fail(value === rule);
      case '$ref': {
        const name = (rule as string).replace('#/$defs/', '');
        return violations((root.$defs as Record<string, Schema>)[name], value, path);
      }
      case 'anyOf':
        return fail((rule as Schema[]).some(passes));
      case 'oneOf':
        return fail((rule as Schema[]).filter(passes).length === 1);
      case 'allOf':
        return (rule as Schema[]).flatMap((part) => violations(part, value, path));
      case 'pattern':
        return fail(typeof value !== 'string' || new RegExp(rule as string, 'u').test(value));
      case 'minLength':
        return fail(typeof value !== 'string' || [...value].length >= (rule as number));
      case 'maxLength':
        return fail(typeof value !== 'string' || [...value].length <= (rule as number));
      case 'minItems':
        return fail(!Array.isArray(value) || value.length >= (rule as number));
      case 'maxItems':
        return fail(!Array.isArray(value) || value.length <= (rule as number));
      case 'items':
        return Array.isArray(value)
          ? value.flatMap((item, i) => violations(rule as Schema, item, `${path}[${i}]`))
          : [];
      case 'properties':
        return Object.entries(rule as Record<string, Schema>).flatMap(([key, part]) =>
          key in object ? violations(part, object[key], `${path}.${key}`) : [],
        );
      case 'required':
        return fail(!isObject || (rule as string[]).every((key) => key in object));
      case 'additionalProperties':
        return fail(rule !== false || Object.keys(object).every((key) => key in properties));
      default:
        if (ANNOTATIONS.includes(keyword)) return [];
        throw new Error(`The test does not know the keyword ${keyword}`);
    }
  });
}

const showcase = parse(readFileSync('showcase.yml', 'utf8'));
const entry = (skill: string) => showcase.entries.find((candidate) => candidate.skill === skill)!;
const APP = 'https://app.fixwelldemo.com';
const BUILT = showcase.entries.filter(({ skill }) => skill !== 'stripe-connect-payouts');

describe('showcase.yml', () => {
  it('matches the shared contract', () => {
    expect(violations(root, showcase)).toEqual([]);
  });

  it('would not pass with a live entry that lacks an address', () => {
    const live: Entry = { ...entry('supabase-rls'), status: 'live', url: null };
    const broken = { ...showcase, entries: [live] };

    expect(violations(root, broken)).not.toEqual([]);
  });

  it('says for every built feature where to try it, how, and where its runs are', () => {
    for (const { skill, url, try: how, runs } of BUILT) {
      expect(url, skill!).toBeTruthy();
      expect(how, skill!).toBeTruthy();
      expect(runs, skill!).toBe(`${APP}/demo/runs?skill=${skill}`);
    }
    expect(entry('supabase-rls').url).toBe(`${APP}/demo/rls`);
    expect(entry('supabase-edge-functions').url).toBe(
      'https://github.com/fixwell-demo/ops-app#inbound-webhook',
    );
    expect(readFileSync('README.md', 'utf8')).toContain('\n## Inbound webhook\n');
  });

  it('marks live what a visitor can try, and promises nothing for what is not connected', () => {
    for (const { skill, status } of BUILT) expect(status, skill!).toBe('live');
    const stripe = entry('stripe-connect-payouts');
    expect(stripe.status).toBe('planned');
    expect([stripe.url, stripe.try, stripe.runs]).toEqual([null, null, null]);
  });

  it('names only paths that exist', () => {
    for (const { source, tests } of showcase.entries) {
      for (const path of [source, tests]) if (path) expect(existsSync(path), path).toBe(true);
    }
  });
});
