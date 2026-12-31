import assert from 'node:assert/strict';
import test, { describe, it } from 'node:test';
import { ATTACH_ACCEPT, MAX_FILE_BYTES, MAX_IMAGE_BYTES, refusedAttachmentsMessage, sortAttachments } from './attachCheck';

const file = (name: string, size = 100, type = '') => ({ name, size, type });

describe('attach check before upload', () => {
  it('keeps documents and images, refuses other types with a reason that names the file', () => {
    const { accepted, refused } = sortAttachments([
      file('notes.MD'),
      file('shot.png', 100, 'image/png'),
      file('deck.pptx', 100, 'application/vnd.ms-powerpoint'),
      file('bundle.zip'),
      file('Makefile'),
    ]);
    assert.deepEqual(accepted.map((f) => f.name), ['notes.MD', 'shot.png']);
    assert.deepEqual(refused.map((r) => r.name), ['deck.pptx', 'bundle.zip', 'Makefile']);
    const msg = refusedAttachmentsMessage(refused);
    assert.match(msg, /^Can't attach "deck\.pptx": \.pptx is not a type the Desk can attach; "bundle\.zip": \.zip is not/);
    assert.match(msg, /and 1 more/);
    assert.match(msg, /allowed: images \(HEIC and TIFF included\), PDF, Word/);
  });

  it('refuses a file over the server limit before uploading it, and says the size and the limit', () => {
    const { accepted, refused } = sortAttachments([
      file('big.pdf', MAX_FILE_BYTES + 1),
      file('ok.pdf', MAX_FILE_BYTES),
      file('huge.jpg', 12.4 * 1024 * 1024, 'image/jpeg'),
      file('fine.jpg', MAX_IMAGE_BYTES, 'image/jpeg'),
    ]);
    assert.deepEqual(accepted.map((f) => f.name), ['ok.pdf', 'fine.jpg']);
    assert.equal(
      refusedAttachmentsMessage(refused),
      `Can't attach "big.pdf": 8.1 MB is over the 8 MB limit for files; "huge.jpg": 12.4 MB is over the 10 MB limit for images.`
    );
  });

  it('says nothing when every file is accepted', () => {
    assert.equal(refusedAttachmentsMessage(sortAttachments([file('a.csv')]).refused), '');
  });

  it('the base64 of a file at the limit fits the server route limits', () => {
    const b64 = (n: number) => Math.ceil(n / 3) * 4 + 64; // + the data URL prefix
    assert.ok(b64(MAX_IMAGE_BYTES) <= 14_000_000);
    assert.ok(b64(MAX_FILE_BYTES) <= 11_500_000);
  });
});

import { readFileSync } from 'node:fs';
import { ALLOWED_DOC_EXTS } from './attachCheck';

describe('the Desk and rat agree on the file types', () => {
  it('ALLOWED_DOC_EXTS is the set rat.desk.archive stores', () => {
    const py = readFileSync(new URL('../../rat/desk/archive.py', import.meta.url), 'utf8');
    const m = /ALLOWED = \{([^}]*)\}/.exec(py);
    assert.ok(m, 'ALLOWED not found in rat/desk/archive.py');
    const server = [...m[1].matchAll(/"(\.[a-z0-9]+)"/g)].map((x) => x[1]).sort();
    assert.deepEqual([...ALLOWED_DOC_EXTS].sort(), server);
  });
});

test('HEIC and TIFF photos count as images even when the browser gives no image type', () => {
  const { accepted, refused } = sortAttachments([
    { name: 'IMG_0001.HEIC', type: 'application/octet-stream', size: 3 * 1024 * 1024 },
    { name: 'scan.tif', type: '', size: 9 * 1024 * 1024 },
  ]);
  assert.deepEqual(accepted.map((f) => f.name), ['IMG_0001.HEIC', 'scan.tif']);
  assert.deepEqual(refused, []);
  assert.ok(ATTACH_ACCEPT.includes('.heic') && ATTACH_ACCEPT.includes('.tiff') && ATTACH_ACCEPT.includes('.pdf'));
});
