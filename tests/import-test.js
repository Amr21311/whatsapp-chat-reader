// Permanent regression guard: folder / multi-file import (Amr, 2026-12-12).
const fs = require('fs');
const html = fs.readFileSync('index.html', 'utf8');
const css = fs.readFileSync('css/style.css', 'utf8');
const js = fs.readFileSync('js/app.js', 'utf8');
const parser = fs.readFileSync('js/parser.js', 'utf8');
let pass = 0, fail = 0;
function t(name, cond) { cond ? pass++ : (fail++, console.log('FAIL', name)); }
t('multi input exists', html.includes('id="multiInput"') && html.includes('multiple'));
t('folder input exists', html.includes('id="folderInput"') && html.includes('webkitdirectory'));
t('alt buttons styled 48px', css.includes('.import-alt-btn') && css.includes('min-height: 48px'));
t('multi handler exists', js.includes('async function handleSelectedFiles'));
t('media ext includes gif', js.includes('gif|webp'));
t('chat txt preference _chat', js.includes('_chat\\.txt'));
t('dedupe by basename largest', js.includes('f.size > prev.blob.size'));
t('approx matcher exists', js.includes('function matchOmittedMedia'));
t('approx date pattern', js.includes('WA(\\d+)'));
t('approx note rendered', js.includes('مطابقة تقريبية بالتاريخ'));
t('match report toast', js.includes('function reportMediaMatch'));
t('drop accepts multiple', js.includes('handleSelectedFiles(files)'));
t('parser gif attached', parser.includes('gif|webp'));
t('saved entry keeps media', js.includes('saveChatEntry({ text, media, fileName: chatFileName })'));
t('media relayout on load', js.includes('scheduleMediaRelayout'));
t('timed media insertion', js.includes('function insertTimedMedia') && js.includes('toggleTimedMedia'));
t('timed note', js.includes('أُضيفت بتوقيت الملف'));
t('media meta persisted', js.includes('lastModified: info.lastModified'));
console.log(`import-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
