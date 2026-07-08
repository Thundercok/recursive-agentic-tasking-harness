import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { HOST, MODEL, PORT, ROOT_DIR } from './server/env.ts';
import { getGeminiApiKey } from './server/gemini.ts';
import { registerLocalStoreRoutes } from './server/localStore.ts';
import {
  createRatCoreExecutors,
  detectPythonRunner,
  hasRatCorePackage,
  registerRatCoreRoutes,
} from './server/ratCoreBridge.ts';
import { registerAiRoutes } from './server/aiRoutes.ts';

async function startServer() {
  const app = express();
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
    });
  });

  registerLocalStoreRoutes(app, {
    hasRatCore,
    runRatCorePython: ratCoreExecutors.runRatCorePython,
  });
  registerRatCoreRoutes(app, pythonRunner, ratCoreExecutors);
  registerAiRoutes(app, {
    pythonRunner,
    hasRatCore,
    runRatCorePython: ratCoreExecutors.runRatCorePython,
  });

  const distDir = path.join(ROOT_DIR, 'dist-web');
  const distIndex = path.join(distDir, 'index.html');
  const isProduction =
    process.env.NODE_ENV === 'production' ||
    (process.env.NODE_ENV !== 'development' && fs.existsSync(distIndex));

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

  const server = app.listen(PORT, HOST, () => {
    console.log(
      `RAT host v1.0.0 (${isProduction ? 'production' : 'development'}) listening on http://${HOST}:${PORT}`
    );
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start RAT server:', err);
  process.exit(1);
});
