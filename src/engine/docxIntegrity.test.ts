import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSampleArtifactPreview,
  computeDocxIntegrity,
  extractMarkdownOutline,
  parseCsvPreview,
} from './docxIntegrity';

test('computeDocxIntegrity proves 100% unchanged body text when paragraphs match exactly', () => {
  const body = [
    'Introduction to multimodal robotics calibration across visual and tactile sensors.',
    'All experiments ran with deterministic random seeds and fixed hardware clocks.',
  ];
  const report = computeDocxIntegrity({
    inputName: 'draft.doc',
    outputName: 'final.docx',
    inputBodyParagraphs: body,
    outputBodyParagraphs: body,
    inputHeadingsCount: 2,
    outputHeadingsCount: 8,
    hasAutoToc: true,
    hasAbbreviationsTable: true,
    citationsCount: 14,
  });

  assert.equal(report.wordDelta, 0);
  assert.equal(report.wordDeltaPct, 0);
  assert.equal(report.unchangedParagraphPct, 100);
  assert.equal(report.newHeadingsCount, 6);
  assert.equal(report.hasAutoToc, true);
  assert.equal(report.hasAbbreviationsTable, true);
  assert.equal(report.alteredBodyParagraphs.length, 0);
});

test('computeDocxIntegrity flags subtle unintended body paragraph edits with similarity and before/after', () => {
  const report = computeDocxIntegrity({
    inputName: 'in.docx',
    outputName: 'out.docx',
    inputBodyParagraphs: [
      'Unchanged paragraph one stays completely intact.',
      'The sensor sampling rate was 120 Hz across all trials.',
    ],
    outputBodyParagraphs: [
      'Unchanged paragraph one stays completely intact.',
      'The sensor sampling rate was 240 Hz across all trials.',
    ],
    hasAutoToc: false,
    hasAbbreviationsTable: true,
  });

  assert.equal(report.unchangedParagraphPct, 50);
  assert.equal(report.alteredBodyParagraphs.length, 1);
  assert.equal(report.alteredBodyParagraphs[0].index, 2);
  assert.ok(report.alteredBodyParagraphs[0].similarity > 0.7);
  assert.match(report.alteredBodyParagraphs[0].before, /120 Hz/);
  assert.match(report.alteredBodyParagraphs[0].after, /240 Hz/);
});

test('parseCsvPreview handles quoted commas and extractMarkdownOutline ignores fenced code', () => {
  const csv = 'name,note,score\n"Alpha, Inc","First ""quoted"" line",98\nBeta,Plain,87\n';
  const parsed = parseCsvPreview(csv);
  assert.deepEqual(parsed.headers, ['name', 'note', 'score']);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0][0], 'Alpha, Inc');
  assert.equal(parsed.rows[0][1], 'First "quoted" line');

  const md = '# Title\n```md\n# Fake heading inside fence\n```\n## Real Section\n### Sub\n';
  const outline = extractMarkdownOutline(md);
  assert.deepEqual(
    outline.map((o) => [o.level, o.text]),
    [
      [1, 'Title'],
      [2, 'Real Section'],
      [3, 'Sub'],
    ]
  );

  const docxSample = buildSampleArtifactPreview('/Users/desk/uploads/Q2_Agent_Spec.docx');
  assert.equal(docxSample.kind, 'docx');
  assert.ok(docxSample.docx && docxSample.docx.hasAutoToc);
  assert.ok(docxSample.integrity && docxSample.integrity.alteredBodyParagraphs.length === 1);
});
