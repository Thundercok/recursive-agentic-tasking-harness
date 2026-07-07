import type { SmartNote, ViewSpec, WorkspaceDocument } from '../types';
import { hybridSearchPages } from './hybridSearch';

export interface RatCliViewBlock {
  type?: string;
  data?: Record<string, unknown>;
}

export interface RatCliEnvelope {
  schema: 'rat.cli/1';
  command: string | null;
  argv?: string[];
  ok: boolean;
  exit_code: number;
  data?: Record<string, unknown>;
  view?: {
    schema_version?: number;
    artifact_id?: string;
    revision?: number;
    title?: string;
    subtitle?: string;
    blocks?: RatCliViewBlock[];
  };
  latency_ms?: number;
  transport?: string;
}

interface RatExecResponse {
  bridgeAvailable?: boolean;
  reason?: string;
  envelope?: RatCliEnvelope;
  schema?: string;
  exit_code?: number;
  data?: Record<string, unknown>;
  view?: RatCliEnvelope['view'];
  command?: string | null;
  argv?: string[];
  ok?: boolean;
  latency_ms?: number;
  transport?: string;
}

const BROWSER_ONLY_COMMANDS = new Set(['dedup', 'tools', 'help']);

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function parseSlashCommandArgv(rawCommand: string): string[] {
  const cleaned = rawCommand
    .trim()
    .replace(/^\/rat\b\s*/i, '')
    .replace(/^\//, '')
    .trim();
  if (!cleaned) return ['help'];

  const tokens: string[] = [];
  const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(cleaned)) !== null) {
    const token = match[1] ?? match[2] ?? match[3];
    if (token !== undefined && token.length > 0) {
      tokens.push(token);
    }
  }
  return tokens.length > 0 ? tokens : ['help'];
}

function normalizeExitCode(code: unknown, ok: boolean): 0 | 1 | 2 | 3 {
  const n = Number(code);
  if (n === 0 || n === 1 || n === 2 || n === 3) return n;
  return ok ? 0 : 1;
}

