/**
 * Builds each gallery page in gallery/<slug>/ into a self-contained, portable
 * folder gallery/dist/<slug>/ (relative paths, base './', nothing shared).
 *
 *   node gallery/build.mjs                      all pages
 *   node gallery/build.mjs estimators-compared  one
 *
 * The repo's vite config is not loaded (it carries the talk's capture
 * middleware); the '@' alias is restated. Workers are built as ES modules.
 */
import { build } from 'vite';
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '..', 'src');
const OUT = path.join(HERE, 'dist');
const only = process.argv.slice(2);
const slugs = readdirSync(HERE).filter(
  (d) => !d.startsWith('_') && d !== 'dist' && existsSync(path.join(HERE, d, 'index.html')) && (!only.length || only.includes(d)),
);
const du = (p) => (statSync(p).isDirectory() ? readdirSync(p).reduce((a, f) => a + du(path.join(p, f)), 0) : statSync(p).size);

for (const slug of slugs) {
  const out = path.join(OUT, slug);
  rmSync(out, { recursive: true, force: true });
  await build({
    root: path.join(HERE, slug),
    base: './',
    configFile: false,
    logLevel: 'warn',
    publicDir: false,
    resolve: { alias: [{ find: /^@$/, replacement: path.join(SRC, 'index.ts') }, { find: /^@\//, replacement: SRC + '/' }] },
    worker: { format: 'es' },
    build: { outDir: out, emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 2000, assetsInlineLimit: 0 },
  });
  console.log(`✓ ${slug.padEnd(24)} ${(du(out) / 1e6).toFixed(2)} MB`);
}
