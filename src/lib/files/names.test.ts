import { describe, expect, it } from 'vitest';
import { cleanFileName, downloadName, shownName } from './names';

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

describe('downloadName', () => {
  it.each([
    ['invoice.html', 'application/pdf', 'invoice.pdf'],
    ['setup.exe', 'image/png', 'setup.png'],
    ['page.hta', 'image/jpeg', 'page.jpg'],
    ['run.cmd', 'image/webp', 'run.webp'],
    ['x.pdf.exe', 'application/pdf', 'x.pdf'],
    ['before-the-repair.png.exe', 'image/png', 'before-the-repair.png'],
    ['photo.JPEG', 'image/jpeg', 'photo.jpg'],
    ['report.pdf', 'application/pdf', 'report.pdf'],
    ['notes', 'application/pdf', 'notes.pdf'],
    ['x.exe.', 'image/png', 'x.png'],
    ['x.exe .pdf', 'application/pdf', 'x.pdf'],
    ['.htaccess', 'image/png', 'file.png'],
    ['..hidden note', 'image/png', 'hidden note.png'],
    ['../../etc/passwd', 'application/pdf', 'passwd.pdf'],
    ['invoice\u202Efdp.exe', 'application/pdf', 'invoicefdp.pdf'],
    ['', 'image/png', 'file.png'],
    // Not an extension: something other than letters and digits follows the dot.
    ['Dr. Smith visit', 'image/png', 'Dr. Smith visit.png'],
    ['a.abcdefghijk', 'image/png', 'a.abcdefghijk.png'],
  ] as const)('saves %j as %s under %j', (name, type, saved) => {
    expect(downloadName(name, type)).toBe(saved);
  });

  it.each([
    `${'a'.repeat(300)}.html`,
    // Cutting it leaves what reads as an extension at the end.
    `${'a'.repeat(190)}.exe${'b'.repeat(20)}`,
    '\u{1F527}'.repeat(300),
  ])('caps at 200 characters, and saying it again changes nothing', (name) => {
    const saved = downloadName(name, 'image/png');

    expect([...saved].length).toBeLessThanOrEqual(200);
    expect(saved.endsWith('.png')).toBe(true);
    expect(saved).not.toContain('.exe');
    expect(downloadName(saved, 'image/png')).toBe(saved);
  });
});

describe('shownName', () => {
  it('rebuilds the name of a stored type, and only cleans any other', () => {
    expect(shownName('a.exe', 'image/png')).toBe('a.png');
    expect(shownName('dir/a.exe', 'text/html')).toBe('a.exe');
  });
});
