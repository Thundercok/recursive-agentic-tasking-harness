import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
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
