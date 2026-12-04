import { defineConfig } from 'vite';
import { copyFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('.', import.meta.url));

function incluirMinutasEnApk() {
  let outputDirectory = resolve(projectRoot, 'dist');
  return {
    name: 'incluir-minutas-en-apk',
    configResolved(config) {
      outputDirectory = resolve(config.root, config.build.outDir);
    },
    writeBundle() {
      const source = resolve(projectRoot, '..', 'minutas');
      const destination = resolve(outputDirectory, 'minutas');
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
  plugins: [incluirMinutasEnApk()],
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
