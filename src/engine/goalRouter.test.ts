import test from 'node:test';
import assert from 'node:assert/strict';
import { routeComposerIntent } from './goalRouter';

test('routes slash commands to command intent', () => {
  const r1 = routeComposerIntent('/rat status');
  assert.equal(r1.type, 'command');
  assert.equal(r1.command, '/rat status');

  const r2 = routeComposerIntent('/tools');
  assert.equal(r2.type, 'command');
  assert.equal(r2.command, '/rat tools');
});

test('respects ROADMAP 0.1 guards so search noun phrases are not misclassified as questions', () => {
  assert.equal(routeComposerIntent('AI ethics report').type, 'search');
  assert.equal(routeComposerIntent('sao chép file').type, 'search');
  assert.equal(routeComposerIntent('do an tot nghiep').type, 'search');
  assert.equal(routeComposerIntent('ai là tác giả của quy chế này').type, 'ask');
});

test('routes explicit translation and long pasted English text to translate intent', () => {
  const explicit = routeComposerIntent('dịch: Reciprocal Rank Fusion combines sparse and dense retrieval.');
  assert.equal(explicit.type, 'translate');
  assert.equal(explicit.direction, 'en-vi');

  const viToEn = routeComposerIntent('dịch sang anh: Học phần đạt từ điểm C trở lên.');
  assert.equal(viToEn.type, 'translate');
  assert.equal(viToEn.direction, 'vi-en');

  const pastedParagraph = routeComposerIntent(
    'Local processing is the default for supported workflows in this desktop assistant toolkit because students prefer keeping coursework documents private on their own machines without uploading sensitive project files.'
  );
  assert.equal(pastedParagraph.type, 'translate');
  assert.equal(pastedParagraph.direction, 'en-vi');
});

test('routes quiz prefix and explicit search prefix properly', () => {
  const q = routeComposerIntent('quiz: Cây đỏ-đen');
  assert.equal(q.type, 'quiz');
  assert.equal(q.topic, 'Cây đỏ-đen');

  const s = routeComposerIntent('tìm: Dijkstra');
  assert.equal(s.type, 'search');
  assert.equal(s.query, 'Dijkstra');
});
