import type { Express, Request, Response } from 'express';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  computeDocxIntegrity,
  extractMarkdownOutline,
  parseCsvPreview,
  type ArtifactPreviewPayload,
  type DocxOutlineItem,
  type DocxParagraph,
  type DocxTableData,
} from '../src/engine/docxIntegrity.ts';
import { ROOT_DIR } from './env.ts';

const execFileAsync = promisify(execFile);

const MAX_PREVIEW_BYTES = 25 * 1024 * 1024;
const MAX_TEXT_BYTES = 512 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const BLOCKED_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.npmrc']);
const BLOCKED_BASENAMES = new Set(['.env', '.env.local', '.env.production', 'id_rsa', 'id_ed25519']);

export interface PathGuardResult {
  ok: true;
  resolvedPath: string;
}

export interface PathGuardError {
  ok: false;
  status: number;
  error: string;
}

/**
 * Default set of confined base roots allowed for preview, download, and reveal operations.
 */
export function defaultAllowedArtifactRoots(): string[] {
  const roots = new Set<string>();
  const add = (p: string | undefined) => {
    if (!p || !p.trim()) return;
    try {
      const resolved = path.resolve(p.trim());
      roots.add(resolved);
      if (fs.existsSync(resolved)) {
        roots.add(fs.realpathSync(resolved));
      }
    } catch {
      // Ignore unreachable optional root
    }
  };
  add(ROOT_DIR);
  add(path.join(os.homedir(), '.rat'));
  add(path.join(os.tmpdir(), 'rat-uploads'));
  if (process.env.RAT_PROJECTS_ROOT) add(process.env.RAT_PROJECTS_ROOT);
  return [...roots];
}

/**
 * Strictly validates and confines a requested artifact path inside `allowedRoots`.
 * Blocks null bytes, `..` traversal, symlink escapes, and sensitive secret files (`.env`, `.ssh`, etc.).
 */
export function resolveAllowedArtifactPath(
  rawPath: string,
  allowedRoots: readonly string[] = defaultAllowedArtifactRoots()
): PathGuardResult | PathGuardError {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    return { ok: false, status: 400, error: 'Missing file path.' };
  }
  if (rawPath.includes('\0')) {
    return { ok: false, status: 400, error: 'Invalid path.' };
  }

  const trimmed = rawPath.trim();
  const normalizedRoots = [
    ...new Set(
      allowedRoots.filter(Boolean).flatMap((r) => {
        const res = path.resolve(r);
        try {
          return fs.existsSync(res) ? [res, fs.realpathSync(res)] : [res];
        } catch {
          return [res];
        }
      })
    ),
  ];
  if (normalizedRoots.length === 0) {
    return { ok: false, status: 403, error: 'No allowed workspace roots configured.' };
  }

  // Relative paths resolve strictly inside ROOT_DIR (first allowed root)
  const candidate = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(normalizedRoots[0], trimmed);

  const isInsideRoots = (target: string): boolean =>
    normalizedRoots.some((root) => target === root || target.startsWith(root + path.sep));

  if (!isInsideRoots(candidate)) {
    return { ok: false, status: 403, error: 'Path is outside the allowed workspace directories.' };
  }

  // Reject sensitive filenames & secret directories even inside workspace
  const segments = candidate.split(path.sep);
  const baseName = path.basename(candidate).toLowerCase();
  if (
    BLOCKED_BASENAMES.has(baseName) ||
    baseName.startsWith('.env.') ||
    segments.some((seg) => BLOCKED_SEGMENTS.has(seg.toLowerCase()))
  ) {
    return { ok: false, status: 403, error: 'Access to sensitive credential files is blocked.' };
  }

  // If the file exists on disk, also verify its realpath does not escape via symlink
  if (fs.existsSync(candidate)) {
    let real: string;
    try {
      real = fs.realpathSync(candidate);
    } catch {
      return { ok: false, status: 403, error: 'Could not verify file path.' };
    }
    if (!isInsideRoots(real)) {
      return { ok: false, status: 403, error: 'Symlink target escapes allowed workspace directories.' };
    }
    return { ok: true, resolvedPath: real };
  }

  return { ok: true, resolvedPath: candidate };
}

