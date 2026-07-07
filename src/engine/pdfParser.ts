import type { DocumentPage, WorkspaceDocument } from '../types';

function splitTextIntoPages(text: string, charsPerPage = 1600): DocumentPage[] {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return [{ pageNumber: 1, heading: 'Trang 1', text: '(Tệp trống)' }];
  }

  // Prefer splitting on Markdown H1/H2 headers if present
  const mdSections = normalized.split(/\n(?=#{1,2}\s+)/);
  if (mdSections.length > 1) {
    return mdSections
      .map((section, idx) => {
        const lines = section.trim().split('\n');
        const headingLine = lines[0]?.startsWith('#') ? lines[0].replace(/^#+\s*/, '').trim() : undefined;
        const body = headingLine ? lines.slice(1).join('\n').trim() : section.trim();
        return {
          pageNumber: idx + 1,
          heading: headingLine ?? `Phần ${idx + 1}`,
          text: body || section.trim(),
        };
      })
      .filter((p) => p.text.length > 0);
  }

  const paragraphs = normalized.split(/\n{2,}/);
  const pages: DocumentPage[] = [];
  let buffer = '';
  let pageNumber = 1;

  for (const para of paragraphs) {
    if (buffer.length + para.length > charsPerPage && buffer.length > 0) {
      pages.push({
        pageNumber,
        heading: `Trang ${pageNumber}`,
        text: buffer.trim(),
      });
      pageNumber += 1;
      buffer = para;
    } else {
      buffer = buffer ? `${buffer}\n\n${para}` : para;
    }
  }

  if (buffer.trim()) {
    pages.push({
      pageNumber,
      heading: `Trang ${pageNumber}`,
      text: buffer.trim(),
    });
  }

  return pages;
}

async function parsePdfFile(file: File): Promise<DocumentPage[]> {
  const pdfjs = await import('pdfjs-dist');
  // Use bundled ESM worker via Vite asset URL resolution
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url
  ).toString();

  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjs.getDocument({ data: arrayBuffer });
  const pdf = await loadingTask.promise;

  const pages: DocumentPage[] = [];
  const maxPages = Math.min(pdf.numPages, 60);

  for (let p = 1; p <= maxPages; p += 1) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const strings = content.items
      .map((item) => ('str' in item ? item.str : ''))
      .filter(Boolean);
    const text = strings.join(' ').replace(/\s+/g, ' ').trim();
    const firstLine = text.split(/[.!?]/)[0]?.slice(0, 68).trim();
    pages.push({
      pageNumber: p,
      heading: firstLine ? `${firstLine}${firstLine.length >= 68 ? '…' : ''}` : `Trang ${p}`,
      text: text || '(Trang PDF dạng ảnh — chưa có lớp chữ)',
    });
  }

  return pages.length > 0 ? pages : [{ pageNumber: 1, heading: 'Trang 1', text: '(Không đọc được nội dung PDF)' }];
}

export async function parseUploadedFile(file: File): Promise<WorkspaceDocument> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? 'txt';
  let kind: WorkspaceDocument['kind'] = 'txt';
  let pages: DocumentPage[];

  if (ext === 'pdf' || file.type === 'application/pdf') {
    kind = 'pdf';
    pages = await parsePdfFile(file);
  } else {
    if (ext === 'md' || ext === 'markdown') kind = 'md';
    else if (ext === 'json') kind = 'json';
    else kind = 'txt';

    const text = await file.text();
    pages = splitTextIntoPages(text);
  }

  const today = new Date().toISOString().slice(0, 10);
  return {
    id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: file.name,
    kind,
    sizeBytes: file.size,
    addedAt: today,
    category: kind === 'pdf' ? 'Tài liệu PDF' : kind === 'md' ? 'Ghi chú MD' : 'Tệp văn bản',
    pages,
  };
}
