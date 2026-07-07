import test from 'node:test';
import assert from 'node:assert/strict';
import { routeComposerIntent, routeInput } from './goalRouter';

test('routeInput maps /rat tools and rat_core slash commands cleanly', () => {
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

  const r4 = routeInput('/handoff');
  assert.equal(r4.kind, 'tools');
  assert.equal(r4.tab, 'extension');
  assert.equal(r4.toolTag, 'rat_core');
  assert.equal(r4.payload, '/rat handoff');

  const r5 = routeInput('/vitals');
  assert.equal(r5.kind, 'tools');
  assert.equal(r5.tab, 'extension');
  assert.equal(r5.payload, '/rat vitals');

  const r6 = routeInput('/history');
  assert.equal(r6.kind, 'tools');
  assert.equal(r6.tab, 'extension');
  assert.equal(r6.payload, '/rat history');

  const r7 = routeInput('/evolve');
  assert.equal(r7.kind, 'tools');
  assert.equal(r7.tab, 'extension');
  assert.equal(r7.payload, '/rat evolve');
});

test('routeInput maps dịch, ghi chú, and agent prefixes to their dedicated routes', () => {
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

  const agent = routeInput('agent: kiểm tra quota các lane');
  assert.equal(agent.kind, 'extension');
  assert.equal(agent.extensionId, 'harness');
  assert.equal(agent.tab, 'extension');
  assert.equal(agent.payload, 'kiểm tra quota các lane');
});

test('routeInput maps plain chat text to chat route and preserves ROADMAP 0.1 search guards', () => {
  const chat = routeInput('chào Chuột, hôm nay làm gì?');
  assert.equal(chat.kind, 'chat');
  assert.equal(chat.tab, 'desk');
  assert.equal(chat.payload, 'chào Chuột, hôm nay làm gì?');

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
    'Local processing is the default for supported workflows in this desktop assistant toolkit because engineers prefer keeping repository artifacts private on their own machines without uploading sensitive project files.'
  );
  assert.equal(pastedParagraph.type, 'translate');
  assert.equal(pastedParagraph.direction, 'en-vi');
});
