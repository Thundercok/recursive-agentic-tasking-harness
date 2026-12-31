import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildSampleArtifactPreview } from './docxIntegrity';
import { buildQuickJumpEntries } from './workGraphQuickJump';
import { SAMPLE_WORK_GRAPH_REPOS } from './workGraphSample';

describe('attached file names shown without the name prefix rat adds', () => {
  it('the sample preview of a new-format attachment is titled with the name the user attached', () => {
    const preview = buildSampleArtifactPreview('/home/me/.local/state/rat/attachments/5891b5b522d5df08-My notes.docx');
    assert.equal(preview.name, 'My notes.docx');
    const old = buildSampleArtifactPreview('/tmp/s/attachments/20261201-101500-abcdef12-Plan.docx');
    assert.equal(old.name, 'Plan.docx');
  });

  it('Cmd+K lists an attachment by the name the user attached, for both name formats', () => {
    const repo = SAMPLE_WORK_GRAPH_REPOS.find((r) => r.repoId === 'rat')!;
    const node = repo.nodes.find((n) => !n.isCollapsedStack)!;
    const withAttachments = {
      ...repo,
      nodes: repo.nodes.map((n) =>
        n.id === node.id
          ? {
              ...n,
              rawLog: [
                {
                  id: 'u1',
                  role: 'user' as const,
                  content:
                    '/home/me/.local/state/rat/attachments/5891b5b522d5df08-My notes.md\n' +
                    '/tmp/s/attachments/20261201-101500-abcdef12-Budget.csv\nsummarize',
                },
              ],
            }
          : n
      ),
    };
    const titles = buildQuickJumpEntries({ repos: [withAttachments], activeRepoId: 'rat' })
      .filter((e) => e.kind === 'artifact')
      .map((e) => e.title)
      .sort();
    assert.deepEqual(titles, ['Budget.csv', 'My notes.md']);
  });
});

import { attachmentDisplayName } from './attachmentName';

describe('attachmentDisplayName', () => {
  it('drops the hash prefix and the older time prefix, and nothing else', () => {
    assert.equal(attachmentDisplayName('/s/attachments/5891b5b522d5df08-My notes.md'), 'My notes.md');
    assert.equal(attachmentDisplayName('5891b5b522d5df08-Báo cáo.docx'), 'Báo cáo.docx');
    assert.equal(attachmentDisplayName('/s/attachments/20261201-101500-abcdef12-Plan.docx'), 'Plan.docx');
    assert.equal(attachmentDisplayName('C:\\Users\\me\\rat\\attachments\\5891b5b522d5df08-a.pdf'), 'a.pdf');
    assert.equal(attachmentDisplayName('/repo/docs/notes.md'), 'notes.md');
    assert.equal(attachmentDisplayName('/repo/abc-notes.md'), 'abc-notes.md');
    assert.equal(attachmentDisplayName('/repo/5891B5B522D5DF08-x.md'), '5891B5B522D5DF08-x.md');
    assert.equal(attachmentDisplayName('5891b5b522d5df08-'), '5891b5b522d5df08-');
  });
});
