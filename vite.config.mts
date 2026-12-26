import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      '@arcana-codicons.css': fileURLToPath(new URL('./node_modules/monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.css', import.meta.url)),
    },
  },
  worker: { format: 'es' },
  build: {
    outDir: 'dist', emptyOutDir: true, assetsInlineLimit: 0,manifest:true,
    rollupOptions: { input: {
      ui: fileURLToPath(new URL('./index.html', import.meta.url)),
      editor: fileURLToPath(new URL('./editor.html', import.meta.url)),
      pdf: fileURLToPath(new URL('./pdf.html', import.meta.url)),
    } },
  },
});
