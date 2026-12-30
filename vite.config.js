import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: { '@': path.join(root, 'src/vendor/motrix') }
  },
  build: {
    emptyOutDir: false,
    outDir: path.join(root, 'src/generated'),
    lib: {
      entry: path.join(root, 'src/mdxp-runtime.entry.js'),
      formats: ['es'],
      fileName: () => 'mdxp-runtime.bundle.js'
    },
    rolldownOptions: { output: { codeSplitting: false } }
  }
});
