/* Regenerates PNG icons from icons-data.json (base64).
   Runs as the Vercel build step so GitHub-based deploys get real PNG
   icons even though the repo push is text-only. */
const fs = require('fs');
const path = require('path');

const data = JSON.parse(fs.readFileSync(path.join(__dirname, 'icons-data.json'), 'utf8'));
const outDir = path.join(__dirname, '..', 'icons');
fs.mkdirSync(outDir, { recursive: true });
for (const [name, b64] of Object.entries(data)) {
  fs.writeFileSync(path.join(outDir, name), Buffer.from(b64, 'base64'));
  console.log('wrote icons/' + name);
}
