import { hybridSearchPages } from './hybridSearch';
import { registerExtension } from './extensions';
import type {
  DeskExtension,
  ExtensionActionItem,
  ExtensionContext,
  ExtensionRunResult,
} from './extensions';
import { buildCaseBrief, normalizeCaseReport } from './caseContract';
import type { CaseBrief, CaseReport } from './caseContract';

export interface HandoffEvidenceItem {
  docName: string;
  pageNumber: number;
  snippet: string;
}

export interface HandoffPayload {
  objective: string;
  state: {
    docCount: number;
    docNames: string[];
    noteCount: number;
    selectedDoc: string | null;
  };
  evidence: HandoffEvidenceItem[];
  boundary: {
    maxActions: number;
    readOnly: boolean;
    allowedActionKinds: Array<'save_note' | 'run_command' | 'open_view'>;
  };
}

export interface HarnessExtensionPayload {
  handoff: HandoffPayload;
  caseBrief: CaseBrief;
  caseReport: CaseReport;
  mode: 'external-harness' | 'local-adapter' | 'local-stub';
  endpoint: string;
  elapsedMs?: number;
}

interface RawHarnessAction {
  id?: string;
  kind?: string;
  label?: string;
  description?: string;
  command?: string | string[];
  noteTitle?: string;
  noteContent?: string;
  tab?: string;
}

interface HarnessApiResponse {
  mode?: string;
  targetAgent?: string;
  status?: string;
  endpoint?: string;
  elapsedMs?: number;
  fallback?: boolean;
  summary?: string;
  rationale?: string[];
  actions?: RawHarnessAction[];
  case_report?: unknown;
  error?: string;
}

const HARNESS_PREFIX_RE =
  /^(?:(?:agent|harness|handoff|escalate|ủy\s+thác|uy\s+thac|bàn\s+giao|ban\s+giao)(?:\s*[:\-]\s*|\s+)|@([a-zA-Z0-9_-]{2,32})\s+)([\s\S]+)$/i;

export function parseHarnessTrigger(
  rawInput: string
): { objective: string; targetAgent?: string } | null {
  const trimmed = rawInput.trim();
  const match = trimmed.match(HARNESS_PREFIX_RE);
  if (!match) return null;
  const targetAgent = match[1]?.trim() || undefined;
  const objective = (match[2] ?? '').trim();
  if (!objective) return null;
  return { objective, targetAgent };
}

export function buildHandoffPayload(
  objective: string,
  ctx: ExtensionContext
): HandoffPayload {
  const selectedDocObj =
    ctx.documents.find((d) => d.id === ctx.selectedDocId) ?? null;

  const hits =
    ctx.documents.length > 0
      ? hybridSearchPages(ctx.documents, objective, {
          docId: selectedDocObj?.id,
          limit: 3,
        })
      : [];

  return {
    objective: objective.trim(),
    state: {
      docCount: ctx.documents.length,
      docNames: ctx.documents.slice(0, 8).map((d) => d.name),
      noteCount: ctx.notes?.length ?? 0,
      selectedDoc: selectedDocObj?.name ?? null,
    },
    evidence: hits.map((h) => ({
      docName: h.docName,
      pageNumber: h.pageNumber,
      snippet: h.snippet.slice(0, 280),
    })),
    boundary: {
      maxActions: 4,
      readOnly: true,
      allowedActionKinds: ['save_note', 'run_command', 'open_view'],
    },
  };
}

function normalizeCommand(raw?: string | string[]): string | undefined {
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim();
    return trimmed.startsWith('/') ? trimmed : `/rat ${trimmed}`;
  }
  if (Array.isArray(raw) && raw.length > 0) {
    const joined = raw
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .join(' ')
      .trim();
    if (!joined) return undefined;
    return joined.startsWith('/') ? joined : `/rat ${joined}`;
  }
  return undefined;
}

function normalizeActions(
  rawActions: RawHarnessAction[] | undefined,
  handoff: HandoffPayload
): ExtensionActionItem[] {
  const normalized: ExtensionActionItem[] = [];
  for (const [idx, item] of (rawActions ?? []).slice(0, handoff.boundary.maxActions).entries()) {
    if (!item?.label) continue;
    if (item.kind === 'save_note') {
      normalized.push({
        id: item.id || `act-note-${idx}`,
        kind: 'save_note',
        label: item.label,
        description: item.description,
        noteTitle: item.noteTitle || `Bàn giao: ${handoff.objective.slice(0, 46)}`,
        noteContent:
          item.noteContent ||
          `## Mục tiêu bàn giao\n${handoff.objective}\n\n- Số tệp: ${handoff.state.docCount}\n- Bằng chứng: ${handoff.evidence.length} đoạn`,
      });
    } else if (item.kind === 'run_command') {
      const cmd = normalizeCommand(item.command);
      if (cmd) {
        normalized.push({
          id: item.id || `act-cmd-${idx}`,
          kind: 'run_command',
          label: item.label,
          description: item.description,
          command: cmd,
        });
      }
    } else if (item.kind === 'open_view') {
      const tab =
        item.tab === 'notes' || item.tab === 'translate' || item.tab === 'desk'
          ? item.tab
          : 'notes';
      normalized.push({
        id: item.id || `act-view-${idx}`,
        kind: 'open_view',
        label: item.label,
        description: item.description,
        tab,
      });
    }
  }
  return normalized;
}

