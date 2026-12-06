/* Parser unit tests — run: node tests/parser-test.js */
'use strict';
const P = require('../js/parser.js');

let pass = 0, fail = 0;
function eq(actual, expected, label) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; }
  else { fail++; console.log('FAIL:', label, '\n  expected:', e, '\n  actual:  ', a); }
}
function ok(cond, label) { if (cond) pass++; else { fail++; console.log('FAIL:', label); } }

/* --- Android Arabic 12h --- */
let r = P.parseWhatsAppText('12/05/2025, 9:15 م - كريم: أهلاً بيك\n12/05/2025, 9:16 م - عمر: أهلاً');
eq(r.messages.length, 2, 'android AR count');
eq(r.messages[0].sender, 'كريم', 'android AR sender');
eq(r.messages[0].time, '9:15 م', 'android AR time');
eq(r.senders, ['كريم', 'عمر'], 'android AR senders order by count then first-seen');

/* --- Android English 24h + system encryption line --- */
r = P.parseWhatsAppText('12/05/2025, 21:15 - Messages and calls are end-to-end encrypted.\n12/05/2025, 21:16 - Ahmed: hi there');
eq(r.messages[0].type, 'system', 'EN encryption is system');
eq(r.messages[1].sender, 'Ahmed', 'EN sender');
eq(r.messages[1].time, '21:16', 'EN 24h time');

/* --- iOS brackets with seconds --- */
r = P.parseWhatsAppText('[12/05/2025, 9:15:23 PM] Sara: hello\n[12/05/2025, 9:16:01 PM] Omar: hi');
eq(r.messages.length, 2, 'iOS count');
eq(r.messages[0].sender, 'Sara', 'iOS sender');
eq(r.messages[0].time, '9:15:23 PM', 'iOS time with seconds');

/* --- iOS system line --- */
r = P.parseWhatsAppText('[12/05/2025, 9:15:23 PM] Sara created group "Trip"');
eq(r.messages[0].type, 'system', 'iOS created-group is system');

/* --- System line containing a colon must not become a sender --- */
r = P.parseWhatsAppText('12/05/2025, 9:15 م - أحمد غيّر موضوع المجموعة إلى: رحلة الجمعة');
eq(r.messages[0].type, 'system', 'subject-change with colon is system');

/* --- Multi-line message --- */
r = P.parseWhatsAppText('12/05/2025, 9:15 م - كريم: سطر أول\nسطر تاني\n12/05/2025, 9:16 م - عمر: تمام');
eq(r.messages[0].text, 'سطر أول\nسطر تاني', 'multi-line body preserved');
eq(r.messages.length, 2, 'multi-line count');

/* --- Arabic-Indic digits in header, body untouched --- */
r = P.parseWhatsAppText('١٢/٠٥/٢٠٢٥, ٩:١٥ م - كريم: الرقم ٥٠٠ جنيه');
eq(r.messages[0].date, '12/05/2025', 'Arabic-Indic date normalized');
eq(r.messages[0].time, '9:15 م', 'Arabic-Indic time normalized');
eq(r.messages[0].text, 'الرقم ٥٠٠ جنيه', 'body digits untouched');

/* --- LRM mark prefix (real WhatsApp exports) --- */
r = P.parseWhatsAppText('\u200e12/05/2025, 9:15 م - كريم: أهلاً');
eq(r.messages[0].sender, 'كريم', 'LRM-prefixed line parses');

/* --- US date M/D/YY --- */
r = P.parseWhatsAppText('5/12/25, 9:15 PM - John: hey');
eq(r.messages[0].sender, 'John', 'US M/D/YY sender');

/* --- Group: 3 senders, counts --- */
r = P.parseWhatsAppText('1/1/2025, 10:00 - A: one\n1/1/2025, 10:01 - B: two\n1/1/2025, 10:02 - C: three\n1/1/2025, 10:03 - A: four');
eq(r.senders.length, 3, 'group senders = 3');
eq(r.senders[0], 'A', 'most frequent sender first');
eq(r.senderCounts.get('A'), 2, 'sender count A');

