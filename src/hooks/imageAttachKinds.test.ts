import test from 'node:test';
import assert from 'node:assert/strict';
import { unsupportedImageReason } from './turnExecutionHelpers.ts';

test('a HEIC, BMP, TIFF or AVIF photo is refused as an image format, not as "not a text file"', () => {
  for (const [name, type] of [
    ['IMG_0001.HEIC', 'image/heic'],
    ['scan.bmp', 'image/bmp'],
    ['scan.tiff', 'image/tiff'],
    ['photo.avif', 'image/avif'],
    ['IMG_0002.heic', ''],
  ]) {
    const reason = unsupportedImageReason({ name, type });
    assert.ok(reason, name);
    assert.match(reason!, /PNG, JPEG, WebP or GIF/);
    assert.doesNotMatch(reason!, /not a text file/);
  }
});

test('supported images, SVG (text) and other files pass', () => {
  for (const [name, type] of [
    ['a.png', 'image/png'],
    ['logo.svg', 'image/svg+xml'],
    ['notes.md', 'text/markdown'],
    ['main.py', ''],
  ]) {
    assert.equal(unsupportedImageReason({ name, type }), null, name);
  }
});
