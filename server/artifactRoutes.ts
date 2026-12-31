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
import { attachmentDisplayName } from '../src/engine/attachmentName.ts';
import { extractCodeOutlineAndDocstring, type FieldNoteCommit, type FieldNoteKind, type FieldNoteOutlineItem } from '../src/engine/fieldNotes.ts';
import { ROOT_DIR, ratStateDir } from './env.ts';
import { venvPython } from './ratCoreExecutors.ts';

const execFileAsync = promisify(execFile);

/** The Python the rat bridge runs (RAT_PYTHON_BIN, else the checkout's .venv), so a renderer installed with rat is found. */
export function previewPython(env: NodeJS.ProcessEnv = process.env, root: string = ROOT_DIR): string {
  return env.RAT_PYTHON_BIN?.trim() || venvPython(root) || 'python3';
}

/** Run a preview script with `previewPython()`, and with python3 when that one cannot be started. */
async function runPreviewPython(args: string[], opts: { timeout: number; maxBuffer: number }) {
  const bin = previewPython();
  try {
    return await execFileAsync(bin, args, opts);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (bin === 'python3' || (code !== 'ENOENT' && code !== 'EACCES')) throw err;
    return await execFileAsync('python3', args, opts);
  }
}

const MAX_PREVIEW_BYTES = 25 * 1024 * 1024;
const MAX_TEXT_BYTES = 512 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

// .git holds remote URLs with tokens in its config; .docker/config.json holds registry logins.
const BLOCKED_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.npmrc', '.git', '.docker', '.kube']);
const BLOCKED_BASENAMES = new Set([
  '.env', '.env.local', '.env.production', 'id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa', '.netrc', '.pypirc',
  '.git-credentials', 'credentials.json',
]);
const BLOCKED_EXTENSIONS = new Set(['.pem', '.p12', '.pfx']); // not .key: that is a Keynote deck too

/** Keys and passwords are not shown, not even from a folder that may be read. */
function isSecretPath(file: string): boolean {
  const name = path.basename(file).toLowerCase();
  return (
    BLOCKED_BASENAMES.has(name) ||
    name.startsWith('.env.') ||
    name.startsWith('service-account') ||
    BLOCKED_EXTENSIONS.has(path.extname(name)) ||
    file.split(path.sep).some((part) => BLOCKED_SEGMENTS.has(part.toLowerCase()))
  );
}

/** What a failed step says to the page: never the command line of a helper program (it holds the whole script). */
function shortError(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  const { cmd, code } = err as Error & { cmd?: unknown; code?: unknown };
  if (cmd !== undefined) return code !== undefined ? `${fallback} (exit ${String(code)})` : fallback;
  return err.message.split('\n')[0].slice(0, 300) || fallback;
}

/** The names RAT knows a project by that are not under a projects folder: the ones added by path (state.recent_projects). */
function knownProjectPaths(env: NodeJS.ProcessEnv): string[] {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(ratStateDir(env), 'wakeup_state.json'), 'utf8')) as {
      last_project?: unknown;
      recent_projects?: unknown;
    };
    const listed = [raw.last_project, ...(Array.isArray(raw.recent_projects) ? raw.recent_projects : [])];
    return listed.filter((p): p is string => typeof p === 'string' && path.isAbsolute(p));
  } catch {
    return [];
  }
}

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
 * The folder of a project by its name, where RAT looks for projects (rat.board.find_project): the projects folders, then
 * the folders added by path. `_inbox` is the one of chats without a project.
 */
export function projectFolder(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!/^[\p{L}\p{N}_][\p{L}\p{N}_. +-]*$/u.test(name) || name.includes('..')) return undefined;
  if (name === '_inbox') return path.join(os.homedir(), 'github', '_inbox'); // rat.board.INBOX_DIR
  const dirs = env.RAT_PROJECTS_DIR || env.WAKEUP_PROJECTS_DIR;
  const bases = dirs
    ? dirs.split(path.delimiter).filter((b) => b.trim())
    : [path.join(os.homedir(), 'Documents', 'Github'), path.join(os.homedir(), 'Projects')];
  const inBase = bases.map((b) => path.join(b, name)).find((p) => fs.existsSync(p));
  if (inBase) return inBase;
  const wanted = name.toLowerCase();
  return knownProjectPaths(env).find((p) => path.basename(p).toLowerCase() === wanted && fs.existsSync(p));
}

