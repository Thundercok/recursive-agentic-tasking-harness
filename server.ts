import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import http from 'node:http';
import type { Server as HttpServer, RequestListener } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST, MODEL, ROOT_DIR, parsePort } from './server/env.ts';
import { geminiKeySource, getGeminiApiKey } from './server/gemini.ts';
import { registerLocalStoreRoutes } from './server/localStore.ts';
import {
  createRatCoreExecutors,
  detectPythonRunner,
  hasRatCorePackage,
  probePythonBridge,
  registerRatCoreRoutes,
  type PythonBridgeProbe,
} from './server/ratCoreBridge.ts';
import { registerAiRoutes } from './server/aiRoutes.ts';
import { registerArtifactRoutes } from './server/artifactRoutes.ts';
import { registerNowPlayingRoutes } from './server/nowPlayingRoutes.ts';
import { isStubModeEnabled, registerStubModeRoutes, stubModeEnvProblem } from './server/stubMode.ts';
import { requestGuard } from './server/requestGuard.ts';
import { compression } from './server/compression.ts';
import { hashedAssets, IMMUTABLE_CACHE, isHashedAsset } from './server/hashedAssets.ts';
import { apiTokenFromEnv, apiTokenGuard, exposureNotice, openBindRefusal } from './server/apiToken.ts';
import { killAllGroups } from './server/childGroups.ts';
import { backendRevision } from './server/buildRevision.ts';
import { APP_VERSION } from './server/appVersion.ts';
import { UPLOAD_BODY_LIMIT, UPLOAD_ROUTES } from './server/ratDiagnosticsArchiveRoutes.ts';

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface CreateAppOptions {
  /** Skip mounting Vite/static frontend serving (useful for API-only tests). */
  apiOnly?: boolean;
  /** Override production detection in tests (never enables dev routes when NODE_ENV=production). */
  forceProduction?: boolean;
}