export function buildCaseBriefFromHandoff(handoff: HandoffPayload): CaseBrief {
  return buildCaseBrief({
    question: handoff.objective,
    evidence: handoff.evidence.map((ev, idx) => ({
      path: `${ev.docName}#p${ev.pageNumber}`,
      excerpt: ev.snippet,
      score: Number(Math.max(0.1, 1 - idx * 0.15).toFixed(2)),
    })),
    budget: {
      max_steps: Math.max(4, handoff.boundary.maxActions * 2),
      max_seconds: 120,
      max_tokens: 16000,
    },
    approvedByUser: true,
    source: 'rat_ui',
  });
}

function buildFallbackCaseReport(
  caseBrief: CaseBrief,
  handoff: HandoffPayload,
  targetAgent: string,
  outcome: string,
  elapsedMs = 0,
  mode: HarnessExtensionPayload['mode'] = 'local-stub'
): CaseReport {
  const claims = handoff.evidence.map((ev, idx) => ({
    text: `Đối chiếu trích đoạn từ ${ev.docName} (tr.${ev.pageNumber}).`,
    evidence_refs: [`${ev.docName}#p${ev.pageNumber}`, `brief:${caseBrief.case_id}:ev${idx + 1}`],
  }));

  const isLocalStub = mode === 'local-stub';
  return {
    case_id: caseBrief.case_id,
    status: isLocalStub ? 'partial' : 'solved',
    answer: outcome,
    claims,
    cost: {
      tokens: 0,
      seconds: Number((elapsedMs / 1000).toFixed(2)),
      agents: [{ name: targetAgent, version: isLocalStub ? 'stub-v0' : 'adapter-v0' }],
    },
    verifier_verdict: {
      status: isLocalStub ? 'low' : claims.length > 0 ? 'verified' : 'low',
      unsupported_claims: isLocalStub
        ? ['Chạy ở chế độ local stub — chưa có nhật ký thực thi từ rat_core.']
        : [],
    },
  };
}

export function buildDeterministicHandoffResult(
  handoff: HandoffPayload,
  targetAgent?: string,
  existingBrief?: CaseBrief
): ExtensionRunResult<HarnessExtensionPayload> {
  const caseBrief = existingBrief ?? buildCaseBriefFromHandoff(handoff);
  const resolvedAgent = targetAgent || 'local-harness-stub';
  const searchTerms = handoff.objective
    .split(/\s+/)
    .filter((w) => w.length > 2)
    .slice(0, 4)
    .join(' ');

  const actions: ExtensionActionItem[] = [
    {
      id: 'act-save-handoff',
      kind: 'save_note',
      label: 'lưu vào sổ tay',
      description: 'Lưu mục tiêu và bằng chứng đã đóng gói vào Sổ tay',
      noteTitle: `Bàn giao: ${handoff.objective.slice(0, 46)}`,
      noteContent: [
        '## Mục tiêu bàn giao',
        handoff.objective,
        '',
        `- Case ID: \`${caseBrief.case_id}\``,
        `- Trạng thái kho: ${handoff.state.docCount} tệp, ${handoff.state.noteCount} ghi chú`,
        `- Bằng chứng đính kèm: ${handoff.evidence.length} đoạn`,
        ...handoff.evidence.map((e) => `- **${e.docName}** (tr.${e.pageNumber}): ${e.snippet}`),
      ].join('\n'),
    },
    {
      id: 'act-rat-status',
      kind: 'run_command',
      label: '/rat status',
      description: 'Kiểm tra trạng thái kho tài liệu RAT',
      command: '/rat status',
    },
  ];

  if (searchTerms) {
    actions.push({
      id: 'act-rat-search',
      kind: 'run_command',
      label: '/rat search',
      description: `Tìm "${searchTerms}" trong thư viện`,
      command: `/rat search ${searchTerms}`,
    });
  }

  const outcome = `Đã đóng gói case_brief "${handoff.objective.slice(0, 110)}" (${handoff.evidence.length} bằng chứng) ở chế độ local stub.`;
  const caseReport = buildFallbackCaseReport(
    caseBrief,
    handoff,
    resolvedAgent,
    outcome,
    0,
    'local-stub'
  );

  return {
    extensionId: 'harness',
    extensionLabel: 'ủy thác agent',
    viewSpec: {
      kind: 'action_card',
      title: 'Kế hoạch bàn giao agent',
      subtitle: `${handoff.state.docCount} tệp · ${handoff.evidence.length} bằng chứng`,
      badge: 'handoff',
      actionCard: {
        targetAgent: resolvedAgent,
        status: 'fallback',
        outcome,
        rationale: [
          `Biên an toàn: read-only, tối đa ${handoff.boundary.maxActions} hành động đề xuất.`,
          handoff.evidence.length > 0
            ? `Đính kèm ${handoff.evidence.length} trích đoạn từ ${handoff.evidence[0].docName}.`
            : 'Chưa có trích đoạn khớp sẵn; bạn có thể kiểm tra trạng thái kho hoặc lưu vào sổ tay.',
        ],
        boundaryNote: `read-only · ${handoff.evidence.length} evidence · max ${handoff.boundary.maxActions} actions`,
        actions,
        caseReport,
      },
    },
    payload: {
      handoff,
      caseBrief,
      caseReport,
      mode: 'local-stub',
      endpoint: 'local://harness-stub (browser)',
    },
    voiceLine: 'đã đóng gói case_brief và gợi ý bước tiếp theo ở chế độ local stub.',
    traceLabel: 'local stub · sẵn sàng',
  };
}

