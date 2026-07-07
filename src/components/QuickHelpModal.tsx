import { useEffect } from 'react';
import { Keyboard, Sparkles, X } from 'lucide-react';

interface QuickHelpModalProps {
  open: boolean;
  onClose: () => void;
}

interface ShortcutRow {
  keys: string[];
  label: string;
  detail: string;
}

const SHORTCUT_GROUPS: Array<{ title: string; items: ShortcutRow[] }> = [
  {
    title: 'Gọi & điều hướng Chuột',
    items: [
      {
        keys: ['⌘K', 'Ctrl+K'],
        label: 'Gọi Chuột & focus ô nhập',
        detail: 'Đưa Chuột về trung tâm bàn giấy và đặt con trỏ vào ô hỏi.',
      },
      {
        keys: ['/'],
        label: 'Nhập nhanh lệnh khi đang rảnh',
        detail: 'Nhảy ngay vào ô hỏi của Chuột mà không cần dùng chuột.',
      },
      {
        keys: ['Esc'],
        label: 'Đóng hộp thoại / thu gọn lớp',
        detail: 'Lần lượt đóng trợ giúp, trình đọc trang, bảng giấy, rồi thu về góc.',
      },
    ],
  },
  {
    title: 'Thao tác tài liệu & ghi chú',
    items: [
      {
        keys: ['Ctrl+S', '⌘S'],
        label: 'Lưu nhanh vào Sổ tay',
        detail: 'Lưu kết quả trả lời hoặc bản dịch hiện tại vào sổ tay cục bộ.',
      },
      {
        keys: ['⌘1–3', 'Ctrl+1–3'],
        label: 'Mở nhanh 3 kết quả đầu',
        detail: 'Mở trang tài liệu khớp 1, 2 hoặc 3 ngay khi đang xem tìm kiếm.',
      },
    ],
  },
  {
    title: 'Trợ giúp & Preview Lab',
    items: [
      {
        keys: ['?', '⌘/'],
        label: 'Bật / tắt Trợ giúp nhanh',
        detail: 'Hiển thị bảng phím tắt và cú pháp lệnh của Chuột.',
      },
      {
        keys: ['Alt+Shift+D'],
        label: 'Bật / tắt Chuột Lab',
        detail: 'Mở ngăn kiểm thử kịch bản, hiệu ứng và trạng thái nền preview.',
      },
    ],
  },
];

const QUICK_PREFIXES = [
  { cmd: 'agent: <yêu cầu>', desc: 'Chạy tác vụ qua rat_core với kiểm chứng' },
  { cmd: '/handoff · /vitals', desc: 'Xem sức khỏe phiên & nén bàn giao gọn' },
  { cmd: '/history · /evolve', desc: 'Mở lịch sử diff & đề xuất cải tiến' },
  { cmd: 'ghi chú: <ý chính>', desc: 'Lưu nhanh vào sổ tay Markdown' },
  { cmd: 'dịch: <đoạn văn>', desc: 'Dịch cục bộ Anh ↔ Việt' },
  { cmd: '/rat tools', desc: 'Xem lệnh hệ thống & CLI cầu nối' },
];

export function QuickHelpModal({ open, onClose }: QuickHelpModalProps) {
  useEffect(() => {
    if (!open) return;
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    }
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      data-testid="quick-help-backdrop"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-[color-mix(in_srgb,var(--ink)_26%,transparent)] p-4 backdrop-blur-[3px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="quick-help-title"
        data-testid="quick-help-modal"
        className="panel-reveal linen-notebook-panel relative w-full max-w-[540px] overflow-hidden p-5 text-[var(--ink)] sm:p-6"
      >
        <header className="flex items-start justify-between gap-3 border-b border-[var(--hairline)] pb-3">
          <div className="flex items-center gap-2.5">
            <span className="die-cut inline-flex h-9 w-9 items-center justify-center rounded-full text-[var(--accent)]">
              <Keyboard className="h-4.5 w-4.5" />
            </span>
            <div>
              <h2
                id="quick-help-title"
                className="font-hand text-[26px] leading-none text-[var(--ink)]"
              >
                phím tắt & mẹo nhanh
              </h2>
              <p className="mt-1 font-sans text-[12px] text-[var(--muted)]">
                Quick Help · Gọi bất cứ lúc nào với phím <kbd className="font-mono-tabular">?</kbd> hoặc{' '}
                <kbd className="font-mono-tabular">⌘/</kbd>
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="quick-help-close"
            onClick={onClose}
            aria-label="Đóng bảng phím tắt"
            className="rat-hand-btn h-8 w-8 shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="mt-3.5 max-h-[70vh] space-y-3 overflow-y-auto pr-1 font-sans">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title}>
              <h3 className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--muted)]">
                {group.title}
              </h3>
              <ul className="space-y-1">
                {group.items.map((item) => (
                  <li
                    key={item.label}
                    className="flex items-start justify-between gap-3 rounded-xl border border-[var(--hairline)] bg-[color-mix(in_srgb,var(--sticker)_78%,transparent)] px-3 py-1.5"
                  >
                    <div className="min-w-0">
                      <p className="text-[12.5px] font-medium text-[var(--ink)]">{item.label}</p>
                      <p className="mt-0.5 text-[11px] leading-snug text-[var(--muted)]">
                        {item.detail}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 pt-0.5">
                      {item.keys.map((keyLabel) => (
                        <kbd
                          key={keyLabel}
                          className="rounded-lg border border-[var(--line)] bg-[var(--paper)] px-2 py-0.5 font-mono-tabular text-[11px] font-medium text-[var(--ink)] shadow-[0_1.5px_0_var(--line)]"
                        >
                          {keyLabel}
                        </kbd>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ))}

          <div className="border-t border-[var(--hairline)] pt-3">
            <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--muted)]">
              <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>Cú pháp gọi nhanh trong ô Chuột</span>
            </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {QUICK_PREFIXES.map((p) => (
                <div
                  key={p.cmd}
                  className="rounded-xl border border-[var(--hairline)] bg-[color-mix(in_srgb,var(--paper)_72%,transparent)] px-2.5 py-1.5"
                >
                  <code className="font-mono-tabular text-[11.5px] font-semibold text-[var(--accent)]">
                    {p.cmd}
                  </code>
                  <p className="mt-0.5 text-[11px] text-[var(--muted)]">{p.desc}</p>
                </div>
              ))}
            </div>
          </div>
        </div>

        <footer className="mt-4 flex items-center justify-between border-t border-[var(--hairline)] pt-3 font-sans text-[11.5px] text-[var(--muted)]">
          <span>Nhấn Esc hoặc click ra ngoài để đóng</span>
          <button
            type="button"
            onClick={onClose}
            className="rat-hand-btn px-3 py-1 text-[12px] font-medium text-[var(--ink)]"
          >
            Đã hiểu
          </button>
        </footer>
      </section>
    </div>
  );
}
