import { describe, expect, it } from 'vitest';
import { cleanFileName } from './names';

describe('cleanFileName', () => {
  it.each([
    ['../../etc/passwd', 'passwd'],
    ['C:\\Users\\sam\\photo.jpg', 'photo.jpg'],
    ['a/b\\c.pdf', 'c.pdf'],
    ['before\u0000.png', 'before.png'],
    ['bell\u0007\u007f\u0085.png', 'bell.png'],
    ['invoice\u202Egnp.pdf', 'invoicegnp.pdf'],
    ['  the   leaking\t\n tap .jpg  ', 'the leaking tap .jpg'],
    ['half \ud800.png', 'half \ufffd.png'],
  ])('cleans %j', (name, cleaned) => {
    expect(cleanFileName(name)).toBe(cleaned);
  });

  // Kept as text: the app only ever renders a name as a text node.
  it('leaves HTML as the text it is, apart from what reads as a path', () => {
    expect(cleanFileName('<img src=x onerror=alert(1)>.png')).toBe(
      '<img src=x onerror=alert(1)>.png',
    );
  });

  it.each(['', '   ', '.', '..', 'folder/', '\u0000', undefined, null, 7, { name: 'a' }])(
    'calls %j "file"',
    (name) => {
      expect(cleanFileName(name)).toBe('file');
    },
  );

  it('caps at 200 characters and keeps the extension', () => {
    const cleaned = cleanFileName(`${'a'.repeat(296)}.pdf`);

    expect(cleaned).toBe(`${'a'.repeat(196)}.pdf`);
  });

  it('counts characters as the database does, not UTF-16 units', () => {
    const cleaned = cleanFileName(`${'\u{1F527}'.repeat(300)}.png`);

    expect([...cleaned]).toHaveLength(200);
    expect(cleaned.isWellFormed()).toBe(true);
    expect(cleaned.endsWith('.png')).toBe(true);
  });

  it('cuts an ending that is too long to be an extension', () => {
    expect(cleanFileName(`a.${'b'.repeat(300)}`)).toBe(`a.${'b'.repeat(198)}`);
  });
});
