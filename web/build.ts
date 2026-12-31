import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist');
await build({ entryPoints: { app: 'web/app.ts', worker: 'web/worker.ts' }, bundle: true, minify: true, format: 'esm', target: 'es2022', outdir: 'dist' });
for (const f of ['index.html', 'style.css', '_headers', 'rehearsal.mp4']) cpSync(`web/${f}`, `dist/${f}`);
