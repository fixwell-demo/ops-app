// The proxy is a first check, not the guard: every page and action decides for itself. These
// rules are read from the source, so that a new file cannot forget them.
import { describe, expect, it } from 'vitest';
import {
  defaultExportAwaits,
  inlineServerDirectives,
  sourceFiles,
  unguardedExports,
} from '@/test/source-rules';

const app = sourceFiles('app/(app)');
// Every page asks for itself: a layout is not rendered again on navigation, so it cannot
// answer for the pages under it.
const views = app.filter(({ path }) => /\/(page|layout|default)\.tsx$/.test(path));
const actionFiles = app.filter(({ path }) => path.endsWith('/actions.ts'));

const ACTION_CHECKS = ['authorize', 'requireRole', 'requireSession'];
// Signing out has to work without a valid session, to drop the cookie.
const OPEN_ACTIONS: Record<string, string[]> = { 'app/(app)/actions.ts': ['signOut'] };

describe('every page and layout behind the sign-in', () => {
  it('is found', () => {
    expect(views.map(({ path }) => path)).toContain('app/(app)/layout.tsx');
    expect(views.length).toBeGreaterThan(5);
  });

  it.each(views)('$path awaits requireSession itself', ({ content }) => {
    expect(defaultExportAwaits(content, ['requireSession'])).toBe(true);
  });

  it('has no route handler, which this rule would not cover', () => {
    expect(app.filter(({ path }) => /\/route\.tsx?$/.test(path))).toEqual([]);
  });
});

describe('every action behind the sign-in', () => {
  it('is found', () => {
    expect(actionFiles.length).toBeGreaterThan(3);
  });

  it.each(actionFiles)('$path checks the caller in every export', ({ path, content }) => {
    expect(unguardedExports(content, ACTION_CHECKS)).toEqual(OPEN_ACTIONS[path] ?? []);
  });

  it('lives in a file the rule reads', () => {
    const elsewhere = app.filter(
      ({ path, content }) => /^'use server'/.test(content) && !path.endsWith('/actions.ts'),
    );

    expect(elsewhere).toEqual([]);
  });
});

describe('Server Actions', () => {
  // Next encrypts what an inline action closes over with a key made at build time, and that
  // key is in the public image. Actions therefore live in files that start with the
  // directive, and take what they need as arguments that they check.
  it("have the 'use server' directive only at the top of a file", () => {
    const inline = sourceFiles().flatMap(({ path, content }) =>
      inlineServerDirectives(content).map((line) => `${path}:${line}`),
    );

    expect(
      inline,
      'No inline Server Actions: their closed-over values are encrypted with a key that ' +
        'anyone can read from the public image.',
    ).toEqual([]);
  });
});

describe('the rules notice what they are for', () => {
  const page = (body: string) => `export default async function Page() { ${body} }`;

  it('a page that does not wait for the check', () => {
    expect(defaultExportAwaits(page('await requireSession();'), ['requireSession'])).toBe(true);
    expect(defaultExportAwaits(page('requireSession();'), ['requireSession'])).toBe(false);
    expect(defaultExportAwaits(page('// await requireSession()'), ['requireSession'])).toBe(false);
  });

  it('an action without a check, or written so that it cannot be read', () => {
    const content = [
      "'use server';",
      'export async function guarded() { await authorize("job:write"); }',
      'export async function open() { return 1; }',
      'export const arrow = async () => {};',
      'export type Result = string;',
    ].join('\n');

    expect(unguardedExports(content, ACTION_CHECKS)).toEqual([
      'open',
      'export const arrow = async () => {};',
    ]);
  });

  it('an inline action', () => {
    const content =
      "export function Page() {\n  async function save() {\n    'use server';\n  }\n}";

    expect(inlineServerDirectives(content)).toEqual([3]);
    expect(inlineServerDirectives("'use server';\nexport async function a() {}")).toEqual([]);
  });
});
