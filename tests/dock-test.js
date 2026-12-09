// Permanent regression guard: resizable/collapsible dock (Amr, 2026-12-09 screenshot).
const fs = require('fs');
const html = fs.readFileSync('index.html', 'utf8');
const css = fs.readFileSync('css/style.css', 'utf8');
const js = fs.readFileSync('js/app.js', 'utf8');
let pass = 0, fail = 0;
function t(name, cond) { cond ? pass++ : (fail++, console.log('FAIL', name)); }
t('handle exists', html.includes('id="dockHandle"'));
t('toggle exists', html.includes('id="btnDockToggle"'));
t('mini play exists', html.includes('id="btnPlayPauseMini"'));
t('dock body wrapper', html.includes('class="dock-body"'));
t('landscape grid uses var', css.includes('grid-template-columns: minmax(0, 1fr) var(--dock-w)'));
t('collapsed hides body', css.includes('body.dock-collapsed .dock-body'));
t('handle touch-action none', css.includes('touch-action: none'));
t('drag uses pointer capture', js.includes('setPointerCapture'));
t('collapse snaps at 110px', js.includes('liveW <= 110'));
t('dock size persisted', js.includes('dockW: state.dockW'));
t('portrait height is explicit height var', css.includes('height: var(--dock-h)'));
t('portrait height persisted as dockH', js.includes('dockH: state.dockH'));
t('keyboard resize handler', js.includes("addEventListener('keydown'") && js.includes('ArrowRight'));
t('handle focusable', html.includes('tabindex="0"'));
t('aria value range set', js.includes('aria-valuemin') && js.includes('aria-valuemax') && js.includes('aria-valuetext'));
t('landscape max capped at 440', js.includes('Math.min(440,'));
t('mini play synced', js.includes('btnPlayPauseMini.textContent'));
t('scroll padding for sticky date', css.includes('scroll-padding-top: 46px'));
console.log(`dock-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
