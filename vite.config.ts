import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'node:path';

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: './',
  plugins: [react(), tailwindcss(), {
    name: 'clipscribe-rust-csp',
    transformIndexHtml(html) {
      // Tauri supplies its own restrictive CSP; the Electron meta cannot authorize Tauri assets.
      return process.env.CLIPSCRIBE_RUST_BUILD === '1'
        ? html.replace(/<meta\s+http-equiv="Content-Security-Policy"[^>]*\/>/i, '')
        : html;
    },
  }],
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@': resolve(__dirname, 'src/renderer'),
    },
  },
  build: {
    outDir: resolve(__dirname, 'dist/renderer'),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5273,
    strictPort: true,
  },
});