const DOCX_EXTRACT_PY = `
import json, re, sys, zipfile
import xml.etree.ElementTree as ET

path = sys.argv[1]
paragraphs = []
tables = []
has_auto_toc = False

try:
    import docx  # type: ignore
    doc = docx.Document(path)
    for idx, p in enumerate(doc.paragraphs):
        txt = (p.text or "").strip()
        if not txt:
            continue
        style = (p.style.name if p.style else "") or ""
        hl = None
        m = re.match(r"Heading\\s+([123])", style, re.I)
        if m:
            hl = int(m.group(1))
        entry = {"index": idx, "text": txt, "style": style}
        if hl:
            entry["headingLevel"] = hl
        paragraphs.append(entry)
    for tbl in doc.tables[:12]:
        rows = [[(c.text or "").strip() for c in r.cells] for r in tbl.rows[:60]]
        if rows:
            tables.append({"headers": rows[0], "rows": rows[1:]})
except Exception:
    pass

# Inspect raw OOXML for TOC fields and stdlib fallback if python-docx wasn't installed
try:
    with zipfile.ZipFile(path, "r") as zf:
        xml_bytes = zf.read("word/document.xml")
        xml_str = xml_bytes.decode("utf-8", errors="ignore")
        if re.search(r"\\bTOC\\b", xml_str) and ("instrText" in xml_str or "fldSimple" in xml_str):
            has_auto_toc = True
        if not paragraphs:
            root = ET.fromstring(xml_bytes)
            ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
            for idx, p in enumerate(root.findall(".//w:body/w:p", ns)):
                txt = "".join(t.text or "" for t in p.findall(".//w:t", ns)).strip()
                if not txt:
                    continue
                pstyle = p.find("./w:pPr/w:pStyle", ns)
                sname = pstyle.attrib.get("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}val", "") if pstyle is not None else ""
                hl = None
                m = re.match(r"Heading\\s*([123])", sname, re.I)
                if m:
                    hl = int(m.group(1))
                entry = {"index": idx, "text": txt, "style": sname}
                if hl:
                    entry["headingLevel"] = hl
                paragraphs.append(entry)
except Exception as exc:
    if not paragraphs:
        print(json.dumps({"ok": False, "error": str(exc)}))
        sys.exit(0)

abbrevs = []
seen_ab = set()
for tbl in tables:
    hdr = " ".join(tbl.get("headers", [])).lower()
    if "abbrev" in hdr or "acronym" in hdr or "term" in hdr:
        for r in tbl.get("rows", [])[:40]:
            if len(r) >= 2 and r[0] and r[0] not in seen_ab:
                seen_ab.add(r[0])
                abbrevs.append({"term": r[0], "expansion": r[1]})

full_text = " ".join(p["text"] for p in paragraphs)
citations = len(re.findall(r"\\[[0-9,\\s-]+\\]|\\([A-Z][a-z]+\\s+et\\s+al\\.,?\\s+\\d{4}\\)", full_text))
has_abbrev_table = len(abbrevs) > 0 or any("abbreviation" in p["text"].lower() for p in paragraphs if p.get("headingLevel"))

print(json.dumps({
    "ok": True,
    "paragraphs": paragraphs[:400],
    "tables": tables,
    "hasAutoToc": has_auto_toc,
    "hasAbbreviationsTable": has_abbrev_table,
    "abbreviations": abbrevs,
    "citationsCount": citations,
}))
`;

const PDF_PREVIEW_PY = `
import base64, json, sys
path = sys.argv[1]
page_num = max(1, int(sys.argv[2]))
try:
    import fitz  # type: ignore
    doc = fitz.open(path)
    total = len(doc)
    idx = min(max(0, page_num - 1), max(0, total - 1))
    pages = []
    # Return text for up to 20 pages and crisp PNG for requested page
    for i in range(min(total, 20)):
        p = doc[i]
        item = {"page": i + 1, "text": (p.get_text("text") or "").strip()[:4000]}
        if i == idx:
            pix = p.get_pixmap(matrix=fitz.Matrix(1.5, 1.5), alpha=False)
            item["imageDataUrl"] = "data:image/png;base64," + base64.b64encode(pix.tobytes("png")).decode("ascii")
        pages.append(item)
    print(json.dumps({"ok": True, "pageCount": total, "currentPage": idx + 1, "pages": pages}))
except Exception as exc:
    print(json.dumps({"ok": False, "error": str(exc)}))
`;

async function extractDocxFromDisk(resolvedPath: string): Promise<{
  paragraphs: DocxParagraph[];
  tables: DocxTableData[];
  hasAutoToc: boolean;
  hasAbbreviationsTable: boolean;
  abbreviations: Array<{ term: string; expansion: string }>;
  citationsCount: number;
}> {
  const { stdout } = await execFileAsync('python3', ['-c', DOCX_EXTRACT_PY, resolvedPath], {
    timeout: 12_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const parsed = JSON.parse(stdout || '{}') as {
    ok?: boolean;
    error?: string;
    paragraphs?: DocxParagraph[];
    tables?: DocxTableData[];
    hasAutoToc?: boolean;
    hasAbbreviationsTable?: boolean;
    abbreviations?: Array<{ term: string; expansion: string }>;
    citationsCount?: number;
  };
  if (!parsed.ok) {
    throw new Error(parsed.error || 'Could not parse document.');
  }
  return {
    paragraphs: parsed.paragraphs ?? [],
    tables: parsed.tables ?? [],
    hasAutoToc: Boolean(parsed.hasAutoToc),
    hasAbbreviationsTable: Boolean(parsed.hasAbbreviationsTable),
    abbreviations: parsed.abbreviations ?? [],
    citationsCount: parsed.citationsCount ?? 0,
  };
}

function sanitizeDownloadFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 140) || 'artifact';
}

