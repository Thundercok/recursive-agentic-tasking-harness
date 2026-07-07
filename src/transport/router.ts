import { foldVietnamese } from '../engine/hybridSearch';

export type RouteTarget =
  | 'local_cli'
  | 'local_search'
  | 'local_ask'
  | 'local_translate'
  | 'local_note'
  | 'external_module'
  | 'escalate_harness';

export interface RouteDecision {
  target: RouteTarget;
  label: string;
  reason: string;
  query: string;
  command?: string[];
  direction?: 'en-vi' | 'vi-en';
  moduleId?: string;
  overridden?: boolean;
}

export interface RouterModuleTrigger {
  id: string;
  title: string;
  triggers: string[];
}

export interface RouteContext {
  docCount: number;
  modules: RouterModuleTrigger[];
  forceTarget?: 'local' | 'harness';
}

const VIETNAMESE_DIACRITIC_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

const DIRECT_CLI_ROOTS = new Set([
  'status',
  'runs',
  'papers',
  'label',
  'labels',
  'tool',
  'tasks',
  'review',
  'native-sync',
  'doctor',
  'ask-file',
]);

const HEAVY_REASONING_PATTERNS = [
  /\b(architect|architecture|migration plan|migrate|redesign|trade[- ]?offs?|root cause|deep dive|multi[- ]?step|end[- ]?to[- ]?end plan|roadmap|refactor strategy|audit across|compare approaches|design doc|rfc|synthesis)\b/i,
  /\b(phan tich sau|kien truc|ke hoach chuyen doi|danh gia tong the|so sanh phuong an|thiet ke he thong)\b/i,
];

