import { defineConfig } from 'vite';
import { copyFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('.', import.meta.url));

function incluirBitacorasEnApk() {
  return {
    name: 'incluir-bitacoras-en-apk',
    writeBundle() {
      const source = resolve(projectRoot, '..', 'bitacoras');
      const destination = resolve(projectRoot, 'dist', 'bitacoras');
      mkdirSync(destination, { recursive: true });
      ['index.html', 'styles.css', 'renderizador.js', 'app.js', 'env.js']
        .forEach((file) => copyFileSync(
          resolve(source, file),
          resolve(destination, file)
        ));
    }
  };
}

export default defineConfig({
  root: 'www',
  publicDir: '.',
  plugins: [incluirBitacorasEnApk()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(projectRoot, 'www/index.html')
      },
      output: {
        entryFileNames: 'assets/[name].js'
      }
    }
  }
});