/* --- Unsaved contact ~Name --- */
r = P.parseWhatsAppText('12/05/2025, 9:15 م - ~أحمد سمير: أهلاً');
eq(r.messages[0].sender, '~أحمد سمير', '~ sender kept');

/* --- Dialogue fallback (Word/PDF script) --- */
r = P.parseWhatsAppText('كريم: أهلاً يا عمر\nعمر: أهلاً يا كريم\nكريم: عامل إيه؟');
eq(r.messages.length, 3, 'dialogue fallback count');
eq(r.messages[1].sender, 'عمر', 'dialogue fallback sender');

/* --- Dialogue fallback rejects prose --- */
r = P.parseWhatsAppText('هذا نص عادي بدون حوار.\nسطر آخر: فيه نقطتين بس مش حوار.');
eq(r.messages.length, 0, 'prose is not turned into a chat');

/* --- Empty / garbage --- */
r = P.parseWhatsAppText('');
eq(r.messages.length, 0, 'empty input');
r = P.parseWhatsAppText('hello world\nno chat here');
eq(r.messages.length, 0, 'garbage input');

/* --- Media placeholders --- */
eq(P.detectMediaPlaceholder('<الوسائط غير مدرجة>').kind, 'media', 'AR media omitted');
eq(P.detectMediaPlaceholder('<Media omitted>').kind, 'media', 'EN media omitted');
eq(P.detectMediaPlaceholder('IMG-20250512-WA0001.jpg (file attached)').kind, 'image', 'attached image');
eq(P.detectMediaPlaceholder('IMG-20250512-WA0001.jpg (file attached)').fileName, 'IMG-20250512-WA0001.jpg', 'attached image filename');
eq(P.detectMediaPlaceholder('<attached: VID-20250512-WA0002.mp4>').kind, 'video', 'iOS attached video');
eq(P.detectMediaPlaceholder('PTT-20250512-WA0003.opus (file attached)').kind, 'audio', 'voice note');
eq(P.detectMediaPlaceholder('STK-20250512-WA0004.webp (file attached)').kind, 'sticker', 'sticker');
eq(P.detectMediaPlaceholder('This message was deleted').kind, 'deleted', 'deleted EN');
eq(P.detectMediaPlaceholder('تم حذف هذه الرسالة').kind, 'deleted', 'deleted AR');
eq(P.detectMediaPlaceholder('IMG-1.jpg (file attached)\nدي الصورة').caption, 'دي الصورة', 'media caption kept');
eq(P.detectMediaPlaceholder('رسالة عادية'), null, 'plain text is not media');

/* --- Emoji-only counts --- */
eq(P.getEmojiOnlyCount('😂'), 1, 'one emoji');
eq(P.getEmojiOnlyCount('😂😂'), 2, 'two emojis');
eq(P.getEmojiOnlyCount('🤣👏🎉'), 3, 'three emojis');
eq(P.getEmojiOnlyCount('😂😂😂😂'), 0, 'four emojis not enlarged');
eq(P.getEmojiOnlyCount('👨‍👩‍👧'), 1, 'ZWJ family counts as one');
eq(P.getEmojiOnlyCount('🇪🇬'), 1, 'flag counts as one');
eq(P.getEmojiOnlyCount('أهلاً 😂'), 0, 'text+emoji not emoji-only');
eq(P.getEmojiOnlyCount('123'), 0, 'digits are not emojis');
eq(P.getEmojiOnlyCount(''), 0, 'empty');

/* --- Filename hint --- */
eq(P.guessOtherFromFileName('WhatsApp Chat with Ahmed Samy.txt'), 'Ahmed Samy', 'EN filename hint');
eq(P.guessOtherFromFileName('محادثة واتساب مع كريم.txt'), 'كريم', 'AR filename hint');
eq(P.guessOtherFromFileName('_chat.txt'), '', 'no hint for _chat');
eq(P.guessOtherFromFileName('WhatsApp Chat with Sara.zip'), 'Sara', 'zip filename hint');

console.log('\nparser-test: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