export async function createApp(options: CreateAppOptions = {}): Promise<{
  app: Express;
  isProduction: boolean;
  /** Stops the Vite dev server when one was mounted; its file watchers otherwise keep the process alive. */
  closeFrontend: () => Promise<void>;
}> {
  let closeFrontend = async (): Promise<void> => {};
  const app = express();
  app.disable('x-powered-by');

  const distDir = path.join(ROOT_DIR, 'dist-web');
  const distIndex = path.join(distDir, 'index.html');
  const isProduction =
    Boolean(options.forceProduction) ||
    process.env.NODE_ENV === 'production' ||
    (process.env.NODE_ENV !== 'development' && fs.existsSync(distIndex));

  // Baseline security headers compatible with iframe previews
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
    next();
  });

  app.use(requestGuard());
  // gzip/br for whole text responses (built Desk, API JSON); streams (SSE) pass through untouched.
  app.use(compression());
  app.use('/api', apiTokenGuard(apiTokenFromEnv()));
  // express.json() skips a body of any other type, and the route then said "Prompt is required."
  // about a prompt the caller did send (as text/plain or a form).
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const hasBody = Number(req.headers['content-length'] || 0) > 0 || req.headers['transfer-encoding'] !== undefined;
    if (hasBody && BODY_METHODS.has(req.method) && !req.is(['application/json', '+json'])) {
      res.status(415).json({
        ok: false,
        error: `Request body must be JSON (got ${req.headers['content-type'] || 'no Content-Type'}). Send it with Content-Type: application/json.`,
      });
      return;
    }
    next();
  });
  // Uploads first, with their own larger limit (a 10 MB image is ~14 MB as base64 JSON); a body parsed here
  // is skipped by the app-wide parser below.
  const uploadJson = express.json({ limit: UPLOAD_BODY_LIMIT });
  app.use(Object.keys(UPLOAD_ROUTES), (req: Request, res: Response, next: NextFunction) => {
    uploadJson(req, res, (err?: unknown) => {
      const type = err && typeof err === 'object' ? (err as { type?: unknown }).type : undefined;
      const route = UPLOAD_ROUTES[req.baseUrl];
      if (type === 'entity.too.large' && route) {
        res.status(413).json({ ok: false, error: route.tooLarge });
        return;
      }
      next(err);
    });
  });
  app.use(express.json({ limit: '12mb' }));

  const pythonRunner = detectPythonRunner();
  if (pythonRunner?.problem) console.warn(`rat bridge: ${pythonRunner.problem}`);
  const stubProblem = stubModeEnvProblem();
  if (stubProblem) console.warn(stubProblem);
  const hasRatCore = hasRatCorePackage();
  const ratCoreExecutors = createRatCoreExecutors(pythonRunner, hasRatCore);
  // Checked once in the background: health used to call the bridge fine for a Python that does not exist.
  let pythonBridge: PythonBridgeProbe = { ok: null };
  void probePythonBridge(pythonRunner).then((probe) => {
    pythonBridge = probe;
    if (probe.ok === false && pythonRunner) console.warn(`rat bridge: ${probe.error}`);
  });

  const startedBackendRevision = backendRevision(ROOT_DIR);
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      version: APP_VERSION,
      backendRevision: startedBackendRevision,
      hasGeminiKey: Boolean(getGeminiApiKey()),
      geminiKeySource: geminiKeySource(),
      hasPythonBridge: Boolean(pythonRunner) && pythonBridge.ok !== false,
      pythonBridge,
      hasRatCore,
      pythonRunner: pythonRunner?.label ?? null,
      ...(pythonRunner?.problem ? { pythonRunnerProblem: pythonRunner.problem } : {}),
      workspaceStorage: 'local-file',
      model: MODEL,
      stubMode: isStubModeEnabled(),
    });
  });

  registerStubModeRoutes(app);

  registerLocalStoreRoutes(app);
  registerRatCoreRoutes(app, pythonRunner, ratCoreExecutors);
  registerArtifactRoutes(app);
  registerNowPlayingRoutes(app);
  registerAiRoutes(app, {
    pythonRunner,
    hasRatCore,
    runRatCorePython: ratCoreExecutors.runRatCorePython,
  });


  // Every API error is JSON. Errors Express raises itself (bad charset, unknown Content-Encoding, a thrown
  // handler) used to come back as its HTML error page, which the browser then failed to parse.
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const e = (err && typeof err === 'object' ? err : {}) as {
      status?: unknown;
      statusCode?: unknown;
      type?: unknown;
      charset?: unknown;
      encoding?: unknown;
      message?: unknown;
    };
    const rawStatus = typeof e.status === 'number' ? e.status : typeof e.statusCode === 'number' ? e.statusCode : 500;
    const status = rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
    const type = typeof e.type === 'string' ? e.type : '';
    let error: string;
    if (type === 'entity.too.large' || status === 413) {
      error = 'Request payload exceeds the 12 MB limit.';
    } else if (err instanceof SyntaxError || type === 'entity.parse.failed') {
      // Strict parsing refuses "hello", null or 42 too; those are valid JSON, just not an object.
      const raw = typeof (e as { body?: unknown }).body === 'string' ? ((e as { body?: string }).body as string) : '';
      let parsesAsJson = false;
      try {
        JSON.parse(raw);
        parsesAsJson = raw.trim() !== '';
      } catch {
        parsesAsJson = false;
      }
      error = parsesAsJson
        ? `The request body must be a JSON object ({...}); got ${raw.trim().slice(0, 40)}.`
        : 'Invalid JSON request body.';
    } else if (type === 'charset.unsupported') {
      error = `Unsupported charset "${String(e.charset ?? '')}". Send the JSON body as UTF-8.`;
    } else if (type === 'encoding.unsupported') {
      error = `Unsupported Content-Encoding "${String(e.encoding ?? '')}". Send the body as gzip, deflate, br or uncompressed.`;
    } else if (type === 'request.aborted') {
      error = 'The request body was cut off before it was fully received.';
    } else if (status < 500) {
      error = typeof e.message === 'string' && e.message ? e.message : 'Bad request.';
    } else {
      console.error(`${req.method} ${req.originalUrl} failed:`, err);
      error = `Internal server error: ${err instanceof Error ? err.message : String(err)}`;
    }
    res.status(status).json({ ok: false, error });
  });

  // An API path nothing answered: say so in JSON, before the front end's catch-all turns it into a
  // 200 index.html (production) or Vite's SPA fallback (development).
  app.use('/api', (req: Request, res: Response) => {
    res.status(404).json({
      ok: false,
      error: `No API route ${req.method} ${req.baseUrl}${req.path === '/' ? '' : req.path}. Check the path and method.`,
    });
  });

  if (!options.apiOnly) {
    if (!isProduction) {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        root: ROOT_DIR, // its own folder, wherever it was started from
        server: {
          middlewareMode: true,
          hmr: false,
          ws: false,
        },
        appType: 'spa',
      });
      closeFrontend = () => vite.close();

      // HMR is disabled in this environment; serve a zero-WebSocket /@vite/client shim
      // so Vite-transformed CSS/TSX modules keep style injection without opening ws://:24678.
      app.get('/@vite/client', (_req, res) => {
        res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export class ErrorOverlay extends HTMLElement {}
`);
      });
      app.use(vite.middlewares);
    } else {
      if (!fs.existsSync(distIndex)) {
        throw new StartupError(
          `Production bundle missing at ${distIndex}. Run "bun run build" (or npm run build) before starting the server.`
        );
      }
      // Hashed build files: their br/gzip copies made at build time, kept for a year (the name changes with the content).
      app.use(hashedAssets(distDir));
      const assetsDir = path.join(distDir, 'assets');
      app.use(
        express.static(distDir, {
          setHeaders(res, filePath) {
            if (
              filePath.endsWith(`${path.sep}index.html`) ||
              filePath.endsWith(`${path.sep}sw.js`) ||
              filePath.endsWith(`${path.sep}registerSW.js`)
            ) {
              res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            } else if (isHashedAsset(assetsDir, filePath)) {
              res.setHeader('Cache-Control', IMMUTABLE_CACHE);
            }
          },
        })
      );
      app.get('/{*splat}', (_req, res) => {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        res.sendFile(distIndex);
      });
    }
  }

  return { app, isProduction, closeFrontend };
}

/** A start-up failure whose message already says what to do. */
export class StartupError extends Error {}

/**
 * Listen, and resolve only once the port is really ours. Express 5 hands a listen error to the
 * callback, which used to ignore it: "listening on ..." was printed and the process then exited 0
 * with nothing running.
 */
export function listenOrExplain(
  app: RequestListener,
  port: number,
  host: string
): Promise<HttpServer> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    const onError = (err: NodeJS.ErrnoException) => {
      server.close();
      if (err.code === 'EADDRINUSE') {
        reject(
          new StartupError(
            `Port ${port} on ${host} is already in use (another Web Desk or dev server?). ` +
              `Stop that process, or start this one on another port, e.g. PORT=${port === 3000 ? 3001 : port + 1}.`
          )
        );
      } else if (err.code === 'EACCES') {
        reject(new StartupError(`Not allowed to listen on ${host}:${port}. Ports below 1024 need extra rights; try PORT=3000.`));
      } else if (err.code === 'EADDRNOTAVAIL' || err.code === 'ENOTFOUND') {
        reject(new StartupError(`HOST=${host} is not an address of this machine. Unset HOST to listen on 127.0.0.1.`));
      } else {
        reject(err);
      }
    };
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve(server);
    });
  });
}

async function startServer() {
  let port: number;
  try {
    port = parsePort(process.env.PORT);
  } catch (err) {
    throw new StartupError((err as Error).message);
  }
  const refusal = openBindRefusal(HOST, apiTokenFromEnv());
  if (refusal) throw new StartupError(refusal);
  const { app, isProduction } = await createApp();

  const server = await listenOrExplain(app, port, HOST);
  const bound = server.address();
  const shownPort = bound && typeof bound === 'object' ? bound.port : port;
  const url = `http://${HOST.includes(':') ? `[${HOST}]` : HOST}:${shownPort}`;
  console.log(`RAT host v${APP_VERSION} (${isProduction ? 'production' : 'development'}) listening on ${url}`);
  const exposure = exposureNotice(HOST, apiTokenFromEnv(), url);
  if (exposure) (exposure.startsWith('warning') ? console.warn : console.log)(exposure);


  const shutdown = () => {
    killAllGroups();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

const isDirectEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  startServer().catch((err) => {
    // Our own start-up errors (port, PORT, missing bundle) say what to do; a stack trace only buries that.
    if (err instanceof StartupError) console.error(`Failed to start RAT server: ${err.message}`);
    else console.error('Failed to start RAT server:', err);
    process.exit(1);
  });
}
