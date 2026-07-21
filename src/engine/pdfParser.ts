import type { DocumentPage, SearchHit, WorkspaceDocument } from '../types';

export const MAX_PDF_PAGES = 60;

/** Cut text into pieces of at most `max` characters, at a line break or a space when there is one. */
function chunkText(text: string, max: number): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = window.lastIndexOf('\n');
    if (cut < max / 2) cut = window.lastIndexOf(' ');
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

export function splitTextIntoPages(text: string, charsPerPage = 1600): DocumentPage[] {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return [{ pageNumber: 1, heading: 'Page 1', text: '(Empty file)' }];
  }

  // Prefer splitting on Markdown H1/H2 headers if present
  // A "# comment" line inside a ``` fence is code, not a section heading.
  const mdSections: string[] = [];
  let current: string[] = [];
  let inFence = false;
  for (const line of normalized.split('\n')) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) inFence = !inFence;
    if (!inFence && /^#{1,2}\s+/.test(line) && current.length > 0) {
      mdSections.push(current.join('\n'));
      current = [];
    }
    current.push(line);
  }
  if (current.length > 0) mdSections.push(current.join('\n'));
  if (mdSections.length > 1) {
    // A long section is split so search and Q&A (which reads at most ~3000 characters of a page) see all of it.
    const pages: DocumentPage[] = [];
    mdSections.forEach((section, idx) => {
      const lines = section.trim().split('\n');
      const headingLine = lines[0]?.startsWith('#') ? lines[0].replace(/^#+\s*/, '').trim() : undefined;
      const body = headingLine ? lines.slice(1).join('\n').trim() : section.trim();
      const heading = headingLine ?? `Section ${idx + 1}`;
      const text = body || section.trim();
      if (!text) return;
      const parts = text.length > charsPerPage * 1.75 ? chunkText(text, charsPerPage) : [text];
      parts.forEach((part, k) => {
        pages.push({ pageNumber: pages.length + 1, heading: k === 0 ? heading : `${heading} (cont. ${k + 1})`, text: part });
      });
    });
    return pages;
  }

  // A paragraph longer than a page (a log or CSV with no blank lines) is cut into page-sized pieces.
  const paragraphs = normalized.split(/\n{2,}/).flatMap((para) => chunkText(para, charsPerPage));
  const pages: DocumentPage[] = [];
  let buffer = '';
  let pageNumber = 1;

  for (const para of paragraphs) {
    if (buffer.length + para.length > charsPerPage && buffer.length > 0) {
      pages.push({
        pageNumber,
        heading: `Page ${pageNumber}`,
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
      heading: `Page ${pageNumber}`,
      text: buffer.trim(),
    });
  }

  return pages;
}

/** Said when a PDF is longer than what gets indexed, so a search miss on page 100 is not a mystery. */
export function pdfIndexNotice(name: string, totalPages: number, indexedPages: number): string | null {
  if (totalPages <= indexedPages) return null;
  return `${name}: indexed the first ${indexedPages} of ${totalPages} pages; later pages are not searchable.`;
}

/** Q&A passages carry the page text (capped), not the short search snippet the hit list shows. */
export function buildQaPassages(
  hits: SearchHit[],
  documents: WorkspaceDocument[],
  maxChars = 3000
): Array<{ docId: string; docName: string; pageNumber: number; heading?: string; text: string }> {
  return hits.map((h) => {
    const page = documents.find((d) => d.id === h.docId)?.pages.find((p) => p.pageNumber === h.pageNumber);
    const full = page?.text ?? h.snippet;
    return {
      docId: h.docId,
      docName: h.docName,
      pageNumber: h.pageNumber,
      heading: h.heading,
      text: full.length > maxChars ? `${full.slice(0, maxChars)}…` : full,
    };
  });
}

/** Persist the library; false when the browser refuses (quota), so the UI can say it will not survive a reload. */
export function saveDocsToStorage(
  storage: { setItem: (key: string, value: string) => void },
  documents: WorkspaceDocument[],
  key = 'rat_desk_custom_docs_v1'
): boolean {
  try {
    storage.setItem(key, JSON.stringify(documents));
    return true;
  } catch {
    return false;
  }
}

async function parsePdfFile(file: File): Promise<{ pages: DocumentPage[]; totalPages: number }> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url
  ).toString();

  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjs.getDocument({ data: arrayBuffer });
  const pdf = await loadingTask.promise;

  const pages: DocumentPage[] = [];
  const maxPages = Math.min(pdf.numPages, MAX_PDF_PAGES);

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
      heading: firstLine ? `${firstLine}${firstLine.length >= 68 ? '…' : ''}` : `Page ${p}`,
      text: text || '(Image-only PDF page — no embedded text layer)',
    });
  }

  return {
    pages:
      pages.length > 0 ? pages : [{ pageNumber: 1, heading: 'Page 1', text: '(Unable to extract text from PDF)' }],
    totalPages: pdf.numPages,
  };
}

export async function parseUploadedFile(file: File): Promise<{ doc: WorkspaceDocument; notice: string | null }> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? 'txt';
  let kind: WorkspaceDocument['kind'] = 'txt';
  let pages: DocumentPage[];
  let notice: string | null = null;

  if (ext === 'pdf' || file.type === 'application/pdf') {
    kind = 'pdf';
    const parsed = await parsePdfFile(file);
    pages = parsed.pages;
    notice = pdfIndexNotice(file.name, parsed.totalPages, parsed.pages.length);
  } else {
    if (ext === 'md' || ext === 'markdown') kind = 'md';
    else if (ext === 'json') kind = 'json';
    else kind = 'txt';

    const text = await file.text();
    pages = splitTextIntoPages(text);
  }

  const today = new Date().toISOString().slice(0, 10);
  const doc: WorkspaceDocument = {
    id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: file.name,
    kind,
    sizeBytes: file.size,
    addedAt: today,
    category: kind === 'pdf' ? 'PDF Document' : kind === 'md' ? 'Markdown' : 'Text File',
    pages,
  };
  return { doc, notice };
}

function sameDocument(a: WorkspaceDocument, b: WorkspaceDocument): boolean {
  return (
    a.name === b.name &&
    a.pages.length === b.pages.length &&
    a.pages.every((p, i) => p.text === b.pages[i]?.text)
  );
}

/**
 * New uploads go first; a file already in the library with the same name and text is skipped, since a second
 * copy doubled every search hit and Q&A passage it has.
 */
export function addUploadedDocs(
  existing: WorkspaceDocument[],
  added: WorkspaceDocument[]
): { documents: WorkspaceDocument[]; skipped: string[] } {
  const skipped: string[] = [];
  const fresh: WorkspaceDocument[] = [];
  for (const doc of added) {
    if ([...existing, ...fresh].some((d) => sameDocument(d, doc))) skipped.push(doc.name);
    else fresh.push(doc);
  }
  return { documents: [...fresh, ...existing], skipped };
}
