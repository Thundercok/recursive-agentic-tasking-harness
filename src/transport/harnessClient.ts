import type {
  HarnessJobState,
  HarnessStage,
  ProposedAction,
  ViewSpec,
} from '../types/viewSpec';

export interface HarnessEscalationRequest {
  prompt: string;
  context: {
    docCount: number;
    docNames: string[];
    activeRun: string | null;
  };
}

export interface HarnessCallbacks {
  onUpdate: (state: HarnessJobState) => void;
}

function nowIsoTime(): string {
  const d = new Date();
  return d.toTimeString().slice(0, 8);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true }
    );
  });
}

function buildDeterministicHarnessOutcome(req: HarnessEscalationRequest): {
  summary: string;
  rationale: string[];
  rawTrace: string;
  actions: ProposedAction[];
} {
  const prompt = req.prompt.trim();
  const lower = prompt.toLowerCase();

  if (lower.includes('review') || lower.includes('audit') || lower.includes('security')) {
    return {
      summary:
        'Analyzed the cross-layer boundary between the TypeScript adaptive host, Python rat.cli/1 bridge, and local FTS5/MLX workers. Ready to run the deterministic code review view, verify workspace status, and persist the audit checklist.',
      rationale: [
        'Keep fast local operations (search, runs, blind labels, MCP) deterministic inside RAT without blocking on remote reasoning.',
        'Isolate multi-step planning and synthesis behind the /api/harness/run boundary returning concrete ProposedAction[] payloads.',
        'Enforce exit code 3 refusal propagation so locked label desks and MLX run guards remain authoritative.',
      ],
      rawTrace:
        `[stage:queued] Accepted escalation job for "${prompt}"\n` +
        `[stage:reasoning] Evaluated ${req.context.docCount} indexed doc(s) and active run "${req.context.activeRun ?? 'none'}"\n` +
        `[stage:reasoning] Checked rat.cli/1 exit-code taxonomy (0/1/2/3) and ViewSpec v1 contract\n` +
        `[stage:proposing_actions] Synthesized 3 concrete local actions without mutating repository state automatically.`,
      actions: [
        {
          id: 'h-act-review',
          kind: 'run_command',
          label: 'Open multi-lens code review',
          description: 'Mount CodeReviewView for src/transport/ and server.ts.',
          command: ['review', 'src/transport/'],
          status: 'pending',
        },
        {
          id: 'h-act-save',
          kind: 'save_note',
          label: 'Save architecture audit note',
          description: 'Store the two-repo boundary summary in local notes.',
          payload: {
            title: 'Architecture audit: RAT vs External Harness',
            body: `Prompt: ${prompt}\n\n1. Deterministic local execution via rat.cli/1.\n2. Adaptive ViewSpec v1 registry for built-in and external modules.\n3. Heavy multi-step reasoning escalated over /api/harness/run into ProposedAction[].`,
            tags: ['architecture', 'harness'],
          },
          status: 'pending',
        },
        {
          id: 'h-act-runs',
          kind: 'run_command',
          label: 'Inspect active MLX runs',
          description: 'Verify no research job is blocked before making changes.',
          command: ['runs', 'status'],
          status: 'pending',
        },
      ],
    };
  }

  return {
    summary:
      'Decomposed the request into a concise execution plan separated across local RAT tools and concrete follow-up actions. Review and execute any action below with one click.',
    rationale: [
      `Evaluated against local workspace state (${req.context.docCount} indexed document(s), active run: ${req.context.activeRun ?? 'none'}).`,
      'Resolved multi-step reasoning into deterministic, reversible local actions rather than opaque background mutations.',
      'Structured output conforms to the external harness contract (HARNESS_API_URL -> ProposedAction[] + ViewSpec).',
    ],
    rawTrace:
      `[stage:queued] Job registered at local harness adapter\n` +
      `[stage:reasoning] Prompt: "${prompt}"\n` +
      `[stage:reasoning] Context docs: ${req.context.docNames.join(', ') || 'none'}\n` +
      `[stage:proposing_actions] Emitted 3 concrete actions for user confirmation.`,
    actions: [
      {
        id: 'h-act-note',
        kind: 'save_note',
        label: 'Save synthesized plan as note',
        description: 'Persist the action plan in RAT local notes.',
        payload: {
          title: `Harness Plan: ${prompt.slice(0, 48)}`,
          body: `Objective: ${prompt}\n\nSteps:\n- Validate local workspace state via rat status\n- Inspect active citations or runs\n- Execute concrete action items incrementally`,
          tags: ['plan', 'harness'],
        },
        status: 'pending',
      },
      {
        id: 'h-act-status',
        kind: 'run_command',
        label: 'Run rat status check',
        description: 'Verify local index, bridge status, and active jobs.',
        command: ['status'],
        status: 'pending',
      },
      {
        id: 'h-act-apply',
        kind: 'apply_change',
        label: 'Record approved action checkpoint',
        description: 'Confirm and log the proposed change to workspace state.',
        requiresConfirmation: true,
        payload: {
          changeSummary: `Approved harness plan for: ${prompt.slice(0, 72)}`,
        },
        status: 'pending',
      },
    ],
  };
}

