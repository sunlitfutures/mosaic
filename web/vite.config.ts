import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// The page builds into web/dist, flat (no assets/ folder): src/server.ts serves every file in it.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  // One page, one bundle: about 160 KB gzipped, most of it React and Radix.
  build: { outDir: 'dist', assetsDir: '', emptyOutDir: true, chunkSizeWarningLimit: 700 },
  // In dev, Vite serves the page and passes the API through to node scripts/dev.ts (API_PORT, default 8080). The
  // server takes writes only from its own page, so the proxy drops the Origin header the browser sends to Vite.
  server: { proxy: Object.fromEntries(['/api', '/cli', '/install'].map((p) => [p, {
    target: `http://localhost:${process.env.API_PORT ?? 8080}`,
    configure: (proxy: any) => proxy.on('proxyReq', (req: any) => req.removeHeader('origin')),
  }])) },
});
