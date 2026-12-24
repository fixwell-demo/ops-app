import { describe, expect, it } from 'vitest';
import { sniffType } from './sniff';

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(parts.flatMap((part) => [...Buffer.from(part as string)]));

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];

describe('sniffType', () => {
  it.each([
    ['image/jpeg', bytes(JPEG, [0xe0, 0, 16])],
    ['image/png', bytes(PNG, [0, 0, 0, 13])],
    ['image/webp', bytes('RIFF', [1, 2, 3, 4], 'WEBPVP8 ')],
    ['application/pdf', bytes('%PDF-1.7\n')],
  ])('knows %s by its first bytes', (type, content) => {
    expect(sniffType(content)).toBe(type);
  });

  it.each([
    ['an SVG', bytes('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')],
    ['an SVG with a declaration', bytes('<?xml version="1.0"?><svg/>')],
    ['HTML', bytes('<!doctype html><script>alert(1)</script>')],
    ['a GIF', bytes('GIF89a', [1, 0, 1, 0])],
    ['an empty file', new Uint8Array()],
    ['a JPEG signature cut short', bytes(JPEG.slice(0, 2))],
    ['a PNG signature cut short', bytes(PNG.slice(0, 7))],
    ['a PDF signature cut short', bytes('%PDF')],
    ['a WebP header cut short', bytes('RIFF', [1, 2, 3, 4], 'WEB')],
    ['another RIFF file', bytes('RIFF', [1, 2, 3, 4], 'WAVEfmt ')],
    ['a PDF signature that is not first', bytes('\n%PDF-1.7')],
  ])('refuses %s', (_name, content) => {
    expect(sniffType(content)).toBeNull();
  });

  // Only the first bytes are read, so a valid signature followed by anything passes. That is
  // acceptable: the file is stored under a `.png` name with the type image/png, is only
  // reached through a signed link on the storage host, as a download, and is never served
  // from the app's origin, so nothing runs what follows the signature.
  it('accepts a PNG signature followed by HTML as a PNG', () => {
    expect(sniffType(bytes(PNG, '<script>alert(1)</script>'))).toBe('image/png');
  });
});
