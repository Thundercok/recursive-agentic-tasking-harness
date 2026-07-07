import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getExtension, resolveExtension } from './extensions.ts';
import {
  buildHandoffPayload,
  parseHarnessTrigger,
} from './harnessExtension.ts';
import type { HarnessExtensionPayload } from './harnessExtension.ts';
import { routeInput } from './goalRouter.ts';
import type { WorkspaceDocument } from '../types.ts';

const SAMPLE_DOCS: WorkspaceDocument[] = [
  {
    id: 'doc-1',
    name: 'Quy_che_tin_chi.pdf',
    kind: 'pdf',
    sizeBytes: 4096,
    addedAt: '2026-12-03',
    category: 'Quy chế',
    pages: [
      {
        pageNumber: 8,
        heading: 'Điều 14. Công nhận tín chỉ',
        text: 'Học phần chuyển đổi đạt từ điểm C trở lên (6.5/10), độ tương đồng nội dung tối thiểu 80%, thời hạn bảo lưu không quá 5 năm.',
      },
    ],
  },
];

describe('harnessExtension', () => {
  it('matches agent/handoff/ủy thác/@agent prefixes and routes through dynamic extension registry', () => {
    const p1 = parseHarnessTrigger('agent: So sánh quy chế tín chỉ và lập checklist ôn tập');
    assert.ok(p1);
    assert.equal(p1.objective, 'So sánh quy chế tín chỉ và lập checklist ôn tập');
    assert.equal(p1.targetAgent, undefined);

    const p2 = parseHarnessTrigger('@codex Kiểm tra điểm mâu thuẫn trong đề cương');
    assert.ok(p2);
    assert.equal(p2.targetAgent, 'codex');
    assert.equal(p2.objective, 'Kiểm tra điểm mâu thuẫn trong đề cương');

    const resolved = resolveExtension('ủy thác: Lập kế hoạch ôn tập tín chỉ');
    assert.ok(resolved);
    assert.equal(resolved.extension.id, 'harness');

    const routed = routeInput('handoff: Tổng hợp điều kiện bảo lưu tín chỉ');
    assert.equal(routed.kind, 'extension');
    assert.equal(routed.extensionId, 'harness');
    assert.equal(routed.tab, 'extension');
  });

  it('builds narrow structured handoff payload with objective, state, evidence, and boundary', () => {
    const handoff = buildHandoffPayload('Điều kiện bảo lưu tín chỉ tương đương', {
      documents: SAMPLE_DOCS,
      selectedDocId: 'doc-1',
      notes: [],
    });

    assert.equal(handoff.objective, 'Điều kiện bảo lưu tín chỉ tương đương');
    assert.equal(handoff.state.docCount, 1);
    assert.equal(handoff.state.selectedDoc, 'Quy_che_tin_chi.pdf');
    assert.equal(handoff.boundary.readOnly, true);
    assert.ok(handoff.evidence.length >= 1);
    assert.equal(handoff.evidence[0].pageNumber, 8);
  });

  it('posts structured payload to /api/harness/run and returns action_card ViewSpec', async () => {
    const ext = getExtension('harness');
    assert.ok(ext);

    let sentBody: Record<string, unknown> | null = null;
    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          mode: 'external-harness',
          targetAgent: 'codex-researcher',
          status: 'completed',
          endpoint: 'https://harness.local',
          summary: 'Đã đối chiếu Điều 14 và tạo 2 hành động đề xuất.',
          rationale: ['Dựa trực tiếp trên trang 8 của Quy_che_tin_chi.pdf.'],
          actions: [
            { id: 'a1', kind: 'save_note', label: 'lưu tóm tắt' },
            { id: 'a2', kind: 'run_command', label: '/rat status', command: ['status'] },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const result = await ext.run('@codex Đối chiếu điều kiện bảo lưu tín chỉ', {
      documents: SAMPLE_DOCS,
      selectedDocId: 'doc-1',
      fetchImpl: mockFetch,
    });

    assert.ok(sentBody);
    assert.ok(
      'objective' in sentBody &&
        'state' in sentBody &&
        'evidence' in sentBody &&
        'boundary' in sentBody &&
        'case_brief' in sentBody
    );
    assert.equal(result.viewSpec.kind, 'action_card');
    assert.equal(result.viewSpec.actionCard?.targetAgent, 'codex-researcher');
    assert.equal(result.viewSpec.actionCard?.status, 'completed');
    assert.equal(result.viewSpec.actionCard?.actions.length, 2);
    assert.equal(result.viewSpec.actionCard?.actions[1].command, '/rat status');
    const payload = result.payload as HarnessExtensionPayload;
    assert.equal(payload.mode, 'external-harness');
    assert.equal(payload.caseBrief.source, 'rat_ui');
    assert.equal(payload.caseReport.verifier_verdict.status, 'verified');
  });

  it('falls back cleanly to deterministic local stub when /api/harness/run is unreachable', async () => {
    const ext = getExtension('harness');
    assert.ok(ext);

    const offlineFetch = (async () => {
      throw new Error('network unreachable');
    }) as typeof fetch;

    const result = await ext.run('agent: Lập kế hoạch kiểm tra tín chỉ', {
      documents: SAMPLE_DOCS,
      fetchImpl: offlineFetch,
    });

    assert.equal(result.viewSpec.kind, 'action_card');
    assert.equal(result.viewSpec.actionCard?.status, 'fallback');
    assert.equal(result.viewSpec.actionCard?.targetAgent, 'local-harness-stub');
    assert.equal(result.viewSpec.actionCard?.caseReport?.verifier_verdict.status, 'low');
    assert.ok((result.viewSpec.actionCard?.actions.length ?? 0) >= 2);
  });
});
