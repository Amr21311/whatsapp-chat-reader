/* Builds standalone.html: one self-contained file (CSS+JS inlined)
   that works by double-clicking, as an offline fallback.
   DOCX/PDF/ZIP reading still needs internet once for the CDN libraries. */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

let html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'css/style.css'), 'utf8');
const parser = fs.readFileSync(path.join(root, 'js/parser.js'), 'utf8');
const app = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');

html = html
  .replace('<link rel="stylesheet" href="css/style.css" />', '<style>\n' + css + '\n</style>')
  .replace('<script src="js/parser.js"></script>', '<script>\n' + parser + '\n</script>')
  .replace('<script src="js/app.js"></script>', '<script>\n' + app + '\n</script>')
  .replace('<link rel="manifest" href="manifest.webmanifest" />', '')
  .replace("navigator.serviceWorker.register('sw.js')", "Promise.reject(new Error('standalone: no service worker'))");

fs.writeFileSync(path.join(root, 'standalone.html'), html);
console.log('standalone.html written (' + html.length + ' bytes)');
