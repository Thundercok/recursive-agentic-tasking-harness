import type { SmartNote, ViewSpec, WorkspaceDocument } from '../types';
import { hybridSearchPages } from './hybridSearch';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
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
    };
  }

  if (cmd === 'tools') {
    return {
      command: '/rat tools',
      title: 'Danh mục thao tác RAT Web Kernel',
      summary: 'Các lệnh chạy trực tiếp ngay tại ô soạn mà không cần rời bàn làm việc.',
      columns: ['Lệnh / Tiền tố', 'Chức năng', 'Ví dụ'],
      rows: [
        ['Hỏi tự nhiên', 'Hỏi đáp kèm trích dẫn trang & kiểm chứng', 'Điều kiện công nhận tín chỉ là gì?'],
        ['tìm: <từ khóa>', 'Tìm kiếm lai BM25 + ngữ nghĩa theo trang', 'tìm: Dijkstra'],
        ['dịch: <đoạn văn>', 'Dịch Anh ↔ Việt có chú giải thuật ngữ', 'dịch: Reciprocal Rank Fusion'],
        ['quiz: <chủ đề>', 'Tạo câu hỏi trắc nghiệm ôn tập từ tài liệu', 'quiz: Cây đỏ-đen'],
        ['/rat status', 'Thống kê chỉ mục tài liệu & ghi chú', '/rat status'],
        ['/rat dedup', 'Phát hiện tệp trùng lặp trong thư viện', '/rat dedup'],
      ],
      actions: [
        { label: 'Chạy /rat status', command: '/rat status' },
        { label: 'Thử tìm tín chỉ', command: '/rat search tín chỉ' },
      ],
    };
  }

  return {
    command: '/rat help',
    title: 'Hướng dẫn lệnh /rat',
    summary: 'Gõ câu hỏi tự nhiên, từ khóa tìm tệp, hoặc một trong các lệnh nhanh sau.',
    columns: ['Lệnh', 'Mô tả'],
    rows: [
      ['/rat status', 'Xem toàn bộ tài liệu đã nạp và số trang chỉ mục'],
      ['/rat search <từ khóa>', 'Chạy tìm kiếm lai dạng bảng ViewSpec'],
      ['/rat dedup', 'Kiểm tra tệp trùng tên / phiên bản'],
      ['/rat tools', 'Liệt kê mọi năng lực trên bàn làm việc'],
    ],
    actions: [
      { label: 'Xem trạng thái', command: '/rat status' },
      { label: 'Xem công cụ', command: '/rat tools' },
    ],
  };
}