function stringifyCell(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function parseRatCliEnvelope(
  envelope: RatCliEnvelope,
  rawCommand: string
): ViewSpec {
  const exitCode = normalizeExitCode(envelope.exit_code, Boolean(envelope.ok));
  const blocks = Array.isArray(envelope.view?.blocks) ? envelope.view!.blocks : [];
  const data = envelope.data && typeof envelope.data === 'object' ? envelope.data : {};

  let title =
    (typeof envelope.view?.title === 'string' && envelope.view.title.trim()) ||
    (envelope.command ? `rat ${envelope.command}` : rawCommand.trim());
  let summary =
    (typeof envelope.view?.subtitle === 'string' && envelope.view.subtitle.trim()) || '';

  let columns: string[] = ['Mục', 'Nội dung'];
  let rows: string[][] = [];
  let refusalNote: string | undefined;

  for (const block of blocks) {
    const bData = block?.data && typeof block.data === 'object' ? block.data : {};
    const bType = (block?.type || '').toLowerCase();

    if (bType === 'table' && Array.isArray(bData.columns) && Array.isArray(bData.rows)) {
      columns = bData.columns.map((c) => stringifyCell(c));
      rows = (bData.rows as unknown[]).map((r) =>
        Array.isArray(r) ? r.map((cell) => stringifyCell(cell)) : [stringifyCell(r)]
      );
      continue;
    }

    if (bType === 'summary') {
      const text = typeof bData.text === 'string' ? bData.text.trim() : '';
      const bTitle = typeof bData.title === 'string' ? bData.title.trim() : '';
      if (text && !summary) summary = text;
      if (exitCode === 3 && text && !refusalNote) refusalNote = text;
      if (bTitle && text && rows.length === 0) {
        rows.push([bTitle, text]);
      }
      continue;
    }

    if (bType === 'details') {
      const bTitle = typeof bData.title === 'string' ? bData.title.trim() : 'Chi tiết';
      const content = typeof bData.content === 'string' ? bData.content.trim() : '';
      if (content) {
        const lines = content
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        if (lines.length > 1) {
          columns = ['Dòng', 'Kết quả CLI'];
          rows = lines.slice(0, 24).map((line, i) => [String(i + 1), line]);
        } else {
          rows.push([bTitle, content]);
        }
      }
      continue;
    }

    if ((bType === 'kv' || bType === 'metrics') && Array.isArray(bData.items)) {
      for (const item of bData.items as Array<Record<string, unknown>>) {
        const k = stringifyCell(item.label ?? item.key ?? item.name);
        const v = stringifyCell(item.value ?? item.text);
        rows.push([k, v]);
      }
      continue;
    }

    if (bType === 'list' && Array.isArray(bData.items)) {
      for (const item of bData.items as unknown[]) {
        if (item && typeof item === 'object') {
          const obj = item as Record<string, unknown>;
          rows.push([
            stringifyCell(obj.title ?? obj.label ?? obj.id ?? 'Mục'),
            stringifyCell(obj.subtitle ?? obj.detail ?? obj.text ?? obj.value ?? ''),
          ]);
        } else {
          rows.push(['•', stringifyCell(item)]);
        }
      }
    }
  }

  if (rows.length === 0) {
    const entries = Object.entries(data);
    if (entries.length > 0) {
      if (typeof data.stdout === 'string' && data.stdout.trim()) {
        const lines = data.stdout
          .trim()
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        columns = ['Dòng', 'Kết quả CLI'];
        rows = lines.slice(0, 24).map((line, idx) => [String(idx + 1), line]);
      } else {
        columns = ['Trường', 'Giá trị'];
        rows = entries.slice(0, 20).map(([k, v]) => [k, stringifyCell(v)]);
      }
    } else {
      rows = [['Trạng thái', exitCode === 0 ? 'Hoàn tất (exit 0)' : `Kết thúc với mã ${exitCode}`]];
    }
  }

  if (exitCode === 3) {
    const rawReason =
      refusalNote ||
      (typeof data.reason === 'string' && data.reason.trim()) ||
      (typeof data.error === 'string' && data.error.trim()) ||
      'Lệnh bị từ chối bởi chính sách bảo vệ của RAT CLI (exit 3).';
    refusalNote = rawReason;
    if (!summary) summary = rawReason;
    if (title === rawCommand.trim()) title = 'Lệnh bị từ chối (exit 3)';
  } else if (!summary) {
    if (exitCode === 0) {
      summary = 'Đã thực thi trực tiếp qua RAT Python CLI (rat.cli/1).';
    } else if (exitCode === 2) {
      summary =
        (typeof data.error === 'string' && data.error.trim()) ||
        'Tham số lệnh không hợp lệ (exit 2).';
    } else {
      summary =
        (typeof data.error === 'string' && data.error.trim()) ||
        'RAT Python CLI báo lỗi khi thực thi (exit 1).';
    }
  }

  return {
    command: rawCommand.trim(),
    title,
    summary,
    columns,
    rows,
    source: 'python-cli',
    exitCode,
    refusalNote,
    latencyMs: typeof envelope.latency_ms === 'number' ? envelope.latency_ms : undefined,
    actions: [
      { label: 'Xem trạng thái', command: '/rat status' },
      { label: 'Danh sách công cụ', command: '/rat tools' },
    ],
  };
}

export function executeSlashCommand(
  rawCommand: string,
  documents: WorkspaceDocument[],
  notes: SmartNote[]
): ViewSpec {
  const cleaned = rawCommand.trim().replace(/^\/rat\s*/i, '').trim();
  const [sub = 'help', ...rest] = cleaned.split(/\s+/);
  const arg = rest.join(' ').trim();
  const cmd = sub.toLowerCase();

  if (cmd === 'status') {
    const totalPages = documents.reduce((sum, d) => sum + d.pages.length, 0);
    const totalChars = documents.reduce(
      (sum, d) => sum + d.pages.reduce((pSum, p) => pSum + p.text.length, 0),
      0
    );
    return {
      command: '/rat status',
      title: 'Trạng thái bàn làm việc RAT',
      summary: `${documents.length} tài liệu đã đánh chỉ mục (${totalPages} trang · ${Math.round(totalChars / 1000)}k ký tự) · ${notes.length} ghi chú đã lưu.`,
      columns: ['Tài liệu', 'Loại', 'Trang', 'Dung lượng', 'Danh mục'],
      rows: documents.map((d) => [
        d.name,
        d.kind.toUpperCase(),
        String(d.pages.length),
        formatBytes(d.sizeBytes),
        d.category,
      ]),
      actions: [
        { label: 'Kiểm tra trùng lặp', command: '/rat dedup' },
        { label: 'Danh sách công cụ', command: '/rat tools' },
      ],
      source: 'browser-fallback',
      exitCode: 0,
    };
  }

  if (cmd === 'search') {
    const query = arg || 'tín chỉ';
    const hits = hybridSearchPages(documents, query, { limit: 6 });
    return {
      command: `/rat search ${query}`,
      title: `Kết quả tìm lai: "${query}"`,
      summary:
        hits.length > 0
          ? `Tìm thấy ${hits.length} trang khớp bằng BM25 + 3-gram cosine (RRF k=60).`
          : `Không có trang nào khớp với "${query}" trong ${documents.length} tài liệu hiện có.`,
      columns: ['Tài liệu', 'Trang', 'Điểm', 'Trích đoạn'],
      rows: hits.map((h) => [
        h.docName,
        `trang ${h.pageNumber}`,
        h.score.toFixed(2),
        h.snippet.slice(0, 96) + (h.snippet.length > 96 ? '…' : ''),
      ]),
      actions: [{ label: 'Xem trạng thái chỉ mục', command: '/rat status' }],
      source: 'browser-fallback',
      exitCode: 0,
    };
  }

  if (cmd === 'dedup') {
    // Detect duplicate names or very similar normalized text lengths
    const seen = new Map<string, WorkspaceDocument[]>();
    for (const doc of documents) {
      const key = doc.name.toLowerCase().replace(/\s*\(\d+\)|\s*v\d+/g, '').trim();
      const bucket = seen.get(key) ?? [];
      bucket.push(doc);
      seen.set(key, bucket);
    }
    const dupes = Array.from(seen.entries()).filter(([, list]) => list.length > 1);
    return {
      command: '/rat dedup',
      title: 'Kiểm tra tài liệu trùng lặp',
      summary:
        dupes.length === 0
          ? `Không phát hiện bản sao trùng lặp trong ${documents.length} tài liệu.`
          : `Phát hiện ${dupes.length} nhóm tài liệu có tên hoặc phiên bản trùng.`,
      columns: ['Nhóm', 'Số bản', 'Danh sách tệp'],
      rows:
        dupes.length > 0
          ? dupes.map(([key, list]) => [key, String(list.length), list.map((d) => d.name).join(', ')])
          : [['Toàn bộ thư viện', '0 trùng', 'Tất cả tệp hiện đều duy nhất']],
      actions: [{ label: 'Xem trạng thái chỉ mục', command: '/rat status' }],
      source: 'browser-fallback',
      exitCode: 0,
    };
  }

  if (cmd === 'tools') {
    return {
      command: '/rat tools',
      title: 'Danh mục thao tác RAT Kernel & Core',
      summary: 'Các lệnh chạy trực tiếp ngay tại ô soạn mà không cần rời bàn làm việc.',
      columns: ['Lệnh / Tiền tố', 'Chức năng', 'Ví dụ'],
      rows: [
        ['agent: / @<lane>', 'Chạy tác vụ qua rat_core với kiểm chứng xác định', 'agent: kiểm tra kiến trúc'],
        ['/handoff', 'Nén phiên làm việc thành bản bàn giao gọn', '/handoff'],
        ['/vitals · /history · /evolve', 'Mở nhanh tab sức khỏe phiên, lịch sử diff hoặc evolve', '/vitals'],
        ['ghi chú: <nội dung>', 'Lưu nhanh ghi chú Markdown vào sổ tay', 'ghi chú: việc cần làm'],
        ['dịch: <đoạn văn>', 'Dịch Anh ↔ Việt cục bộ có chú giải thuật ngữ', 'dịch: Reciprocal Rank Fusion'],
        ['tìm: <từ khóa>', 'Tìm kiếm lai BM25 + ngữ nghĩa theo trang tệp', 'tìm: Dijkstra'],
        ['/rat status · /rat dedup', 'Thống kê chỉ mục & kiểm tra tệp trùng lặp', '/rat status'],
      ],
      actions: [
        { label: 'Chạy /rat status', command: '/rat status' },
        { label: 'Mở vitals', command: '/vitals' },
      ],
      source: 'browser-fallback',
      exitCode: 0,
    };
  }

  return {
    command: '/rat help',
    title: 'Hướng dẫn lệnh /rat',
    summary: 'Gõ câu hỏi tự nhiên, tiền tố lệnh hoặc mở nhanh các góc nhìn của rat_core.',
    columns: ['Lệnh', 'Mô tả'],
    rows: [
      ['agent: <tác vụ>', 'Ủy thác tác vụ cho rat_core (hỗ trợ @claude, @ollama, @agy-claude)'],
      ['/vitals · /handoff', 'Kiểm tra sức khỏe ngữ cảnh Claude/Antigravity & nén bàn giao'],
      ['/history · /evolve', 'Xem runlog.jsonl + raw diff hoặc gợi ý cải thiện hệ thống'],
      ['/rat status', 'Xem toàn bộ tài liệu đã nạp và số trang chỉ mục'],
      ['/rat search <từ khóa>', 'Chạy tìm kiếm lai dạng bảng ViewSpec'],
      ['/rat dedup', 'Kiểm tra tệp trùng tên / phiên bản'],
      ['/rat debug', 'Bật/tắt Chuột Lab kiểm thử trên bản preview'],
    ],
    actions: [
      { label: 'Xem trạng thái', command: '/rat status' },
      { label: 'Xem công cụ', command: '/rat tools' },
    ],
    source: 'browser-fallback',
    exitCode: 0,
  };
}

/**
 * Executes a `/rat <cmd>` slash command via POST /api/rat/exec (rat.cli/1 envelope),
 * preserving exit codes 0, 1, 2, and 3 (refused). Gracefully falls back to the
 * in-browser handler if the server or Python CLI is unreachable or does not expose
 * browser-local commands (`dedup`, `tools`, `help`).
 */
export async function executeSlashCommandWithBridge(
  rawCommand: string,
  documents: WorkspaceDocument[],
  notes: SmartNote[],
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<ViewSpec> {
  const argv = parseSlashCommandArgv(rawCommand);
  const subcommand = (argv[0] ?? 'help').toLowerCase();

  try {
    const resp = await fetchImpl('/api/rat/exec', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ argv }),
    });

    const contentType = resp.headers?.get?.('content-type') ?? '';
    if (!contentType.includes('application/json') && !resp.ok) {
      return executeSlashCommand(rawCommand, documents, notes);
    }

    const payload = (await resp.json()) as RatExecResponse;

    // 1. Standard wrapped bridge response: { bridgeAvailable: true, envelope: rat.cli/1 }
    if (payload.bridgeAvailable === true && payload.envelope?.schema === 'rat.cli/1') {
      return parseRatCliEnvelope(payload.envelope, rawCommand);
    }

    // 2. Host explicitly reports local Python bridge unavailable -> graceful browser fallback
    if (payload.bridgeAvailable === false) {
      return executeSlashCommand(rawCommand, documents, notes);
    }

    // 3. Direct top-level rat.cli/1 envelope (e.g. HTTP 400 exit 2 from allowlist / invalid args)
    if (payload.schema === 'rat.cli/1') {
      const errText =
        payload.data && typeof payload.data.error === 'string' ? payload.data.error : '';
      if (BROWSER_ONLY_COMMANDS.has(subcommand) && /not in the RAT CLI allowlist/i.test(errText)) {
        return executeSlashCommand(rawCommand, documents, notes);
      }
      return parseRatCliEnvelope(payload as RatCliEnvelope, rawCommand);
    }

    return executeSlashCommand(rawCommand, documents, notes);
  } catch {
    // Unreachable backend / static preview -> fall back cleanly without throwing
    return executeSlashCommand(rawCommand, documents, notes);
  }
}