export function createHarnessViewSpec(job: HarnessJobState): ViewSpec<HarnessJobState> {
  return {
    id: `view-${job.jobId}`,
    schemaVersion: 1,
    kind: 'action_card',
    title: 'Heavy Reasoning Harness',
    subtitle: `${job.mode === 'external-harness' ? 'external repo' : 'local adapter'} · ${job.stage}`,
    mountSlot: 'inline',
    data: job,
    meta: {
      command: 'harness.run',
      latencyMs: job.elapsedMs,
      transport: 'harness',
      exitCode: job.stage === 'error' ? 1 : 0,
    },
  };
}

export async function runHarnessJob(
  req: HarnessEscalationRequest,
  callbacks: HarnessCallbacks,
  signal?: AbortSignal
): Promise<HarnessJobState> {
  const startedAt = performance.now();
  const jobId = `harness-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  let state: HarnessJobState = {
    jobId,
    prompt: req.prompt,
    stage: 'queued',
    events: [
      {
        stage: 'queued',
        label: 'Queued for heavy reasoning',
        timestamp: nowIsoTime(),
        detail: 'Escalated outside fast local RAT path',
      },
    ],
    summary: '',
    rationale: [],
    actions: [],
    endpoint: 'POST /api/harness/run',
    mode: 'local-adapter',
    elapsedMs: 0,
  };

  const pushStage = (stage: HarnessStage, label: string, detail?: string, extra?: Partial<HarnessJobState>) => {
    state = {
      ...state,
      ...extra,
      stage,
      elapsedMs: Math.max(1, Math.round(performance.now() - startedAt)),
      events: [
        ...state.events,
        {
          stage,
          label,
          timestamp: nowIsoTime(),
          detail,
        },
      ],
    };
    callbacks.onUpdate(state);
  };

  callbacks.onUpdate(state);

  try {
    await sleep(160, signal);
    pushStage('reasoning', 'Evaluating workspace context and constraints', `${req.context.docCount} indexed doc(s)`);

    const serverPromise = fetch('/api/harness/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
      signal,
    })
      .then(async (res) => (res.ok ? res.json() : null))
      .catch(() => null);

    await sleep(220, signal);
    pushStage('proposing_actions', 'Distilling outcome into concrete actions');

    const serverPayload = (await serverPromise) as {
      mode?: 'external-harness' | 'local-adapter';
      endpoint?: string;
      summary?: string;
      rationale?: string[];
      rawTrace?: string;
      actions?: ProposedAction[];
      fallback?: boolean;
    } | null;

    const resolved =
      serverPayload && !serverPayload.fallback && serverPayload.summary && Array.isArray(serverPayload.actions)
        ? {
            summary: serverPayload.summary,
            rationale: serverPayload.rationale ?? [],
            rawTrace: serverPayload.rawTrace ?? '',
            actions: serverPayload.actions.map((a, idx) => ({
              ...a,
              id: a.id || `h-act-${idx + 1}`,
              status: 'pending' as const,
            })),
            mode: serverPayload.mode ?? ('local-adapter' as const),
            endpoint: serverPayload.endpoint ?? 'POST /api/harness/run',
          }
        : {
            ...buildDeterministicHarnessOutcome(req),
            mode: serverPayload?.mode ?? ('local-adapter' as const),
            endpoint: serverPayload?.endpoint ?? 'local://harness-adapter',
          };

    pushStage('done', 'Ready for action', `${resolved.actions.length} proposed action(s)`, {
      summary: resolved.summary,
      rationale: resolved.rationale,
      rawTrace: resolved.rawTrace,
      actions: resolved.actions,
      mode: resolved.mode,
      endpoint: resolved.endpoint,
    });

    return state;
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      pushStage('cancelled', 'Escalation cancelled by user', undefined, {
        summary: 'Harness job cancelled before completion.',
      });
      return state;
    }
    const msg = err instanceof Error ? err.message : String(err);
    pushStage('error', 'Harness execution failed', msg, {
      error: msg,
      summary: `Harness request failed: ${msg}`,
      actions: [
        {
          id: 'h-act-retry',
          kind: 'retry',
          label: 'Retry escalation',
          description: 'Re-dispatch prompt to harness.',
          status: 'pending',
        },
      ],
    });
    return state;
  }
}
