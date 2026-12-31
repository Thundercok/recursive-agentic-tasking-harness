import type { NextFunction, Request, Response } from 'express';
import zlib from 'node:zlib';

/**
 * gzip or brotli for whole text responses (the built Desk's JS, CSS and HTML, API JSON), with Node's own zlib.
 * The built Desk went out at 889 KiB where gzip makes it ~270 KiB.
 *
 * Only a response whose size is known up front (a Content-Length, or one res.end() with the whole body) and is at
 * least COMPRESS_MIN_BYTES is compressed. A stream (Server-Sent Events, or anything written in pieces with no length)
 * is never touched, so each event still reaches the client as it is written; nor is a response that says
 * Cache-Control: no-transform or already has a Content-Encoding.
 */
export const COMPRESS_MIN_BYTES = 1024;

const COMPRESSIBLE =
  /^(?:text\/(?!event-stream)[\w.+-]+|application\/(?:json|javascript|x-javascript|xml|manifest\+json|[\w.-]+\+(?:json|xml))|image\/svg\+xml)\b/i;

type Encoding = 'br' | 'gzip';

/** The best encoding the request accepts (br, then gzip), or null. */
export function pickEncoding(acceptEncoding: string | undefined): Encoding | null {
  if (!acceptEncoding) return null;
  const q = new Map<string, number>();
  for (const part of acceptEncoding.split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    if (!name) continue;
    const qp = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    const value = qp ? Number.parseFloat(qp.slice(2)) : 1;
    q.set(name, Number.isFinite(value) ? value : 0);
  }
  const accepts = (enc: string) => (q.has(enc) ? (q.get(enc) as number) > 0 : (q.get('*') ?? 0) > 0);
  if (accepts('br')) return 'br';
  if (accepts('gzip')) return 'gzip';
  return null;
}

function appendVary(res: Response): void {
  const vary = String(res.getHeader('Vary') ?? '');
  if (!/(^|,)\s*(accept-encoding|\*)\s*(,|$)/i.test(vary)) {
    res.setHeader('Vary', vary ? `${vary}, Accept-Encoding` : 'Accept-Encoding');
  }
}

function byteLength(chunk: unknown, encoding?: BufferEncoding): number {
  if (chunk === undefined || chunk === null) return 0;
  if (typeof chunk === 'string') return Buffer.byteLength(chunk, encoding);
  if (chunk instanceof Uint8Array) return chunk.byteLength;
  return 0;
}

export function compression(minBytes = COMPRESS_MIN_BYTES) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const encoding = req.method === 'HEAD' ? null : pickEncoding(req.headers['accept-encoding']);
    const origWrite = res.write.bind(res) as (...a: unknown[]) => boolean;
    const origEnd = res.end.bind(res) as (...a: unknown[]) => Response;
    const origWriteHead = res.writeHead.bind(res) as (...a: unknown[]) => Response;
    let decided = false;
    let z: zlib.Gzip | zlib.BrotliCompress | null = null;

    // `wholeBody`: the size when the first call is res.end(body), which is the whole response.
    const decide = (wholeBody?: number): void => {
      if (decided) return;
      decided = true;
      if (res.headersSent) return;
      const type = String(res.getHeader('Content-Type') ?? '');
      if (!COMPRESSIBLE.test(type)) return;
      appendVary(res);
      if (!encoding) return;
      const status = res.statusCode;
      if (status < 200 || status === 204 || status === 206 || status === 304) return;
      if (res.getHeader('Content-Encoding')) return;
      if (/\bno-transform\b/i.test(String(res.getHeader('Cache-Control') ?? ''))) return;
      const declared = Number(res.getHeader('Content-Length'));
      const size = wholeBody ?? (Number.isFinite(declared) && res.getHeader('Content-Length') !== undefined ? declared : NaN);
      if (!Number.isFinite(size) || size < minBytes) return; // unknown size = a stream: never compressed
      res.removeHeader('Content-Length');
      res.removeHeader('Accept-Ranges');
      res.setHeader('Content-Encoding', encoding);
      z =
        encoding === 'br'
          ? zlib.createBrotliCompress({
              params: {
                [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
                [zlib.constants.BROTLI_PARAM_SIZE_HINT]: size,
                [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
              },
            })
          : zlib.createGzip({ level: 6 });
      const stream = z;
      stream.on('data', (chunk: Buffer) => {
        if (!origWrite(chunk)) {
          stream.pause();
          res.once('drain', () => stream.resume());
        }
      });
      stream.on('drain', () => res.emit('drain'));
      stream.on('end', () => origEnd());
      stream.on('error', (err) => {
        res.destroy(err);
      });
    };

    res.writeHead = function writeHead(this: Response, ...args: unknown[]) {
      const [, maybeReason, maybeHeaders] = args;
      const headers = typeof maybeReason === 'string' ? maybeHeaders : maybeReason;
      if (headers && typeof headers === 'object' && !Array.isArray(headers)) {
        for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
          if (v !== undefined) res.setHeader(k, v as string | number | readonly string[]);
        }
        res.statusCode = Number(args[0]) || res.statusCode;
        decide();
        return origWriteHead(...(typeof maybeReason === 'string' ? [args[0], maybeReason] : [args[0]]));
      }
      if (Array.isArray(headers)) decided = true; // raw header pairs: sent as they are
      else {
        res.statusCode = Number(args[0]) || res.statusCode;
        decide();
      }
      return origWriteHead(...args);
    } as Response['writeHead'];

    res.write = function write(this: Response, chunk: unknown, ...rest: unknown[]) {
      decide();
      if (!z) return origWrite(chunk, ...rest);
      const enc = typeof rest[0] === 'string' ? (rest[0] as BufferEncoding) : undefined;
      return z.write(typeof chunk === 'string' ? Buffer.from(chunk, enc) : (chunk as Buffer));
    } as Response['write'];

    res.end = function end(this: Response, chunk?: unknown, ...rest: unknown[]) {
      const cb = rest.find((a) => typeof a === 'function') as (() => void) | undefined;
      const enc = typeof rest[0] === 'string' ? (rest[0] as BufferEncoding) : undefined;
      const body = typeof chunk === 'function' ? undefined : chunk;
      if (!decided) decide(byteLength(body, enc));
      if (!z) return origEnd(chunk, ...rest);
      if (cb) res.once('finish', cb);
      if (body !== undefined && body !== null) z.end(typeof body === 'string' ? Buffer.from(body, enc) : (body as Buffer));
      else z.end();
      return res;
    } as Response['end'];

    next();
  };
}
