// Builds the Frame chart (static/chart/build): bundles @forge/bridge + chart code; copies HTML and CSS.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';

const src = 'static/chart/src';
const out = 'static/chart/build';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({ entryPoints: [`${src}/main.js`], bundle: true, minify: true, format: 'iife', target: 'es2020', outfile: `${out}/main.js`, logLevel: 'warning' });
for (const f of ['index.html', 'chart.css']) copyFileSync(`${src}/${f}`, `${out}/${f}`);
console.log(`chart built -> ${out}`);