export const harnessExtension: DeskExtension<HarnessExtensionPayload> = {
  id: 'harness',
  label: 'ủy thác agent',
  toolTag: 'agent_handoff',

  match(input: string) {
    const parsed = parseHarnessTrigger(input);
    if (!parsed) return null;
    return {
      matched: true,
      payload: parsed.objective,
      label: parsed.targetAgent ? `ủy thác @${parsed.targetAgent}` : 'ủy thác agent ngoài',
    };
  },

  async run(
    input: string,
    ctx: ExtensionContext
  ): Promise<ExtensionRunResult<HarnessExtensionPayload>> {
    const parsed = parseHarnessTrigger(input) ?? { objective: input.trim(), targetAgent: undefined };
    const effectiveTargetAgent =
      parsed.targetAgent ||
      (ctx.preferredAgent && ctx.preferredAgent !== 'auto' ? ctx.preferredAgent : undefined);
    const handoff = buildHandoffPayload(parsed.objective, ctx);
    const caseBrief = buildCaseBriefFromHandoff(handoff);
    const fetchImpl = ctx.fetchImpl ?? globalThis.fetch;

    try {
      const resp = await fetchImpl('/api/harness/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...handoff,
          targetAgent: effectiveTargetAgent,
          case_brief: caseBrief,
        }),
      });

      if (!resp.ok) {
        return buildDeterministicHandoffResult(handoff, effectiveTargetAgent, caseBrief);
      }

      const data = (await resp.json()) as HarnessApiResponse;
      const mode: HarnessExtensionPayload['mode'] =
        data.mode === 'external-harness'
          ? 'external-harness'
          : data.mode === 'local-adapter'
            ? 'local-adapter'
            : 'local-stub';

      const status =
        mode === 'external-harness' || (mode === 'local-adapter' && !data.fallback)
          ? 'completed'
          : 'fallback';
      const targetAgent =
        data.targetAgent ||
        parsed.targetAgent ||
        (mode === 'external-harness' ? 'external-harness' : 'local-harness-stub');

      const actions = normalizeActions(data.actions, handoff);
      const fallbackResult = buildDeterministicHandoffResult(handoff, targetAgent, caseBrief);
      const effectiveActions =
        actions.length > 0 ? actions : fallbackResult.viewSpec.actionCard?.actions ?? [];

      const outcome =
        (typeof data.summary === 'string' && data.summary.trim()) ||
        fallbackResult.viewSpec.actionCard?.outcome ||
        '';
      const rationale =
        Array.isArray(data.rationale) && data.rationale.length > 0
          ? data.rationale.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
          : fallbackResult.viewSpec.actionCard?.rationale;

      const caseReport =
        normalizeCaseReport(data.case_report, caseBrief.case_id, targetAgent) ??
        buildFallbackCaseReport(
          caseBrief,
          handoff,
          targetAgent,
          outcome,
          data.elapsedMs ?? 0,
          mode
        );

      return {
        extensionId: 'harness',
        extensionLabel: 'ủy thác agent',
        viewSpec: {
          kind: 'action_card',
          title: 'Kết quả bàn giao agent',
          subtitle: `${handoff.state.docCount} tệp · ${handoff.evidence.length} bằng chứng`,
          badge: mode === 'external-harness' ? 'external' : 'local stub',
          actionCard: {
            targetAgent,
            status,
            outcome,
            rationale,
            boundaryNote: `read-only · ${handoff.evidence.length} evidence · max ${handoff.boundary.maxActions} actions`,
            actions: effectiveActions,
            caseReport,
          },
        },
        payload: {
          handoff,
          caseBrief,
          caseReport,
          mode,
          endpoint: data.endpoint || 'local://harness-stub',
          elapsedMs: data.elapsedMs,
        },
        voiceLine:
          mode === 'external-harness'
            ? `agent ${targetAgent} đã hoàn tất (${caseReport.verifier_verdict.status}).`
            : 'đã đóng gói case_brief và gợi ý bước tiếp theo cho bạn.',
        traceLabel: `${targetAgent} · ${caseReport.verifier_verdict.status}`,
      };
    } catch {
      return buildDeterministicHandoffResult(handoff, parsed.targetAgent, caseBrief);
    }
  },
};

export function registerHarnessExtension(): void {
  registerExtension(harnessExtension);
}

registerHarnessExtension();
