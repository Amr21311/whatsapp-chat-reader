/*************************************************************************
 * WhatsApp Chat Parser — pure logic, no DOM. Testable in Node.
 * Handles Android & iOS exports (12h/24h, Arabic ص/م, Arabic-Indic
 * digits, LRM marks), system messages, multi-line messages, group
 * chats, media placeholders, emoji-only detection, and a dialogue
 * fallback for Word/PDF scripts ("الاسم: الرسالة").
 *************************************************************************/
(function (root) {
  'use strict';

  var D = '[0-9\\u0660-\\u0669\\u06F0-\\u06F9]'; // western + Arabic-Indic + Persian digits
  var DATE = '(' + D + '{1,4}[\\/.\\-]' + D + '{1,2}[\\/.\\-]' + D + '{1,4})';
  var TIME = '(' + D + '{1,2}:' + D + '{2}(?::' + D + '{2})?(?:\\s*(?:صباحاً|صباحا|مساءً|مساءا|ص|م|AM|PM|am|pm|a\\.m\\.|p\\.m\\.))?)';
  var BIDI = '[\\u200e\\u200f\\ufeff]*';

  var IOS_MSG = new RegExp('^' + BIDI + '\\[' + DATE + '[,\\s]+' + TIME + '\\]\\s*([^:\\n]+?):\\s?(.*)$');
  var ANDROID_MSG = new RegExp('^' + BIDI + DATE + '[,\\s]+' + TIME + '\\s*[-–—]\\s*([^:\\n]+?):\\s?(.*)$');
  var IOS_SYS = new RegExp('^' + BIDI + '\\[' + DATE + '[,\\s]+' + TIME + '\\]\\s*(.*)$');
  var ANDROID_SYS = new RegExp('^' + BIDI + DATE + '[,\\s]+' + TIME + '\\s*[-–—]\\s*(.*)$');

  // Lines WhatsApp writes itself (not a participant message). Checked against
  // "sender: body" so a subject-change line containing a colon is not
  // mistaken for a participant named "X changed the subject to".
  var SYSTEM_TEXT_RES = [
    /end-to-end encrypted/i,
    /مشفرة تماماً|مشفرة بين الطرفين|التشفير التام/,
    /created group/i,
    /أنشأ المجموعة|إنشاء المجموعة|تم إنشاء المجموعة/,
    /\badded\b/i,
    /أضاف|تمت إضافة|اضاف/,
    /\bremoved\b/i,
    /أزال|تمت إزالة|ازال/,
    /\bleft$/i,
    /غادر المجموعة|غادر$/,
    /changed the subject/i,
    /غيّر موضوع|غير موضوع|تغيير موضوع/,
    /changed this group/i,
    /غيّر صورة المجموعة|غير صورة المجموعة/,
    /joined using/i,
    /انضم إلى المجموعة|انضم للمجموعة/,
    /security code changed/i,
    /تغيّر رمز الأمان|تغير رمز الأمان/,
    /disappearing messages/i,
    /الرسائل المختفية/,
    /Missed (voice|video) call/i,
    /مكالمة (صوتية|فيديو) فائتة/,
    /changed their phone number/i,
    /غيّر رقم هاتفه|غير رقم هاتفه/,
    /now an admin/i,
    /أصبح مشرفاً|اصبح مشرفا/
  ];

  function normalizeDigits(str) {
    return String(str)
      .replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
      .replace(/[\u06F0-\u06F9]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); });
  }

  function stripBidi(str) {
    return String(str).replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
  }

  function looksLikeSystemText(full) {
    for (var i = 0; i < SYSTEM_TEXT_RES.length; i++) {
      if (SYSTEM_TEXT_RES[i].test(full)) return true;
    }
    return false;
  }

  /**
   * Parse raw exported text into { messages, senders }.
   * message: { type:'msg'|'system', date, time, sender, text }
   */
  function parseWhatsAppText(rawText) {
    var normalized = String(rawText == null ? '' : rawText)
      .replace(/^\uFEFF/, '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n');
    var lines = normalized.split('\n');
    var messages = [];
    var senderCounts = new Map();

    function pushMsg(date, time, sender, body) {
      messages.push({
        type: 'msg',
        date: normalizeDigits(date).trim(),
        time: normalizeDigits(time).trim(),
        sender: sender,
        text: body
      });
      senderCounts.set(sender, (senderCounts.get(sender) || 0) + 1);
    }

    for (var i = 0; i < lines.length; i++) {
      var rawLine = lines[i];
      var m = rawLine.match(IOS_MSG) || rawLine.match(ANDROID_MSG);
      if (m) {
        var sender = stripBidi(m[3]).trim();
        var body = m[4] == null ? '' : m[4];
        // Guard: a system line that happens to contain ": "
        if (sender.length > 60 || looksLikeSystemText(sender + ': ' + body)) {
          messages.push({
            type: 'system',
            date: normalizeDigits(m[1]).trim(),
            time: normalizeDigits(m[2]).trim(),
            sender: '',
            text: (sender + ': ' + body).trim()
          });
        } else {
          pushMsg(m[1], m[2], sender, body);
        }
        continue;
      }

      var s = rawLine.match(IOS_SYS) || rawLine.match(ANDROID_SYS);
      if (s) {
        messages.push({
          type: 'system',
          date: normalizeDigits(s[1]).trim(),
          time: normalizeDigits(s[2]).trim(),
          sender: '',
          text: stripBidi(s[3]).trim()
        });
        continue;
      }

      // Multi-line continuation of the previous message
      if (messages.length > 0) {
        messages[messages.length - 1].text += '\n' + rawLine;
      }
    }

    // Fallback: plain dialogue "الاسم: الرسالة" (Word/PDF scripts, copied chats).
    // Only trusted when it produces a believable conversation, so random
    // prose with colons is not turned into fake participants.
    if (messages.length === 0) {
      var dialogueRe = /^([^:\n]{1,40}):\s+(.+)$/;
      var candidates = [];
      var candCounts = new Map();
      for (var j = 0; j < lines.length; j++) {
        var t = lines[j].trim();
        if (!t) continue;
        var dm = stripBidi(t).match(dialogueRe);
        if (dm) {
          var candSender = dm[1].trim();
          var isTimeLike = /^[0-9\u0660-\u0669]{1,2}$/.test(candSender) || /^https?$/i.test(candSender);
          if (!isTimeLike && candSender.length >= 1) {
            candidates.push({ type: 'msg', date: '', time: '', sender: candSender, text: dm[2] });
            candCounts.set(candSender, (candCounts.get(candSender) || 0) + 1);
            continue;
          }
        }
        if (candidates.length > 0) {
          candidates[candidates.length - 1].text += '\n' + t;
        }
      }
      var distinct = candCounts.size;
      var repeated = false;
      candCounts.forEach(function (c) { if (c >= 2) repeated = true; });
      if (candidates.length >= 3 && (distinct >= 2 || repeated)) {
        messages = candidates;
        senderCounts = candCounts;
      }
    }

    var senders = Array.from(senderCounts.entries())
      .sort(function (a, b) { return b[1] - a[1]; })
      .map(function (e) { return e[0]; });

    return { messages: messages, senders: senders, senderCounts: senderCounts };
  }

  /**
   * Detect WhatsApp media placeholders / attachments in a message body.
   * Returns null for normal text, or { kind, icon, label, fileName, caption }.
   * kind: image|video|audio|sticker|document|contact|media|deleted|location
   */
  function detectMediaPlaceholder(text) {
    var raw = String(text == null ? '' : text);
    var firstLine = raw.split('\n')[0].trim();
    var rest = raw.split('\n').slice(1).join('\n').trim();

    if (/^(This message was deleted|You deleted this message|تم حذف هذه الرسالة|حذفت هذه الرسالة|هذه الرسالة تم حذفها)\.?$/i.test(firstLine)) {
      return { kind: 'deleted', icon: '🚫', label: 'تم حذف هذه الرسالة', caption: rest };
    }
    if (/^<attached:\s*(.+?)>$/i.test(firstLine)) {
      var fn = firstLine.match(/^<attached:\s*(.+?)>$/i)[1].trim();
      return mediaForFileName(fn, rest);
    }
    var attached = firstLine.match(/^(.+?\.(?:jpe?g|png|gif|webp|mp4|mov|3gp|opus|ogg|mp3|m4a|aac|pdf|docx?|xlsx?|pptx?|vcf|zip))\s*\(file attached\)$/i);
    if (attached) return mediaForFileName(attached[1].trim(), rest);

    if (/^(IMG|VID|PTT|AUD|STK|DOC)-[^\s]+\.(?:jpe?g|png|gif|webp|mp4|mov|opus|ogg|mp3|m4a|pdf|docx?)$/i.test(firstLine)) {
      return mediaForFileName(firstLine, rest);
    }
    if (/^<(Media omitted|الوسائط غير مدرجة)>$/i.test(firstLine) || /^(Media omitted|الوسائط غير مدرجة)$/i.test(firstLine)) {
      return { kind: 'media', icon: '📎', label: 'وسائط غير مدرجة', caption: rest };
    }
    if (/(image|photo) omitted/i.test(firstLine) || /صورة غير مدرجة/.test(firstLine)) {
      return { kind: 'image', icon: '🖼️', label: 'صورة غير مدرجة', caption: rest };
    }
    if (/video omitted/i.test(firstLine) || /فيديو غير مدرج/.test(firstLine)) {
      return { kind: 'video', icon: '🎥', label: 'فيديو غير مدرج', caption: rest };
    }
    if (/(audio|voice message) omitted/i.test(firstLine) || /(رسالة صوتية|صوت) غير مدرج/.test(firstLine)) {
      return { kind: 'audio', icon: '🎤', label: 'رسالة صوتية غير مدرجة', caption: rest };
    }
    if (/sticker omitted/i.test(firstLine) || /ملصق غير مدرج/.test(firstLine)) {
      return { kind: 'sticker', icon: '🏷️', label: 'ملصق غير مدرج', caption: rest };
    }
    if (/document omitted/i.test(firstLine) || /مستند غير مدرج/.test(firstLine)) {
      return { kind: 'document', icon: '📄', label: 'مستند غير مدرج', caption: rest };
    }
    if (/^location:\s*https?:\/\//i.test(firstLine) || /^الموقع:\s*https?:\/\//.test(firstLine)) {
      return { kind: 'location', icon: '📍', label: 'موقع مشارك', caption: raw.trim() };
    }
    return null;
  }

  function mediaForFileName(fileName, caption) {
    var ext = (fileName.split('.').pop() || '').toLowerCase();
    var kind = 'document', icon = '📄', label = fileName;
    if (['jpg', 'jpeg', 'png', 'gif', 'webp'].indexOf(ext) >= 0) {
      kind = fileName.indexOf('STK-') === 0 ? 'sticker' : 'image';
      icon = kind === 'sticker' ? '🏷️' : '🖼️';
    } else if (['mp4', 'mov', '3gp'].indexOf(ext) >= 0) { kind = 'video'; icon = '🎥'; }
    else if (['opus', 'ogg', 'mp3', 'm4a', 'aac'].indexOf(ext) >= 0) { kind = 'audio'; icon = '🎤'; }
    else if (ext === 'vcf') { kind = 'contact'; icon = '👤'; }
    else if (ext === 'pdf') { kind = 'document'; icon = '📕'; }
    return { kind: kind, icon: icon, label: label, fileName: fileName, caption: caption || '' };
  }

  var EMOJI_GRAPHEME_RE = /(\p{Extended_Pictographic}|\p{Regional_Indicator}|[#*0-9]\uFE0F?\u20E3|\u00A9|\u00AE|\u203C|\u2049|\u2122|\u2139)/u;

  function graphemes(str) {
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
      var seg = new Intl.Segmenter('und', { granularity: 'grapheme' });
      return Array.from(seg.segment(str), function (s) { return s.segment; });
    }
    // Fallback: approximate with a unicode-aware split
    return Array.from(str);
  }

  /** Returns 1-3 when the message is only that many emojis, else 0. */
  function getEmojiOnlyCount(text) {
    var t = String(text == null ? '' : text).trim();
    if (!t) return 0;
    var parts = graphemes(t).filter(function (g) { return g.trim() !== ''; });
    if (parts.length === 0 || parts.length > 3) return 0;
    for (var i = 0; i < parts.length; i++) {
      if (!EMOJI_GRAPHEME_RE.test(parts[i])) return 0;
    }
    return parts.length;
  }

  /** "WhatsApp Chat with Ahmed.txt" -> "Ahmed" (the other party). */
  function guessOtherFromFileName(fileName) {
    var name = String(fileName == null ? '' : fileName).replace(/\.(txt|zip|docx|pdf)$/i, '');
    var m = name.match(/WhatsApp Chat with (.+)$/i) || name.match(/محادثة واتساب مع (.+)$/) || name.match(/Chat with (.+)$/i);
    return m ? m[1].trim() : '';
  }

  var api = {
    parseWhatsAppText: parseWhatsAppText,
    detectMediaPlaceholder: detectMediaPlaceholder,
    getEmojiOnlyCount: getEmojiOnlyCount,
    guessOtherFromFileName: guessOtherFromFileName,
    normalizeDigits: normalizeDigits
  };

  root.WAParser = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
