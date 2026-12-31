import type { NextFunction, Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { COMPRESS_MIN_BYTES, pickEncoding } from './compression.ts';

/**
 * The built Desk's hashed files (dist-web/assets/<name>-<8-char hash>.<ext>): their name changes whenever their
 * content does, so a browser may keep them for a year without asking again, and their br and gzip copies are made
 * once, at build time (`precompressAssets`, run by vite.config.ts), instead of per request.
 *
 * index.html, sw.js and registerSW.js are not hashed and stay no-cache (server.ts). The per-request compression
 * middleware (compression.ts) still serves everything else: API JSON, index.html, and a hashed file with no copy
 * on disk (a build made before this, or a file under COMPRESS_MIN_BYTES).
 */
export const HASHED_ASSET = /^[\w.-]+-[\w-]{8}\.[a-z0-9]+$/i;
export const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';
const PRECOMPRESSIBLE = /\.(?:js|mjs|css|html|svg|json|map|txt|webmanifest)$/i;

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

/** Is this absolute path one of the hashed files directly in `assetsDir`? */
export function isHashedAsset(assetsDir: string, filePath: string): boolean {
  return path.dirname(filePath) === assetsDir && HASHED_ASSET.test(path.basename(filePath));
}

/**
 * Write <file>.br (quality 11) and <file>.gz (level 9) beside each of `names` (paths relative to `dir`) that is a
 * hashed text file in `dir`/assets of at least `minBytes`. A copy that would not be smaller is not written.
 */
export async function precompressAssets(
  dir: string,
  names: Iterable<string>,
  minBytes = COMPRESS_MIN_BYTES
): Promise<{ files: number; raw: number; br: number; gzip: number }> {
  const assetsDir = path.join(dir, 'assets');
  const totals = { files: 0, raw: 0, br: 0, gzip: 0 };
  const jobs: Promise<void>[] = [];
  for (const name of names) {
    const file = path.join(dir, name);
    if (!isHashedAsset(assetsDir, file) || !PRECOMPRESSIBLE.test(file)) continue;
    jobs.push(
      (async () => {
        const raw = await fs.promises.readFile(file);
        if (raw.length < minBytes) return;
        const [br, gz] = await Promise.all([
          brotli(raw, {
            params: {
              [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
              [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
              [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
            },
          }),
          gzip(raw, { level: 9 }),
        ]);
        totals.files += 1;
        totals.raw += raw.length;
        if (br.length < raw.length) {
          await fs.promises.writeFile(`${file}.br`, br);
          totals.br += br.length;
        }
        if (gz.length < raw.length) {
          await fs.promises.writeFile(`${file}.gz`, gz);
          totals.gzip += gz.length;
        }
      })()
    );
  }
  await Promise.all(jobs);
  return totals;
}

type Copies = { br: Buffer | null; gzip: Buffer | null };
const MAX_CACHED = 512;

/**
 * Serves a hashed file's br or gzip copy, read from disk once and kept in memory, by the request's Accept-Encoding,
 * with a one-year immutable Cache-Control. Anything else goes on to express.static (and the compression middleware).
 */
export function hashedAssets(distDir: string) {
  const assetsDir = path.join(distDir, 'assets');
  const cache = new Map<string, Promise<Copies | null>>();
  const read = (file: string) => fs.promises.readFile(file).catch(() => null);
  const load = (name: string): Promise<Copies | null> => {
    let hit = cache.get(name);
    if (!hit) {
      const file = path.join(assetsDir, name);
      hit = Promise.all([read(`${file}.br`), read(`${file}.gz`)]).then(([br, gz]) => (br || gz ? { br, gzip: gz } : null));
      if (cache.size >= MAX_CACHED) cache.clear();
      cache.set(name, hit);
      // A file with no copies is looked up again next time: a rebuild while the server runs may add them.
      void hit.then((c) => {
        if (!c && cache.get(name) === hit) cache.delete(name);
      });
    }
    return hit;
  };
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (!req.path.startsWith('/assets/')) return next();
    const name = req.path.slice('/assets/'.length);
    if (!HASHED_ASSET.test(name)) return next();
    const encoding = pickEncoding(req.headers['accept-encoding']);
    if (!encoding) return next();
    load(name).then(
      (copies) => {
        const body = copies?.[encoding];
        if (!body) return next();
        res.setHeader('Cache-Control', IMMUTABLE_CACHE);
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Encoding', encoding);
        res.type(path.extname(name));
        // The name carries the content's hash, so the name and the encoding identify these bytes.
        res.setHeader('ETag', `"${name}.${encoding}"`);
        if (req.fresh) {
          res.status(304).end();
          return;
        }
        res.setHeader('Content-Length', body.length);
        res.end(req.method === 'HEAD' ? undefined : body);
      },
      (err: unknown) => next(err)
    );
  };
}