/**
 * The folder a Desk command runs in for the project the page names: by folder name (projectFolder), or by the path
 * RAT knows it by (state.last_project, state.recent_projects). undefined when there is no such folder on disk.
 */
export function projectDir(project: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const wanted = project.trim();
  if (!wanted) return undefined;
  const isDir = (p: string | undefined) => {
    try {
      return !!p && fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  if (path.isAbsolute(wanted)) {
    const target = path.resolve(wanted);
    return knownProjectPaths(env).some((p) => path.resolve(p) === target) && isDir(target) ? target : undefined;
  }
  const byName = projectFolder(wanted, env);
  return isDir(byName) ? byName : undefined;
}

/**
 * The folders preview, download and reveal may read: the project of the chat first (relative paths belong to it), then
 * the files and images the user attached, the Inbox and this app's own folder.
 */
export function defaultAllowedArtifactRoots(project = ''): string[] {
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
  add(projectFolder(project));
  add(ROOT_DIR);
  // Attached files and images (rat.images.keep stores to state/images): these routes only read, show and download.
  add(path.join(ratStateDir(), 'attachments'));
  add(path.join(ratStateDir(), 'images'));
  add(projectFolder('_inbox'));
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
  allowedRoots: readonly string[] = defaultAllowedArtifactRoots(),
  relativeOk = true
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

  if (!relativeOk && !path.isAbsolute(trimmed)) {
    return { ok: false, status: 404, error: 'RAT does not know the folder of this project, so a relative path has no start.' };
  }

  // Relative paths resolve strictly inside the first allowed root (the project's folder, else this app's)
  const candidate = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(normalizedRoots[0], trimmed);

  const isInsideRoots = (target: string): boolean =>
    normalizedRoots.some((root) => target === root || target.startsWith(root + path.sep));

  if (!isInsideRoots(candidate)) {
    return { ok: false, status: 403, error: 'Path is outside the allowed workspace directories.' };
  }

  const secret = { ok: false, status: 403, error: 'Access to sensitive credential files is blocked.' } as const;
  if (isSecretPath(candidate)) return secret;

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
    if (isSecretPath(real)) return secret; // a link can have any name: what counts is the file behind it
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
texts = []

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
        root = ET.fromstring(xml_bytes)
        ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
        # Every paragraph with text, in tables too: what the comparison needs
        texts = [t for t in ("".join(x.text or "" for x in p.findall(".//w:t", ns)).strip() for p in root.iter("{%s}p" % ns["w"])) if t]
        if not paragraphs:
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
    if "abbrev" in hdr or "acronym" in hdr or "term" in hdr or "viết tắt" in hdr:
        for r in tbl.get("rows", [])[:40]:
            if len(r) >= 2 and r[0] and r[0] not in seen_ab:
                seen_ab.add(r[0])
                abbrevs.append({"term": r[0], "expansion": r[1]})

full_text = " ".join(p["text"] for p in paragraphs)
citations = len(re.findall(r"\\[[0-9,\\s-]+\\]|\\([A-Z][a-z]+\\s+et\\s+al\\.,?\\s+\\d{4}\\)", full_text))
has_abbrev_table = len(abbrevs) > 0 or any(w in p["text"].lower() for p in paragraphs if p.get("headingLevel") for w in ("abbreviation", "viết tắt"))

print(json.dumps({
    "ok": True,
    "paragraphs": paragraphs[:400],
    "headings": sum(1 for p in paragraphs if p.get("headingLevel")),
    "texts": texts,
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

/** An old .doc is no zip archive; macOS reads its text. */
async function textOfOldDoc(resolvedPath: string): Promise<string[]> {
  if (process.platform !== 'darwin') throw new Error('An old .doc file can only be read on a Mac. Save it as .docx first.');
  const { stdout } = await execFileAsync('textutil', ['-convert', 'txt', '-stdout', resolvedPath], {
    timeout: 12_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout.split(/[\r\n\f\v\u2028\u2029]+/).map((line) => line.trim()).filter(Boolean);
}

async function extractDocxFromDisk(resolvedPath: string): Promise<{
  paragraphs: DocxParagraph[];
  tables: DocxTableData[];
  hasAutoToc: boolean;
  hasAbbreviationsTable: boolean;
  abbreviations: Array<{ term: string; expansion: string }>;
  citationsCount: number;
  headings: number;
  texts: string[];
}> {
  if (/\.doc$/i.test(resolvedPath)) {
    const texts = await textOfOldDoc(resolvedPath);
    return {
      paragraphs: texts.slice(0, 400).map((text, index) => ({ index, text })),
      tables: [],
      hasAutoToc: false,
      hasAbbreviationsTable: false,
      abbreviations: [],
      citationsCount: 0,
      headings: 0,
      texts,
    };
  }
  const { stdout } = await runPreviewPython(['-I', '-c', DOCX_EXTRACT_PY, resolvedPath], {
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
    headings?: number;
    texts?: string[];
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
    headings: parsed.headings ?? 0,
    texts: parsed.texts ?? [],
  };
}

/** The name twice: plain letters for old programs, and the real one, with its accents, for every browser of today. */
export function attachmentHeader(name: string): string {
  const plain = name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 140) || 'artifact';
  const real = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${plain}"; filename*=UTF-8''${real}`;
}

export function registerArtifactRoutes(
  app: Express,
  allowedRootsOverride?: readonly string[]
): void {
  const getRoots = (project: unknown) =>
    allowedRootsOverride ?? defaultAllowedArtifactRoots(typeof project === 'string' ? project : '');
  // A path relative to a project RAT cannot find must not open the file of that name in this app's own folder.
  const relativeOk = (project: unknown) =>
    allowedRootsOverride !== undefined || typeof project !== 'string' || !project.trim() || projectFolder(project.trim()) !== undefined;

  app.get('/api/rat/preview', async (req: Request, res: Response) => {
    const rawPath = String(req.query.path ?? '');
    const pageNum = Math.min(100_000, Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1));
    const guard = resolveAllowedArtifactPath(rawPath, getRoots(req.query.project), relativeOk(req.query.project));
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
        const { stdout } = await runPreviewPython(['-I', '-c', PDF_PREVIEW_PY, resolvedPath, String(pageNum)], {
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
        error: shortError(err, 'Preview failed.'),
      });
    }
  });

  // Compares a document with the one it was made from: of the given inputs, the one that is kept best. `report` is null
  // when none of them is its source.
  app.get('/api/rat/docx-integrity', async (req: Request, res: Response) => {
    const roots = getRoots(req.query.project);
    const rel = relativeOk(req.query.project);
    const output = resolveAllowedArtifactPath(String(req.query.output ?? ''), roots, rel);
    const asked = ([] as unknown[]).concat(req.query.input ?? []).slice(0, 6);
    const inputs = asked.map((p) => resolveAllowedArtifactPath(String(p), roots, rel));
    const refused = [output, ...inputs].find((g) => !g.ok);
    if (inputs.length === 0 || (refused && !refused.ok)) {
      res
        .status(refused && !refused.ok ? refused.status : 400)
        .json({ ok: false, error: refused && !refused.ok ? refused.error : 'Name at least one input document.' });
      return;
    }
    const paths = [output, ...inputs].flatMap((g) => (g.ok ? [g.resolvedPath] : []));
    if (paths.some((p) => !fs.existsSync(p))) {
      res.status(404).json({ ok: false, error: 'One of the documents is no longer on disk.' });
      return;
    }
    try {
      const [made, ...sources] = await Promise.all(paths.map(extractDocxFromDisk));
      const reports = sources.map((source, i) =>
        computeDocxIntegrity({
          inputName: attachmentDisplayName(path.basename(paths[i + 1])),
          outputName: path.basename(paths[0]),
          inputBodyParagraphs: source.texts,
          outputBodyParagraphs: made.texts,
          inputHeadingsCount: source.headings,
          outputHeadingsCount: made.headings,
          hasAutoToc: made.hasAutoToc,
          hasAbbreviationsTable: made.hasAbbreviationsTable,
          citationsCount: made.citationsCount,
        })
      );
      const best = reports.sort((a, b) => b.unchangedParagraphPct - a.unchangedParagraphPct || b.totalBodyParagraphs - a.totalBodyParagraphs)[0];
      const isSource = best.totalBodyParagraphs > 0 && best.unchangedParagraphPct >= 40;
      res.json({ ok: true, report: isSource ? best : null });
    } catch (err) {
      res.status(500).json({ ok: false, error: shortError(err, 'The documents could not be compared.') });
    }
  });

  app.get('/api/rat/download', (req: Request, res: Response) => {
    const guard = resolveAllowedArtifactPath(String(req.query.path ?? ''), getRoots(req.query.project), relativeOk(req.query.project));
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
    res.setHeader('Content-Disposition', attachmentHeader(path.basename(guard.resolvedPath)));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(guard.resolvedPath, { dotfiles: 'allow' }); // the state folder is ~/.local/state: the guard decides, not send
  });

  app.post('/api/rat/reveal', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { path?: unknown; project?: unknown };
    const guard = resolveAllowedArtifactPath(typeof body.path === 'string' ? body.path : '', getRoots(body.project), relativeOk(body.project));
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
        res.status(500).json({ ok: false, error: shortError(err, 'Could not reveal file.') });
      }
      return;
    }
    res.json({ ok: true, supported: false, resolvedPath: guard.resolvedPath });
  });

  // What a project, a part of it or a file says about itself, for the reader beside the map. 0 tokens.
  const readReadmeIntro = (dir: string): string => {
    for (const name of ['README.md', 'readme.md', 'README.mdx', 'README.txt']) {
      const candidate = path.join(dir, name);
      if (!fs.existsSync(candidate)) continue;
      try {
        const text = fs.readFileSync(candidate, 'utf8').slice(0, 64 * 1024);
        const extracted = extractCodeOutlineAndDocstring(text, candidate);
        if (extracted.docstring) return extracted.docstring;
      } catch {
        // Ignore unreadable README
      }
    }
    return '';
  };

  const readRecentCommits = async (repoDir: string, relPath?: string): Promise<FieldNoteCommit[]> => {
    try {
      const args = ['-C', repoDir, 'log', '-n', '3', '--format=%h%x09%cr%x09%s'];
      if (relPath) args.push('--', relPath);
      const { stdout } = await execFileAsync('git', args, { timeout: 5_000, maxBuffer: 256 * 1024 });
      return stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const [hash = '', when = '', ...subjectParts] = line.split('\t');
          return { hash, when, subject: subjectParts.join('\t').trim() };
        })
        .filter((c) => c.hash && c.subject);
    } catch {
      return [];
    }
  };

  app.get('/api/rat/field-note', async (req: Request, res: Response) => {
    const project = typeof req.query.project === 'string' ? req.query.project.trim() : '';
    const rawKind = typeof req.query.kind === 'string' ? req.query.kind.trim() : 'project';
    const kind: FieldNoteKind = rawKind === 'territory' || rawKind === 'file' ? rawKind : 'project';
    const filePath = typeof req.query.path === 'string' ? req.query.path.trim() : '';
    const partId = typeof req.query.partId === 'string' ? req.query.partId.trim() : '';

    const repoDir = project ? projectFolder(project) : undefined;
    if (!repoDir || !fs.existsSync(repoDir)) {
      res.json({ ok: true, readmeIntro: '', docstring: '', outline: [], commits: [] });
      return;
    }

    let readmeIntro = '';
    let docstring = '';
    let outline: FieldNoteOutlineItem[] = [];
    let commits: FieldNoteCommit[] = [];

    if (kind === 'project') {
      readmeIntro = readReadmeIntro(repoDir);
      commits = await readRecentCommits(repoDir);
    } else if (kind === 'territory') {
      if (partId) {
        const guard = resolveAllowedArtifactPath(partId, [repoDir]);
        if (guard.ok && fs.existsSync(guard.resolvedPath) && fs.statSync(guard.resolvedPath).isDirectory()) {
          readmeIntro = readReadmeIntro(guard.resolvedPath);
          const rel = path.relative(repoDir, guard.resolvedPath);
          commits = await readRecentCommits(repoDir, rel || undefined);
        }
      }
    } else if (kind === 'file' && filePath) {
      const guard = resolveAllowedArtifactPath(filePath, [repoDir]);
      if (guard.ok && fs.existsSync(guard.resolvedPath) && fs.statSync(guard.resolvedPath).isFile()) {
        try {
          const text = fs.readFileSync(guard.resolvedPath).subarray(0, MAX_TEXT_BYTES).toString('utf8');
          const extracted = extractCodeOutlineAndDocstring(text, filePath);
          docstring = extracted.docstring;
          outline = extracted.outline;
        } catch {
          // Ignore unreadable file
        }
        const rel = path.relative(repoDir, guard.resolvedPath);
        commits = await readRecentCommits(repoDir, rel || undefined);
      }
    }

    res.json({
      ok: true,
      readmeIntro,
      docstring,
      outline,
      commits,
    });
  });
}
