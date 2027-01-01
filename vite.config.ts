import { fileURLToPath } from 'node:url';
import { backendRevision } from './server/buildRevision.ts';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'node:path';
import { precompressAssets } from './server/hashedAssets.ts';

export default defineConfig({
  define: { __RAT_BACKEND_REVISION__: JSON.stringify(backendRevision(fileURLToPath(new URL('.', import.meta.url)))) },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        id: '/',
        name: 'RAT Desk',
        short_name: 'RAT',
        description: 'Local runner and tablet supervision surface for coding agents.',
        theme_color: '#ffffff',
        background_color: '#ffffff',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          {
            src: '/pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-maskable-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
        // screenshots kept beside the app (AI Studio exports); nothing references them, so they stay out of the offline cache
        globIgnores: ['**/assets/aistudio/**'],
        // A running PWA can have an older HTML shell after a build. Navigate over the network first;
        // the precached shell still permits offline access when the host is unavailable.
        navigateFallback: undefined,
        runtimeCaching: [{
          urlPattern: ({ request, url }) => request.mode === 'navigate' && !url.pathname.startsWith('/api/'),
          handler: 'NetworkFirst',
          options: {
            cacheName: 'rat-navigation',
            networkTimeoutSeconds: 4,
            precacheFallback: { fallbackURL: 'index.html' },
            expiration: { maxEntries: 8 },
          },
        }],
      },
      devOptions: {
        enabled: true,
        type: 'module',
      },
    }),
    {
      // br and gzip copies of the hashed JS/CSS, made once here instead of per request (server/hashedAssets.ts).
      name: 'rat-precompress-assets',
      apply: 'build',
      enforce: 'post',
      async writeBundle(options, bundle) {
        const dir = options.dir ?? path.resolve('dist-web');
        const t = await precompressAssets(dir, Object.keys(bundle));
        const kib = (n: number) => `${(n / 1024).toFixed(0)} KiB`;
        console.log(`precompressed ${t.files} assets: ${kib(t.raw)} → br ${kib(t.br)}, gzip ${kib(t.gzip)}`);
      },
    },
  ],
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
    hmr: false,
    fs: {
      // The dev server's root is this checkout. Beyond Vite's defaults (first four), keep the Python code, server
      // code, tests, tooling and the Web Desk's own state files (.rat_workspace.json holds every thread and note)
      // from being served: RAT_API_TOKEN guards /api only, not these.
      deny: [
        '.env', '.env.*', '*.{crt,pem}', '**/.git/**',
        '.rat_*', '**/.rat_*/**', '.venv/**', 'rat/**', 'server/**', 'server.ts', 'tests/**', 'tools/**',
        'docs/**', '*.py', '*.lock', 'pyproject.toml', 'uv.lock', 'package-lock.json',
      ],
    },
  },
  build: {
    outDir: 'dist-web',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('/lucide-react/') || id.includes('\\lucide-react\\')) {
            return 'vendor-icons';
          }
          if (
            id.includes('/react/') ||
            id.includes('\\react\\') ||
            id.includes('/react-dom/') ||
            id.includes('\\react-dom\\') ||
            id.includes('/scheduler/') ||
            id.includes('\\scheduler\\')
          ) {
            return 'vendor-react';
          }
          return undefined;
        },
      },
    },
  },
});
