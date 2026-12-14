// Build the static GitHub Pages demo into docs/.
//
// The static demo has no server and no API key: the browser calls the
// keyless GeckoTerminal API (CoinGecko onchain data) directly and runs
// the same scoring/execution modules as the Node server. Server mode
// (npm start) is unchanged and uses the Analyst key from .env.
//
// Usage: node scripts/build-static.mjs   (then commit docs/)
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const docs = join(root, 'docs');

await rm(docs, { recursive: true, force: true });
await mkdir(join(docs, 'lib'), { recursive: true });

for (const file of ['index.html', 'app.js', 'style.css']) {
  await cp(join(root, 'public', file), join(docs, file));
}
for (const file of ['coingecko.js', 'scoring.js', 'execution.js']) {
  await cp(join(root, 'src', file), join(docs, 'lib', file));
}
// Skip Jekyll processing on GitHub Pages.
await writeFile(join(docs, '.nojekyll'), '');

console.log('Static demo built in docs/ (index.html, app.js, style.css, lib/{coingecko,scoring,execution}.js)');
