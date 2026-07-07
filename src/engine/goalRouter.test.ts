import test from 'node:test';
import assert from 'node:assert/strict';
import { routeComposerIntent, routeInput } from './goalRouter';

test('routeInput maps /rat tools and slash commands to tools route', () => {
  const r1 = routeInput('/rat tools');
  assert.equal(r1.kind, 'tools');
  assert.equal(r1.tab, 'desk');
  assert.equal(r1.payload, '/rat tools');

  const r2 = routeInput('/status');
  assert.equal(r2.kind, 'tools');
  assert.equal(r2.payload, '/rat status');

  const r3 = routeInput('/debug');
  assert.equal(r3.kind, 'tools');
  assert.equal(r3.payload, '/rat debug');

  const r4 = routeInput('/rat debug');
  assert.equal(r4.kind, 'tools');
  assert.equal(r4.payload, '/rat debug');
});

test('routeInput maps dịch, ghi chú, ôn tập prefixes to their dedicated routes', () => {
  const tr = routeInput('dịch: Modular agents stay calm');
  assert.equal(tr.kind, 'translate');
  assert.equal(tr.tab, 'translate');
  assert.equal(tr.direction, 'en-vi');
  assert.equal(tr.payload, 'Modular agents stay calm');

  const trBare = routeInput('dịch');
  assert.equal(trBare.kind, 'translate');
  assert.equal(trBare.payload, '');

  const note = routeInput('ghi chú: kiểm tra đề cương chương 3');
  assert.equal(note.kind, 'notes');
  assert.equal(note.tab, 'notes');
  assert.equal(note.payload, 'kiểm tra đề cương chương 3');

  const noteBare = routeInput('ghi chú');
  assert.equal(noteBare.kind, 'notes');
  assert.equal(noteBare.payload, '');

  const quiz = routeInput('ôn tập: Cây đỏ-đen');
  assert.equal(quiz.kind, 'extension');
  assert.equal(quiz.extensionId, 'quiz');
  assert.equal(quiz.tab, 'extension');
  assert.equal(quiz.payload, 'Cây đỏ-đen');
});

test('routeInput maps plain chat text to chat route and preserves ROADMAP 0.1 search guards', () => {
  const chat = routeInput('chào Chuột, hôm nay học gì?');
  assert.equal(chat.kind, 'chat');
  assert.equal(chat.tab, 'desk');
  assert.equal(chat.payload, 'chào Chuột, hôm nay học gì?');

  assert.equal(routeInput('AI ethics report').kind, 'search');
  assert.equal(routeInput('sao chép file').kind, 'search');
  assert.equal(routeInput('do an tot nghiep').kind, 'search');
  assert.equal(routeInput('tìm: Dijkstra').kind, 'search');
});

test('routeComposerIntent stays compatible with routeInput', () => {
  const explicit = routeComposerIntent('dịch sang anh: Học phần đạt từ điểm C trở lên.');
  assert.equal(explicit.type, 'translate');
  assert.equal(explicit.direction, 'vi-en');

  const pastedParagraph = routeComposerIntent(
    'Local processing is the default for supported workflows in this desktop assistant toolkit because students prefer keeping coursework documents private on their own machines without uploading sensitive project files.'
  );
  assert.equal(pastedParagraph.type, 'translate');
  assert.equal(pastedParagraph.direction, 'en-vi');
});
