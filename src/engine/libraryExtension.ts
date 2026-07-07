import type { WorkspaceDocument } from '../types';
import { registerExtension } from './extensions';
import type { DeskExtension, ExtensionContext, ExtensionRunResult } from './extensions';

export interface LibraryExtensionPayload {
  documents: WorkspaceDocument[];
  query: string;
  selectedDocId: string | null;
}

const LIBRARY_BARE_RE =
  /^(?:mở\s+)?(?:thư\s+viện|thu\s+vien|library|files?|tệp|tep|tài\s+liệu|tai\s+lieu|thêm\s+tệp|them\s+tep|tải\s+tệp|tai\s+tep|xem\s+tệp|xem\s+tài\s+liệu)$/i;

const LIBRARY_PREFIX_RE =
  /^(?:thư\s+viện|thu\s+vien|library|file|files|tệp|tep|tài\s+liệu|tai\s+lieu)\s*[:\-]\s*([\s\S]*)$/i;

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const libraryExtension: DeskExtension<LibraryExtensionPayload> = {
  id: 'library',
  label: 'tài liệu & tệp',
  toolTag: 'doc_library',

  match(input: string) {
    const trimmed = input.trim();
    if (LIBRARY_BARE_RE.test(trimmed)) {
      return {
        matched: true,
        payload: '',
        label: 'mở tiện ích tài liệu',
      };
    }
    const prefixed = trimmed.match(LIBRARY_PREFIX_RE);
    if (prefixed) {
      return {
        matched: true,
        payload: prefixed[1].trim(),
        label: prefixed[1].trim()
          ? `tìm tệp: ${prefixed[1].trim().slice(0, 28)}`
          : 'mở tiện ích tài liệu',
      };
    }
    return null;
  },

  async run(
    input: string,
    ctx: ExtensionContext
  ): Promise<ExtensionRunResult<LibraryExtensionPayload>> {
    const trimmed = input.trim();
    const prefixed = trimmed.match(LIBRARY_PREFIX_RE);
    const query = prefixed ? prefixed[1].trim() : '';
    const lowerQ = query.toLowerCase();

    const matchedDocs = query
      ? ctx.documents.filter(
          (doc) =>
            doc.name.toLowerCase().includes(lowerQ) ||
            doc.category.toLowerCase().includes(lowerQ) ||
            doc.pages.some((p) => p.text.toLowerCase().includes(lowerQ))
        )
      : ctx.documents;

    const rows = matchedDocs.map((doc) => [
      doc.name,
      doc.kind.toUpperCase(),
      `${doc.pages.length} trang`,
      formatSize(doc.sizeBytes),
    ]);

    return {
      extensionId: 'library',
      extensionLabel: 'tài liệu & tệp',
      viewSpec:
        matchedDocs.length > 0
          ? {
              kind: 'table',
              title: query ? `Tệp khớp "${query}"` : 'Tài liệu đang gắn với Chuột',
              subtitle: `${matchedDocs.length} tệp sẵn sàng hỏi đáp, đối chiếu nguồn hoặc đọc nhanh`,
              columns: ['Tên tệp', 'Định dạng', 'Số trang', 'Dung lượng'],
              rows: rows.map((cells) => ({ cells })),
            }
          : {
              kind: 'cards',
              title: 'Tiện ích tài liệu đang sẵn sàng',
              subtitle:
                'Kéo thả tệp bất kỳ vào cửa sổ hoặc bấm đính kèm — Chuột chỉ bật công cụ tệp khi bạn cần.',
              cards: [
                {
                  title: 'Đọc & đối chiếu nguồn',
                  body: 'Thả PDF, Markdown hoặc văn bản thuần để tìm kiếm cục bộ và trích dẫn đúng số trang.',
                  meta: 'on-demand extension',
                },
                {
                  title: 'Tách biệt khỏi màn hình chờ',
                  body: 'Không chiếm chỗ trên hộp lệnh khi bạn chỉ muốn ghi chú, dịch nhanh hoặc gọi agent.',
                  meta: 'library · 0 tệp',
                },
              ],
            },
      payload: {
        documents: matchedDocs,
        query,
        selectedDocId: ctx.selectedDocId ?? null,
      },
      voiceLine:
        matchedDocs.length > 0
          ? `tiện ích tài liệu có ${matchedDocs.length} tệp sẵn sàng cho bạn.`
          : 'tiện ích tài liệu mở sẵn — thả tệp bất kỳ vào khi bạn cần đọc nhé.',
      traceLabel: `${matchedDocs.length} tệp`,
    };
  },
};

registerExtension(libraryExtension);
