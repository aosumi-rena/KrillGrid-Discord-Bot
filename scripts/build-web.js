import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

await mkdir('dist', { recursive: true });
await Promise.all([
  build({
    entryPoints: ['web/app.js'], outdir: 'dist', bundle: true, format: 'esm', minify: true,
    target: ['chrome100', 'safari16'], assetNames: 'assets/[name]-[hash]',
    loader: { '.woff': 'file', '.woff2': 'file' },
    external: ['./assets/ocean.webp'],
  }),
  cp('web/art', 'dist/assets', { recursive: true }),
]);

const html = await readFile('web/index.html', 'utf8');
const [css, js] = await Promise.all([readFile('dist/app.css'), readFile('dist/app.js')]);
const version = createHash('sha256').update(css).update(js).digest('hex').slice(0, 12);
await writeFile('dist/index.html', html
  .replace('./app.css"', './app.css?v=' + version + '"')
  .replace('./app.js"', './app.js?v=' + version + '"'));