function splitShellWords(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

export function routeUserInput(rawInput: string, context: RouteContext): RouteDecision {
  const trimmed = rawInput.trim();
  const folded = foldVietnamese(trimmed);

  // 1. Explicit user prefix overrides
  if (/^\/harness\b/i.test(trimmed) || /^\/deep\b/i.test(trimmed)) {
    const query = trimmed.replace(/^\/(?:harness|deep)\s*/i, '').trim() || trimmed;
    return {
      target: 'escalate_harness',
      label: 'harness / forced',
      reason: 'Explicit /harness override routes directly to the heavy-reasoning harness.',
      query,
      overridden: true,
    };
  }

  if (/^\/(?:rat|cli)\b/i.test(trimmed)) {
    const body = trimmed.replace(/^\/(?:rat|cli)\s*/i, '').trim();
    const argv = splitShellWords(body);
    const cmd = argv[0] || 'status';
    return {
      target: 'local_cli',
      label: `local / ${cmd}`,
      reason: 'Explicit /rat CLI invocation.',
      query: body || 'status',
      command: argv.length > 0 ? argv : ['status'],
      overridden: true,
    };
  }

  if (/^\/local\b/i.test(trimmed)) {
    const query = trimmed.replace(/^\/local\s*/i, '').trim();
    return routeUserInput(query, { ...context, forceTarget: 'local' });
  }

  if (context.forceTarget === 'harness') {
    return {
      target: 'escalate_harness',
      label: 'harness / override',
      reason: 'Routed to external heavy-reasoning harness by user toggle.',
      query: trimmed,
      overridden: true,
    };
  }

  // 2. Explicit module command or registered external module trigger
  const explicitModuleMatch = trimmed.match(/^(?:\/module|module:)\s+([^\s]+)(?:\s+(.+))?$/i);
  if (explicitModuleMatch) {
    const token = explicitModuleMatch[1].toLowerCase();
    const rest = (explicitModuleMatch[2] ?? '').trim();
    const matched = context.modules.find(
      (m) =>
        m.id.toLowerCase() === token ||
        m.id.toLowerCase().includes(token) ||
        m.triggers.some((t) => t.toLowerCase() === token || t.toLowerCase().includes(token))
    );
    if (matched) {
      return {
        target: 'external_module',
        label: `module / ${matched.id}`,
        reason: `Explicit module trigger for ${matched.title}.`,
        query: rest || trimmed,
        moduleId: matched.id,
      };
    }
  }

  for (const mod of context.modules) {
    for (const trigger of mod.triggers) {
      const normalizedTrigger = foldVietnamese(trigger).trim();
      if (
        normalizedTrigger.length >= 3 &&
        (folded === normalizedTrigger ||
          folded.startsWith(`${normalizedTrigger} `) ||
          folded.includes(` ${normalizedTrigger}`))
      ) {
        return {
          target: 'external_module',
          label: `module / ${mod.id}`,
          reason: `Matched registered module trigger "${trigger}".`,
          query: trimmed,
          moduleId: mod.id,
        };
      }
    }
  }

  // 3. Direct deterministic RAT CLI commands
  const words = splitShellWords(trimmed);
  const firstWord = (words[0] ?? '').toLowerCase();
  if (DIRECT_CLI_ROOTS.has(firstWord)) {
    return {
      target: 'local_cli',
      label: `local / ${firstWord}`,
      reason: `Direct RAT CLI command (${firstWord}) via rat.cli/1.`,
      query: trimmed,
      command: words,
    };
  }

  // Natural-language shortcuts to deterministic CLI commands
  if (/^(check|show|watch|monitor)\s+(mlx\s+)?(runs?|jobs?|training)\b/i.test(folded)) {
    return {
      target: 'local_cli',
      label: 'local / runs',
      reason: 'Local MLX and research run monitor.',
      query: trimmed,
      command: ['runs', 'status'],
    };
  }
  if (/^(pause|stop)\s+(mlx\s+)?(run|job)\b/i.test(folded)) {
    const name = words.slice(2).join(' ').trim();
    return {
      target: 'local_cli',
      label: 'local / runs pause',
      reason: 'Send SIGSTOP to active MLX run (requires exact run name guard).',
      query: trimmed,
      command: name ? ['runs', 'pause', name] : ['runs', 'pause'],
    };
  }
  if (/^(resume|continue)\s+(mlx\s+)?(run|job)\b/i.test(folded)) {
    const name = words.slice(2).join(' ').trim();
    return {
      target: 'local_cli',
      label: 'local / runs resume',
      reason: 'Send SIGCONT to paused MLX run.',
      query: trimmed,
      command: name ? ['runs', 'resume', name] : ['runs', 'resume'],
    };
  }
  if (/^(code\s+)?review\b/i.test(folded)) {
    const target = trimmed.replace(/^(?:code\s+)?review\s*/i, '').trim();
    return {
      target: 'local_cli',
      label: 'local / review',
      reason: 'Multi-lens deterministic code review view.',
      query: target || 'workspace',
      command: target ? ['review', target] : ['review'],
    };
  }
  if (/^(show|list|check)\s+(running\s+)?(tasks|processes|cpu|memory|ram)\b/i.test(folded)) {
    return {
      target: 'local_cli',
      label: 'local / tasks',
      reason: 'Read-only local process & memory snapshot.',
      query: trimmed,
      command: ['tasks'],
    };
  }
  if (/^(open|show|list)\s+(blind\s+)?labels?\b/i.test(folded)) {
    return {
      target: 'local_cli',
      label: 'local / label',
      reason: 'Blind intervention label desk status.',
      query: trimmed,
      command: ['label'],
    };
  }

  // 4. Translation intent
  const translateMatch = trimmed.match(/^(?:translate|dich|dịch)\s*:?\s*(.+)$/i);
  if (translateMatch) {
    const body = translateMatch[1].trim();
    const wantsViToEn = /\b(to english|sang tieng anh|en)\b/i.test(folded) || VIETNAMESE_DIACRITIC_RE.test(body);
    return {
      target: 'local_translate',
      label: `local / translate (${wantsViToEn ? 'vi-en' : 'en-vi'})`,
      reason: 'Bilingual translation with glossary extraction.',
      query: body,
      direction: wantsViToEn ? 'vi-en' : 'en-vi',
    };
  }

  // 5. Smart Note intent
  const noteMatch = trimmed.match(/^(?:note|notes|save note|ghi chu|ghi chú|sổ tay|so tay)\s*:?\s*(.*)$/i);
  if (noteMatch) {
    return {
      target: 'local_note',
      label: 'local / notes',
      reason: 'Open or save a grounded workspace note.',
      query: (noteMatch[1] ?? '').trim(),
    };
  }

  // 6. Explicit hybrid search intent
  const searchMatch = trimmed.match(/^(?:search|find|grep|tim|tìm)\s*:?\s+(.+)$/i);
  if (searchMatch) {
    return {
      target: 'local_search',
      label: 'local / hybrid search',
      reason: 'Fast local FTS5/BM25 + semantic RRF retrieval.',
      query: searchMatch[1].trim(),
    };
  }

  // 7. Escalate heavy multi-step reasoning to external harness (unless /local forced)
  if (context.forceTarget !== 'local') {
    const matchesHeavyPattern = HEAVY_REASONING_PATTERNS.some((re) => re.test(trimmed) || re.test(folded));
    const isLongMultiClause =
      trimmed.length >= 130 && /\b(and|then|compare|propose|plan|refactor|audit|strategy|steps)\b/i.test(trimmed);

    if (matchesHeavyPattern || isLongMultiClause) {
      return {
        target: 'escalate_harness',
        label: 'harness / heavy reasoning',
        reason: 'Multi-step reasoning or architectural planning escalated to the external harness.',
        query: trimmed,
      };
    }
  }

  // 8. Default fast local path: grounded document Q&A + hybrid search
  return {
    target: context.docCount > 0 ? 'local_ask' : 'local_search',
    label: context.docCount > 0 ? 'local / cited qa' : 'local / search',
    reason:
      context.docCount > 0
        ? 'Fast local hybrid retrieval with page citations and literal verification.'
        : 'Fast local command and workspace lookup.',
    query: trimmed,
  };
}
