import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import type { Server as HttpServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST, MODEL, PORT, ROOT_DIR } from './server/env.ts';
import { getGeminiApiKey } from './server/gemini.ts';
import { registerLocalStoreRoutes } from './server/localStore.ts';
import { registerDietRoutes } from './server/dietStore.ts';
import {
  createRatCoreExecutors,
  detectPythonRunner,
  hasRatCorePackage,
  registerRatCoreRoutes,
} from './server/ratCoreBridge.ts';
import { registerAiRoutes } from './server/aiRoutes.ts';
import { registerDebugTerminalPtyRoutes } from './server/debugTerminalPtyRoutes.ts';
import { isStubModeEnabled, registerStubModeRoutes } from './server/stubMode.ts';
import { requestGuard } from './server/requestGuard.ts';
import { killAllGroups } from './server/childGroups.ts';

export interface CreateAppOptions {
  /** Skip mounting Vite/static frontend serving (useful for API-only tests). */
  apiOnly?: boolean;
  /** Override production detection in tests (never enables dev routes when NODE_ENV=production). */
  forceProduction?: boolean;
}

export async function createApp(options: CreateAppOptions = {}): Promise<{
  app: Express;
  isProduction: boolean;
  attachDebugWebSocket?: (server: HttpServer) => () => void;
}> {
  const app = express();
  app.disable('x-powered-by');

  const distDir = path.join(ROOT_DIR, 'dist-web');
  const distIndex = path.join(distDir, 'index.html');
  const isProduction =
    Boolean(options.forceProduction) ||
    process.env.NODE_ENV === 'production' ||
    (process.env.NODE_ENV !== 'development' && fs.existsSync(distIndex));
  const debugTerminalEnabled = !isProduction && process.env.NODE_ENV !== 'production';

  // Baseline security headers compatible with iframe previews
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  app.use(requestGuard());
  app.use(express.json({ limit: '12mb' }));

  const pythonRunner = detectPythonRunner();
  const hasRatCore = hasRatCorePackage();
  const ratCoreExecutors = createRatCoreExecutors(pythonRunner, hasRatCore);

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      version: '1.0.0',
      hasGeminiKey: Boolean(getGeminiApiKey()),
      hasPythonBridge: Boolean(pythonRunner),
      hasRatCore,
      pythonRunner: pythonRunner?.label ?? null,
      workspaceStorage: 'local-file',
      model: MODEL,
      debugTerminalEnabled,
      stubMode: isStubModeEnabled(),
    });
  });

  registerStubModeRoutes(app);

  registerLocalStoreRoutes(app, {
    hasRatCore,
    runRatCorePython: ratCoreExecutors.runRatCorePython,
  });
  registerDietRoutes(app, {
    hasRatCore,
    runRatCorePython: ratCoreExecutors.runRatCorePython,
  });
  registerRatCoreRoutes(app, pythonRunner, ratCoreExecutors);
  registerAiRoutes(app, {
    pythonRunner,
    hasRatCore,
    runRatCorePython: ratCoreExecutors.runRatCorePython,
  });

  let attachDebugWebSocket: ((server: HttpServer) => () => void) | undefined;
  if (debugTerminalEnabled) {
    const debugHandles = registerDebugTerminalPtyRoutes(app);
    attachDebugWebSocket = debugHandles.attachWebSocket;
  }

  // Catch malformed JSON payloads & oversized bodies as structured JSON errors
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err && typeof err === 'object') {
      const status =
        'status' in err && typeof (err as { status?: unknown }).status === 'number'
          ? (err as { status: number }).status
          : 400;
      const type = 'type' in err ? String((err as { type?: unknown }).type ?? '') : '';
      if (type === 'entity.too.large' || status === 413) {
        res.status(413).json({ ok: false, error: 'Request payload exceeds the 12 MB limit.' });
        return;
      }
      if (err instanceof SyntaxError || type === 'entity.parse.failed') {
        res.status(400).json({ ok: false, error: 'Invalid JSON request body.' });
        return;
      }
    }
    next(err);
  });

  if (!options.apiOnly) {
    if (!isProduction) {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: false,
          ws: false,
        },
        appType: 'spa',
      });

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
        throw new Error(
          `Production bundle missing at ${distIndex}. Run "npm run build" before starting the server.`
        );
      }
      app.use(express.static(distDir));
      app.get('/{*splat}', (_req, res) => {
        res.sendFile(distIndex);
      });
    }
  }

  return { app, isProduction, attachDebugWebSocket };
}

async function startServer() {
  const { app, isProduction, attachDebugWebSocket } = await createApp();

  const server = app.listen(PORT, HOST, () => {
    console.log(
      `RAT host v1.0.0 (${isProduction ? 'production' : 'development'}) listening on http://${HOST}:${PORT}`
    );
  });

  const detachDebugWs = attachDebugWebSocket ? attachDebugWebSocket(server) : null;

  const shutdown = () => {
    detachDebugWs?.();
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
    console.error('Failed to start RAT server:', err);
    process.exit(1);
  });
}