export function registerArtifactRoutes(
  app: Express,
  allowedRootsOverride?: readonly string[]
): void {
  const getRoots = () => allowedRootsOverride ?? defaultAllowedArtifactRoots();

  app.get('/api/rat/preview', async (req: Request, res: Response) => {
    const rawPath = String(req.query.path ?? '');
    const pageNum = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
    const guard = resolveAllowedArtifactPath(rawPath, getRoots());
    if (!guard.ok) {
      res.status(guard.status).json({ ok: false, error: guard.error });
      return;
    }

    const { resolvedPath } = guard;
    if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) {
      res.status(404).json({ ok: false, error: 'File not found on disk.' });
      return;
    }

    const stat = fs.statSync(resolvedPath);
    if (stat.size > MAX_PREVIEW_BYTES) {
      res.status(413).json({ ok: false, error: 'File exceeds the 25 MB preview limit.' });
      return;
    }

    const name = path.basename(resolvedPath);
    const ext = path.extname(name).slice(1).toLowerCase();

    try {
      if (ext === 'docx' || ext === 'doc') {
        const extracted = await extractDocxFromDisk(resolvedPath);
        const outline: DocxOutlineItem[] = extracted.paragraphs
          .filter((p) => p.headingLevel)
          .map((p) => ({
            id: `docx-h-${p.index}`,
            level: p.headingLevel!,
            text: p.text,
            paragraphIndex: p.index,
          }));
        const wordCount = extracted.paragraphs.reduce(
          (sum, p) => sum + (p.text ? p.text.split(/\s+/).filter(Boolean).length : 0),
          0
        );
        const payload: ArtifactPreviewPayload = {
          ok: true,
          kind: 'docx',
          path: resolvedPath,
          name,
          ext: ext.toUpperCase(),
          sizeBytes: stat.size,
          outline,
          docx: {
            wordCount,
            estimatedPages: Math.max(1, Math.ceil(wordCount / 360)),
            hasAutoToc: extracted.hasAutoToc,
            hasAbbreviationsTable: extracted.hasAbbreviationsTable,
            abbreviations: extracted.abbreviations,
            citationsCount: extracted.citationsCount,
            paragraphs: extracted.paragraphs,
            tables: extracted.tables,
          },
        };
        res.json(payload);
        return;
      }

      if (ext === 'pdf') {
        const { stdout } = await execFileAsync('python3', ['-c', PDF_PREVIEW_PY, resolvedPath, String(pageNum)], {
          timeout: 12_000,
          maxBuffer: 12 * 1024 * 1024,
        });
        const parsed = JSON.parse(stdout || '{}') as {
          ok?: boolean;
          pageCount?: number;
          currentPage?: number;
          pages?: Array<{ page: number; imageDataUrl?: string; text: string }>;
          error?: string;
        };
        if (!parsed.ok) {
          res.json({
            ok: true,
            kind: 'pdf',
            path: resolvedPath,
            name,
            ext: 'PDF',
            sizeBytes: stat.size,
            pdf: {
              pageCount: 1,
              currentPage: 1,
              pages: [{ page: 1, text: `PDF preview requires PyMuPDF (fitz): ${parsed.error || 'unavailable'}` }],
            },
          } satisfies ArtifactPreviewPayload);
          return;
        }
        res.json({
          ok: true,
          kind: 'pdf',
          path: resolvedPath,
          name,
          ext: 'PDF',
          sizeBytes: stat.size,
          pdf: {
            pageCount: parsed.pageCount ?? 1,
            currentPage: parsed.currentPage ?? 1,
            pages: parsed.pages ?? [],
          },
        } satisfies ArtifactPreviewPayload);
        return;
      }

      if (['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)) {
        if (stat.size > MAX_IMAGE_BYTES) {
          res.status(413).json({ ok: false, error: 'Image exceeds 10 MB preview limit.' });
          return;
        }
        const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
        const buf = fs.readFileSync(resolvedPath);
        res.json({
          ok: true,
          kind: 'image',
          path: resolvedPath,
          name,
          ext: ext.toUpperCase(),
          sizeBytes: stat.size,
          imageDataUrl: `data:${mime};base64,${buf.toString('base64')}`,
        } satisfies ArtifactPreviewPayload);
        return;
      }

      const buf = fs.readFileSync(resolvedPath);
      const text = buf.subarray(0, MAX_TEXT_BYTES).toString('utf8');

      if (ext === 'csv' || ext === 'tsv') {
        res.json({
          ok: true,
          kind: 'csv',
          path: resolvedPath,
          name,
          ext: ext.toUpperCase(),
          sizeBytes: stat.size,
          text,
          table: parseCsvPreview(text, { delimiter: ext === 'tsv' ? '\t' : ',' }),
        } satisfies ArtifactPreviewPayload);
        return;
      }

      if (ext === 'md' || ext === 'markdown') {
        res.json({
          ok: true,
          kind: 'markdown',
          path: resolvedPath,
          name,
          ext: 'MD',
          sizeBytes: stat.size,
          text,
          outline: extractMarkdownOutline(text),
          lineCount: text.split('\n').length,
        } satisfies ArtifactPreviewPayload);
        return;
      }

      res.json({
        ok: true,
        kind: 'code',
        path: resolvedPath,
        name,
        ext: (ext || 'TXT').toUpperCase(),
        sizeBytes: stat.size,
        text,
        language: ext || 'text',
        lineCount: text.split('\n').length,
      } satisfies ArtifactPreviewPayload);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Preview failed.',
      });
    }
  });

  app.get('/api/rat/docx-integrity', async (req: Request, res: Response) => {
    const inGuard = resolveAllowedArtifactPath(String(req.query.inputPath ?? ''), getRoots());
    const outGuard = resolveAllowedArtifactPath(String(req.query.outputPath ?? ''), getRoots());
    if (!inGuard.ok) {
      res.status(inGuard.status).json({ ok: false, error: inGuard.error });
      return;
    }
    if (!outGuard.ok) {
      res.status(outGuard.status).json({ ok: false, error: outGuard.error });
      return;
    }
    if (!fs.existsSync(inGuard.resolvedPath) || !fs.existsSync(outGuard.resolvedPath)) {
      res.status(404).json({ ok: false, error: 'One or both document paths do not exist on disk.' });
      return;
    }
    try {
      const [inDoc, outDoc] = await Promise.all([
        extractDocxFromDisk(inGuard.resolvedPath),
        extractDocxFromDisk(outGuard.resolvedPath),
      ]);
      const report = computeDocxIntegrity({
        inputName: path.basename(inGuard.resolvedPath),
        outputName: path.basename(outGuard.resolvedPath),
        inputBodyParagraphs: inDoc.paragraphs.filter((p) => !p.headingLevel).map((p) => p.text),
        outputBodyParagraphs: outDoc.paragraphs.filter((p) => !p.headingLevel).map((p) => p.text),
        inputHeadingsCount: inDoc.paragraphs.filter((p) => p.headingLevel).length,
        outputHeadingsCount: outDoc.paragraphs.filter((p) => p.headingLevel).length,
        hasAutoToc: outDoc.hasAutoToc,
        hasAbbreviationsTable: outDoc.hasAbbreviationsTable,
        citationsCount: outDoc.citationsCount,
      });
      res.json({ ok: true, report });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Integrity diff failed.' });
    }
  });

  app.get('/api/rat/download', (req: Request, res: Response) => {
    const guard = resolveAllowedArtifactPath(String(req.query.path ?? ''), getRoots());
    if (!guard.ok) {
      res.status(guard.status).json({ ok: false, error: guard.error });
      return;
    }
    if (!fs.existsSync(guard.resolvedPath) || !fs.statSync(guard.resolvedPath).isFile()) {
      res.status(404).json({ ok: false, error: 'File not found.' });
      return;
    }
    const stat = fs.statSync(guard.resolvedPath);
    if (stat.size > MAX_PREVIEW_BYTES) {
      res.status(413).json({ ok: false, error: 'File exceeds download limit.' });
      return;
    }
    const safeName = sanitizeDownloadFilename(path.basename(guard.resolvedPath));
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(guard.resolvedPath);
  });

  app.post('/api/rat/reveal', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { path?: unknown };
    const guard = resolveAllowedArtifactPath(typeof body.path === 'string' ? body.path : '', getRoots());
    if (!guard.ok) {
      res.status(guard.status).json({ ok: false, error: guard.error });
      return;
    }
    if (!fs.existsSync(guard.resolvedPath)) {
      res.status(404).json({ ok: false, error: 'File not found on disk.' });
      return;
    }
    if (process.platform === 'darwin') {
      try {
        await execFileAsync('open', ['-R', guard.resolvedPath], { timeout: 5_000 });
        res.json({ ok: true, supported: true, resolvedPath: guard.resolvedPath });
      } catch (err) {
        res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Could not reveal file.' });
      }
      return;
    }
    res.json({ ok: true, supported: false, resolvedPath: guard.resolvedPath });
  });
}
