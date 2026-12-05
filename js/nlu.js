/*
 * nlu.js — turns a spoken sentence into a structured command.
 * Pure functions, no DOM: loaded by the browser (window.VT.nlu) and by Node tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./indic.js'));
  else (root.VT = root.VT || {}).nlu = factory(root.VT.indic);
})(typeof self !== 'undefined' ? self : this, function (indic) {
  'use strict';

  var NUMBER_WORDS = {
    a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
    nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30,
    forty: 40, 'forty-five': 45, 'forty five': 45, fifty: 50
  };
  var ORDINALS = {
    first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8,
    ninth: 9, tenth: 10, last: -1
  };
  var WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  var MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  var MONTH_KEYS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  var NUM_WORD_RE = '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)';

  function toNumber(w) {
    if (w == null) return NaN;
    w = String(w).toLowerCase().trim();
    if (/^\d+$/.test(w)) return parseInt(w, 10);
    return Object.prototype.hasOwnProperty.call(NUMBER_WORDS, w) ? NUMBER_WORDS[w] : NaN;
  }

  /* ---------- text cleanup ---------- */

  /*
   * Spoken hours: "eight pm" -> "8 pm", and what the recogniser hears instead of a number
   * when it is said on its own ("at eat" = at 8, "won pm" = 1 pm). Only in a time position,
   * so "a task to eat lunch" keeps its words.
   */
  var HOUR_WORD = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
  var HOUR_SOUND = { eat: 8, ate: 8, ait: 8, won: 1, tree: 3, nain: 9 };
  var HOUR_ALT = Object.keys(HOUR_WORD).concat(Object.keys(HOUR_SOUND)).join('|');
  function hourOf(w) { w = w.toLowerCase(); return HOUR_WORD[w] || HOUR_SOUND[w]; }
  function spokenHours(t) {
    return t
      // "eight pm", "eat o'clock", "eight baje", "eight thirty pm"
      .replace(new RegExp('\\b(' + HOUR_ALT + ')(?:\\s+(thirty|fifteen|forty[- ]five))?\\s*(am|pm|o\'?\\s?clock|baje|bje)\\b', 'gi'), function (m, w, half, suf) {
        var mins = !half ? '' : /thirty/i.test(half) ? ':30' : /fifteen/i.test(half) ? ':15' : ':45';
        return hourOf(w) + mins + ' ' + suf;
      })
      // "at eight", "by eat", "from nine", "till ten" ("to" only for real number words: "9 to five", not "to eat")
      .replace(new RegExp('\\b(at|by|from|till|until|around|about|before|after|not)\\s+(' + HOUR_ALT + ')\\b', 'gi'), function (m, p, w) { return p + ' ' + hourOf(w); })
      .replace(new RegExp('\\b(to)\\s+(' + Object.keys(HOUR_WORD).join('|') + ')(?=\\s*(?:am|pm|$))', 'gi'), function (m, p, w) { return p + ' ' + hourOf(w); })
      // "add not 8" at the end: the recogniser heard "at" as "not" ("not 10 pm, 10 am" stays a correction)
      .replace(/\bnot\s+(\d{1,2}(?::\d{2})?(?:\s*(?:am|pm))?)\s*$/i, 'at $1');
  }

  function clean(text) {
    return spokenHours(String(text == null ? '' : text)
      .replace(/[‘’]/g, "'")
      .replace(/[“”"]/g, '')
      .replace(/\b([ap])\s*\.\s*m\b\.?/gi, function (m, p) { return p.toLowerCase() + 'm'; })
      .replace(/\b(\d{1,2})(am|pm)\b/gi, '$1 $2'))
      .replace(/(^|\s)(?:at\s+)?(\d{1,2})\s*o'?\s?clock\b/gi, '$1at $2')   // "8 o'clock meeting" -> "at 8 meeting"
      .replace(/\bo'?\s?clock\b/gi, '')
      .replace(/\bto-do\b/gi, 'todo')
      .replace(/\bremainders?\b/gi, 'reminder')
      .replace(/\bto do list\b/gi, 'todo list')
      // "end of day", "EOD", "after lunch", "half past 5", "quarter past / to 6"
      .replace(/\b(?:by\s+)?(?:the\s+)?(?:end of (?:the )?day|eod|close of business|cob)\b/gi, 'at 6 pm')
      .replace(/\bafter lunch\b/gi, 'at 2 pm')
      .replace(/\b(?:before lunch|late morning)\b/gi, 'at 11 am')
      .replace(/\bhalf past (\d{1,2})\b/gi, '$1:30')
      .replace(/\bquarter past (\d{1,2})\b/gi, '$1:15')
      .replace(/\bquarter to (\d{1,2})\b/gi, function (m, h) { var n = +h - 1 || 12; return n + ':45'; })
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[.!?,;:।॥]+$/, '')
      .trim();
  }

  var POLITE_PREFIX = /^(?:(?:hey|hi|hello|ok|okay|so|um+|uh+|well|alright|right|now|and|then|also|assistant)[,\s]+)*(?:(?:please|kindly)\s+)?(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?(?:(?:i\s*(?:want|would like|'d like|wanna|need)|want|need)\s+(?:you\s+)?to\s+)?(?:(?:please|just)\s+)?/i;
  var POLITE_SUFFIX = /(?:,?\s+(?:please|for me|thanks|thank you|now))+$/i;

  function stripPolite(t) {
    var out = t.replace(POLITE_PREFIX, '').replace(POLITE_SUFFIX, '').trim();
    return out || t;
  }

  /*
   * Speech engines often mishear short command words ("add" -> "ad", "at", "had";
   * "task" -> "tusk", "desk"). Fix them only at the start of a command, where the
   * intended word is unambiguous.
   */
  var TASK_WORD = '(?:task|tasks|todo|to do|item|reminder|(?:tusk|tusks|desk|tax)(?=\\s+(?:to|for|called|named|about|saying|that)\\b|$))';
  function fixMishears(t) {
    return t
      // Indian-English "add" often comes out as "8", "eight", "it", "aid", "ed", "et", "hit", "yet", "aad"
      .replace(new RegExp('^(?:ad|ads|at|had|and|odd|aid|ed|edd|et|ett|added|adds|hard|8|eight|ate|eat|it|hit|yet|aad|aadd|add)\\s+(?=(?:(?:a|an|another|one more|new|the)\\s+)*' + TASK_WORD + '\\b)', 'i'), 'add ')
      .replace(/^(?:8|eight|it|aid|ed|et)\s+(?=(?:a|an)\s+new\b|new\s+(?:task|todo|reminder)\b)/i, 'add ')
      .replace(/^(?:ad|ads)\b/i, 'add')
      .replace(/^((?:add|create|make|new|insert)\s+(?:(?:a|an|another|new)\s+)*)(?:tusk|tusks|desk|tax|tasks)(?=\s+(?:to|for|called|named|about|saying|that)\b|$)/i, '$1task')
      .replace(/^(?:at|had|and)\s+(?=(?:a|an)\s+new\b)/i, 'add ')
      .replace(/^(?:such|surge|sir|search|searched)\s+for\b/i, 'search for')
      .replace(/^(?:mock|mak|mac|marc)\s+(?=.+\s(?:done|completed?|finished)$)/i, 'mark ');
  }

  function tidy(s) {
    return String(s || '')
      .replace(/\s+/g, ' ')
      .replace(/^[\s,;:\-]+|[\s,;:\-]+$/g, '')
      .trim();
  }

  var EDGE_CONNECTORS = /^(?:at|on|by|for|due|until|before|from|this|next|and|the)\s+|\s+(?:at|on|by|for|due|until|before|from|this|next|and|the|of|to)$/i;
  function stripEdgeConnectors(s) {
    var prev;
    s = tidy(s);
    do { prev = s; s = tidy(s.replace(EDGE_CONNECTORS, ' ')); } while (s !== prev);
    return s;
  }

  function capitalize(s) {
    s = tidy(s);
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  }

  /* ---------- dates & times ---------- */

  function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  function addDays(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function ymd(d) { return { y: d.getFullYear(), m: d.getMonth(), d: d.getDate() }; }

  var PERIODS = {
    morning: { h: 9, pm: false }, afternoon: { h: 14, pm: true }, evening: { h: 18, pm: true },
    night: { h: 20, pm: true }, tonight: { h: 20, pm: true }
  };

  /**
   * Finds date/time phrases in `input`, removes them and returns what is left.
   * Result: { found, date: {y,m,d}|null, time: {h,min}|null, rest }
   */
  function extractEnglish(input, now) {
    now = now || new Date();
    var text = ' ' + String(input || '') + ' ';
    var today = startOfDay(now);
    var date = null, time = null, period = null, meridiem = null, found = false;

    function take(re, fn) {
      var m = text.match(re);
      if (!m) return false;
      if (fn(m) === false) return false;
      text = text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length);
      found = true;
      return true;
    }
    var LEAD = '(?:\\s(?:due|by|on|for|at|until|before|from))*';

    // relative: "in 2 hours", "in a week"
    take(new RegExp(LEAD + '\\sin\\s(\\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty five|forty-five|half an)\\s(minute|min|hour|hr|day|week|month)s?(?=\\s)', 'i'), function (m) {
      var n = m[1].toLowerCase() === 'half an' ? 0.5 : toNumber(m[1]);
      if (isNaN(n)) return false;
      var unit = m[2].toLowerCase();
      if (unit === 'minute' || unit === 'min' || unit === 'hour' || unit === 'hr') {
        var ms = (unit.charAt(0) === 'h' ? 60 : 1) * n * 60000;
        var at = new Date(now.getTime() + ms);
        date = ymd(at); time = { h: at.getHours(), min: at.getMinutes() };
      } else if (unit === 'day') date = ymd(addDays(today, n));
      else if (unit === 'week') date = ymd(addDays(today, 7 * n));
      else { var mo = new Date(today); mo.setMonth(mo.getMonth() + n); date = ymd(mo); }
    });

    if (!date) take(new RegExp(LEAD + '\\s(?:the\\s)?day after (?:tomorrow|tmrw)(?=\\s)', 'i'), function () { date = ymd(addDays(today, 2)); });
    // past days, so the assistant can say "that has already passed"
    if (!date) take(new RegExp(LEAD + '\\s(?:the\\s)?day before yesterday(?=\\s)', 'i'), function () { date = ymd(addDays(today, -2)); });
    if (!date) take(new RegExp(LEAD + '\\s(?:yesterday|yesterdays|ગઈકાલે|ગઈ\\sકાલે|बीते\\sकल|बीता\\sकल)(?:\\s(morning|afternoon|evening|night))?(?=\\s)', 'iu'), function (m) {
      date = ymd(addDays(today, -1)); if (m[1]) period = m[1].toLowerCase();
    });
    if (!date) take(new RegExp(LEAD + '\\s(?:tomorrow|tmrw|tomorow)(?:\\s(morning|afternoon|evening|night))?(?=\\s)', 'i'), function (m) {
      date = ymd(addDays(today, 1)); if (m[1]) period = m[1].toLowerCase();
    });
    if (!date) take(new RegExp(LEAD + '\\stonight(?=\\s)', 'i'), function () { date = ymd(today); period = 'tonight'; });
    if (!date) take(new RegExp(LEAD + '\\s(?:today|this (morning|afternoon|evening))(?=\\s)', 'i'), function (m) {
      date = ymd(today); if (m[1]) period = m[1].toLowerCase();
    });
    if (!date) take(new RegExp(LEAD + '\\snext week(?=\\s)', 'i'), function () { date = ymd(addDays(today, 7)); });
    if (!date) take(new RegExp(LEAD + '\\snext month(?=\\s)', 'i'), function () { var mo = new Date(today); mo.setMonth(mo.getMonth() + 1); date = ymd(mo); });
    if (!date) take(new RegExp(LEAD + '\\s(?:this\\s|the\\s)?weekend(?=\\s)', 'i'), function () {
      var diff = (6 - today.getDay() + 7) % 7; date = ymd(addDays(today, diff));
    });
    if (!date) take(new RegExp(LEAD + '\\s(?:(?:this|next|coming|this coming)\\s)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)s?(?:\\s(morning|afternoon|evening|night))?(?=\\s)', 'i'), function (m) {
      var target = WEEKDAYS.indexOf(m[1].toLowerCase());
      var diff = (target - today.getDay() + 7) % 7 || 7;
      date = ymd(addDays(today, diff)); if (m[2]) period = m[2].toLowerCase();
    });
    function monthDay(monthWord, dayNum, yearNum) {
      var mi = MONTH_KEYS.indexOf(monthWord.toLowerCase().slice(0, 3));
      var day = parseInt(dayNum, 10);
      if (mi < 0 || !(day >= 1 && day <= 31)) return false;
      var y = yearNum ? parseInt(yearNum, 10) : today.getFullYear();
      var cand = new Date(y, mi, day);
      if (!yearNum && cand < today) cand = new Date(y + 1, mi, day);
      date = ymd(cand);
    }
    if (!date) take(new RegExp(LEAD + '\\s(?:the\\s)?(\\d{1,2})(?:st|nd|rd|th)?\\s(?:of\\s)?' + MONTH_RE + '(?:,?\\s(\\d{4}))?(?=\\s)', 'i'), function (m) { return monthDay(m[2], m[1], m[3]); });
    if (!date) take(new RegExp(LEAD + '\\s' + MONTH_RE + '\\s(?:the\\s)?(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s(\\d{4}))?(?=\\s)', 'i'), function (m) { return monthDay(m[1], m[2], m[3]); });
    if (!date) take(new RegExp(LEAD + '\\s(?:the\\s)(\\d{1,2})(?:st|nd|rd|th)(?=\\s)', 'i'), function (m) {
      var day = parseInt(m[1], 10); if (!(day >= 1 && day <= 31)) return false;
      var cand = new Date(today.getFullYear(), today.getMonth(), day);
      if (cand < today) cand = new Date(today.getFullYear(), today.getMonth() + 1, day);
      date = ymd(cand);
    });

    // times
    if (!time) take(new RegExp('(?:\\s(?:at|by|around|before|until|@))?\\s(\\d{1,2})(?::(\\d{2}))?\\s?(am|pm)(?=\\s)', 'i'), function (m) {
      var h = parseInt(m[1], 10), mi = m[2] ? parseInt(m[2], 10) : 0;
      if (h < 1 || h > 12 || mi > 59) return false;
      meridiem = m[3].toLowerCase(); time = { h: h, min: mi };
    });
    if (!time) take(new RegExp('(?:\\s(?:at|by|around|before|until))?\\s(noon|midday|midnight)(?=\\s)', 'i'), function (m) {
      time = m[1].toLowerCase() === 'midnight' ? { h: 0, min: 0 } : { h: 12, min: 0 }; meridiem = 'fixed';
    });
    if (!time) take(new RegExp('(?:\\s(?:at|by|around|before|until))?\\s(\\d{1,2}):(\\d{2})(?=\\s)', 'i'), function (m) {
      var h = parseInt(m[1], 10), mi = parseInt(m[2], 10);
      if (h > 23 || mi > 59) return false;
      time = { h: h, min: mi }; if (h >= 13 || h === 0) meridiem = 'fixed';
    });
    if (!time) take(new RegExp('\\s(?:at|by|around)\\s(\\d{1,2}|' + NUM_WORD_RE + ')(?:\\s(thirty|fifteen|forty five|forty-five))?(?=\\s)(?!\\s(?:minutes?|hours?|days?|weeks?|months?|people|persons?|items?|of|percent|years?)\\b)', 'i'), function (m) {
      var h = toNumber(m[1]); if (isNaN(h) || h < 0 || h > 23) return false;
      time = { h: h, min: m[2] ? toNumber(m[2]) : 0 }; if (h >= 13) meridiem = 'fixed';
    });
    // "in the evening" / "this evening" style period words (only when explicit)
    if (!period) take(new RegExp('\\s(?:in the|this)\\s(morning|afternoon|evening|night)(?=\\s)', 'i'), function (m) { period = m[1].toLowerCase(); });

    if (time && meridiem !== 'fixed') {
      if (meridiem === 'pm' && time.h < 12) time.h += 12;
      else if (meridiem === 'am' && time.h === 12) time.h = 0;
      else if (!meridiem) {
        if (period && PERIODS[period].pm && time.h < 12) time.h += 12;
        else if (!period && time.h >= 1 && time.h <= 6) time.h += 12; // "at 3" -> 3 PM
        if (!period && time.h >= 1 && time.h < 24) time.amb = true;    // no am/pm said: either is possible
      }
    } else if (!time && period) {
      time = { h: PERIODS[period].h, min: 0 };
      if (!date) date = ymd(today);
    }

    return { found: found, date: date, time: time, rest: stripEdgeConnectors(text) };
  }

  /*
   * Time ranges: "10 am to 7 pm", "10:00 a.m. - 7", "10 बजे से 7 बजे तक", "10 થી 7 વાગ્યા સુધી".
   * The start stays in the text for the normal parser; the end is returned separately.
   */
  var RANGE_RES = [
    { re: /(^|\s)(?:from\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:to|till|until|-|–|—)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?=\s|$)/i, suffix: '' },
    { re: /(^|\s)(\d{1,2})(?::(\d{2}))?()\s*(?:बजे\s*)?से\s*(\d{1,2})(?::(\d{2}))?()\s*(?:बजे)?(?:\s*तक)?(?=\s|$)/u, suffix: ' बजे' },
    { re: /(^|\s)(\d{1,2})(?::(\d{2}))?()\s*(?:વાગ્યે|વાગે|વાગ્યા)?\s*થી\s*(\d{1,2})(?::(\d{2}))?()\s*(?:વાગ્યે|વાગ્યા|વાગે)?(?:\s*સુધી)?(?=\s|$)/u, suffix: ' વાગ્યે' }
  ];
  function takeTimeRange(text) {
    for (var i = 0; i < RANGE_RES.length; i++) {
      var r = RANGE_RES[i], m = text.match(r.re);
      if (!m) continue;
      // English needs a clear time ("10 am to 7", "10:00 - 7:00"), "from 9 to 5", or a bare "9 to 5" ending
      // the sentence ("office 9 to 5"); so "add 2 to list" is not a range
      var atEnd = !tidy(text.slice(m.index + m[0].length));
      var clearTime = m[4] || m[7] || m[3] || m[6] || /from\s/i.test(m[0]) || (atEnd && +m[2] <= 12 && +m[5] <= 12);
      if (!r.suffix && !clearTime) continue;
      var h1 = parseInt(m[2], 10), h2 = parseInt(m[5], 10);
      if (h1 > 23 || h2 > 23) continue;
      // start without am/pm: work it out from the end ("9 to 5 pm" -> 9 am, "8 to 11 pm" -> 8 pm)
      var mer = m[4] ? m[4].toLowerCase() : '';
      if (!mer && m[7]) {
        var endPm = m[7].toLowerCase() === 'pm';
        mer = endPm ? (h1 % 12 > h2 % 12 ? 'am' : 'pm') : (h1 % 12 > h2 % 12 ? 'pm' : 'am');
      }
      var start = (r.suffix ? ' ' : ' at ') + m[2] + (m[3] ? ':' + m[3] : '') + (mer ? ' ' + mer : '') + r.suffix + ' ';
      return {
        text: text.slice(0, m.index) + m[1] + start + text.slice(m.index + m[0].length),
        end: { h: h2, min: m[6] ? parseInt(m[6], 10) : 0, mer: m[7] ? m[7].toLowerCase() : null }
      };
    }
    return null;
  }
  // 24-hour end time that comes after the start ("10 am to 7" -> 19:00)
  function endAfter(start, end) {
    if (end.mer) return { h: end.mer === 'pm' ? (end.h % 12) + 12 : end.h % 12, min: end.min };
    if (end.h >= 13) return { h: end.h, min: end.min };
    var a = end.h % 12, b = a + 12, s = start.h * 60 + start.min;
    return a * 60 + end.min > s ? { h: a, min: end.min } : { h: b, min: end.min };
  }

  /** Date/time phrases in English, Hindi or Gujarati (mixed sentences too), with an optional end time. */
  function extractDateTime(input, now) {
    var range = takeTimeRange(clean(input));
    var p = extractDateOnly(range ? range.text : input, now);
    if (range && p.time) p.end = endAfter(p.time, range.end);
    return p;
  }

  function extractDateOnly(input, now) {
    if (!indic.detect(input)) return extractEnglish(input, now);
    var a = indic.extractDateTime(input, now);
    var b = extractEnglish(a.rest, now);
    return {
      found: a.found || b.found, date: a.date || b.date, time: a.time || b.time,
      rest: indic.cleanEdges(b.rest)
    };
  }

  /* ------------------------------------------------------------------ */
  /* repeating tasks                                                     */
  /* ------------------------------------------------------------------ */

  var WEEKDAY_WORDS = [
    ['sunday', 'ravivar', 'raviwar', 'itwar', 'रविवार', 'इतवार', 'રવિવાર', 'રવિવારે'],
    ['monday', 'somvar', 'somwar', 'सोमवार', 'સોમવાર', 'સોમવારે'],
    ['tuesday', 'mangalvar', 'mangalwar', 'मंगलवार', 'મંગળવાર', 'મંગળવારે'],
    ['wednesday', 'budhvar', 'budhwar', 'बुधवार', 'બુધવાર', 'બુધવારે'],
    ['thursday', 'guruvar', 'guruwar', 'गुरुवार', 'ગુરુવાર', 'ગુરુવારે'],
    ['friday', 'shukravar', 'shukrawar', 'शुक्रवार', 'શુક્રવાર', 'શુક્રવારે'],
    ['saturday', 'shanivar', 'shaniwar', 'शनिवार', 'શનિવાર', 'શનિવારે']];
  var B = '(?:^|\\s)', E = '(?=\\s|$)';
  var REPEAT_RULES = [
    { repeat: 'weekdays', re: new RegExp(B + '(?:(?:every|each|on)\\s+)?(?:weekdays?|week\\s+days)|monday\\s+to\\s+friday|mon\\s+to\\s+fri|working\\s+days|office\\s+days|somvar\\s+se\\s+shukravar|सोमवार\\s+से\\s+शुक्रवार|સોમવારથી\\s+શુક્રવાર' + E, 'iu') },
    { repeat: 'daily', re: new RegExp(B + '(?:every\\s*day|everyday|daily|each\\s+day|roz|rozana|roj|roje|har\\s+(?:din|roz)|dar\\s*roj|dararoj|रोज|रोजाना|हर\\s+(?:दिन|रोज)|પ્રતિદિન|દરરોજ|રોજ|રોજે)' + E, 'iu') },
    { repeat: 'weekly', re: new RegExp(B + '(?:every\\s+week|weekly|each\\s+week|once\\s+a\\s+week|har\\s+hafte|हर\\s+हफ्ते|हर\\s+सप्ताह|દર\\s+અઠવાડિયે|dar\\s+athvadiye)' + E, 'iu') },
    { repeat: 'monthly', re: new RegExp(B + '(?:every\\s+month|monthly|each\\s+month|har\\s+mahine|dar\\s+mahine|हर\\s+महीने|દર\\s+મહિને)' + E, 'iu') }
  ];
  var ONCE_RE = /^(?:(?:just|only)\s+)?(?:once|one\s+time|1\s+time)(?:\s+only)?$|^(?:no|nope|no\s+repeat|don'?t\s+repeat|not\s+repeat|no\s+need|single|just\s+today|just\s+this|ek\s*(?:baar|bar)|ekvar|ek\s+var|bas\s+ek\s+baar|nahi|nahin|nhi|na|एक\s+बार|नहीं|ना|એક\s+વાર|ના|નહીં)$/iu;
  var NO_END_RE = /^(?:no\s+end|no\s+limit|forever|always|unlimited|never\s+ends?|keep\s+(?:going|repeating)|until\s+i\s+stop|no|hamesha|humesha|hamesha\s+ke\s+liye|हमेशा|कभी\s+नहीं|kayam|kaym|કાયમ|હંમેશા|ना|नहीं|ના|નહીં|nahi|na)$/iu;
  var UNIT_DAYS = { day: 1, din: 1, dino: 1, दिन: 1, દિવસ: 1, week: 7, hafte: 7, hafta: 7, हफ्ते: 7, हफ्ता: 7, અઠવાડિયા: 7, અઠવાડિયું: 7, month: 30, mahine: 30, mahina: 30, महीने: 30, महीना: 30, મહિના: 30, મહિનો: 30 };
  var COUNT_RE = /(?:^|\s)(?:for\s+(?:the\s+)?(?:next\s+)?)?(\d+|a|an|ek|एक|એક|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty)\s+(days?|weeks?|months?|din|dino|hafte|hafta|mahine|mahina|दिन|हफ्ते|हफ्ता|महीने|महीना|દિવસ|અઠવાડિયા|અઠવાડિયું|મહિના|મહિનો)(?:\s+(?:tak|ke\s+liye|tak\s+ke\s+liye|sudhi|mate|तक|के\s+लिए|સુધી|માટે))?(?=\s|$)/iu;

  // "every month on the 5th", "5th of every month", "har mahine 5 tarikh", "हर महीने 5 तारीख", "દર મહિને 5 તારીખે"
  var MONTH_DAY_RES = [
    /(?:^|\s)(?:every|each)\s+month\s+(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?(?=\s|$)/i,
    /(?:^|\s)(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(?:every|each)\s+month(?=\s|$)/i,
    /(?:^|\s)har\s+mahine\s+(?:ki\s+|ke\s+)?(\d{1,2})(?:\s+(?:tarikh|tareekh|tarik))?(?:\s+ko)?(?=\s|$)/i,
    /(?:^|\s)(\d{1,2})\s+(?:tarikh|tareekh|tarik)\s+(?:ko\s+)?har\s+mahine(?=\s|$)/i,
    /(?:^|\s)हर\s+महीने\s+(?:की\s+)?(\d{1,2})(?:\s+तारीख)?(?:\s+को)?(?=\s|$)/u,
    /(?:^|\s)દર\s+મહિને\s+(\d{1,2})(?:\s+તારીખે|\s+તારીખ)?(?=\s|$)/u
  ];

  // ordinals for "2nd and 4th Saturday", "dusra aur chautha shanivar", "બીજો અને ચોથો શનિવાર"
  var NTH_WORDS = {};
  [[1, 'first 1st pehla pahla pehli pehle पहला पहली पहले પહેલો પહેલા પહેલું પહેલી'],
   [2, 'second 2nd dusra doosra dusri dusre दूसरा दूसरी दूसरे બીજો બીજા બીજું બીજી'],
   [3, 'third 3rd teesra tisra teesri tisre तीसरा तीसरी तीसरे ત્રીજો ત્રીજા ત્રીજું ત્રીજી'],
   [4, 'fourth 4th chautha chauthi chauthe चौथा चौथी चौथे ચોથો ચોથા ચોથું ચોથી'],
   [5, 'fifth 5th paanchva panchva पांचवा पांचवां पांचवीं પાંચમો પાંચમા'],
   [-1, 'last aakhri akhri aakhiri आखिरी अंतिम છેલ્લો છેલ્લા છેલ્લું છેલ્લી']].forEach(function (p) {
    p[1].split(' ').forEach(function (w) { NTH_WORDS[w] = p[0]; });
  });
  var MONTH_TAIL = /^(?:of|every|each|the|month|months|monthly|in|a|har|mahine|mahina|ka|ki|ke|हर|महीने|का|की|के|દર|મહિને|મહિનાનો|મહિનાના|નો|ના)$/i;

  function nthRun(t) {
    var words = tidy(t).split(' ');
    var dayOf = function (w) {
      w = String(w || '').toLowerCase().replace(/[,.]$/, '');
      for (var i = 0; i < WEEKDAY_WORDS.length; i++) {
        if (WEEKDAY_WORDS[i].indexOf(w) >= 0 || (/s$/.test(w) && WEEKDAY_WORDS[i].indexOf(w.slice(0, -1)) >= 0)) return i;
        if (/^[a-z]{3,4}$/.test(w) && WEEKDAY_WORDS[i][0].indexOf(w) === 0) return i;
      }
      return -1;
    };
    // plain numbers count too when a weekday follows: "second and four Saturday", "2 and 4 Saturday"
    var PLAIN_NTH = { one: 1, two: 2, three: 3, four: 4, five: 5, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5 };
    var nthOf = function (w) {
      var k = fixOrdinal(String(w || '').toLowerCase().replace(/[,.]$/, ''));
      return NTH_WORDS[k] || PLAIN_NTH[k] || 0;
    };
    var CONN = /^(?:and|aur|और|અને|ane|&|,)$/i;
    for (var i = 0; i < words.length; i++) {
      if (!nthOf(words[i])) continue;
      var j = i, nths = [];
      while (j < words.length) {
        var n = nthOf(words[j]);
        if (n) { if (nths.indexOf(n) < 0) nths.push(n); j++; continue; }
        if (CONN.test(words[j]) && j + 1 < words.length && nthOf(words[j + 1])) { j++; continue; }
        break;
      }
      var day = dayOf(words[j]);
      if (day < 0) { i = j; continue; }
      var start = i, end = j + 1;
      while (start > 0 && (MONTH_TAIL.test(words[start - 1]) || /^(?:on|every|each)$/i.test(words[start - 1]))) start--;
      while (end < words.length && MONTH_TAIL.test(words[end])) end++;
      return { nth: nths, day: day, rest: words.slice(0, start).concat(words.slice(end)).join(' ') };
    }
    return null;
  }

  function normRepeatText(text) {
    var t = clean(text);
    return indic.detect(t) ? indic.normalize(t) : t; // English keeps its capitals ("Call John every day")
  }

  /**
   * Finds "every day", "weekdays", "every Monday", "roz", "દરરોજ", "for 30 days", "10 din tak".
   * needFor: in a task sentence a bare "30 days" is not a duration, only "for 30 days" / "30 din tak".
   * Returns { repeat, weekday, days, rest }.
   */
  function extractRepeat(text, needFor) {
    var t = ' ' + normRepeatText(text) + ' ';
    var out = { repeat: null, weekday: null, weekdays: null, days: null, nth: null, monthDay: null };
    var m, nth = nthRun(t), run = null;
    for (var k = 0; k < MONTH_DAY_RES.length && !out.repeat && !nth; k++) {
      m = t.match(MONTH_DAY_RES[k]);
      var md = m && parseInt(m[1], 10);
      if (md >= 1 && md <= 31) { out.repeat = 'monthly'; out.monthDay = md; t = t.replace(m[0], ' '); }
    }
    if (nth) {
      // "2nd and 4th Saturday" -> those Saturdays of every month
      out.repeat = 'nth';
      out.nth = nth.nth.sort(function (a, b) { return (a < 0 ? 9 : a) - (b < 0 ? 9 : b); });
      out.weekday = nth.day;
      out.weekdays = [nth.day];
      t = ' ' + nth.rest + ' ';
    } else if (!out.repeat) run = weekdayRun(t);
    if (out.repeat) { /* already found */ } else if (run) {
      // one day -> weekly on that day; several -> on those days
      out.repeat = run.days.length === 1 ? 'weekly' : 'days';
      out.weekday = run.days[0];
      out.weekdays = run.days;
      t = ' ' + run.rest + ' ';
    } else {
      for (var i = 0; i < REPEAT_RULES.length; i++) {
        m = t.match(REPEAT_RULES[i].re);
        if (m) { out.repeat = REPEAT_RULES[i].repeat; t = t.replace(m[0], ' '); break; }
      }
    }
    m = t.match(COUNT_RE);
    if (m && (!needFor || /(?:^|\s)for\s|tak|liye|sudhi|mate|तक|लिए|સુધી|માટે/iu.test(m[0]))) {
      var n = /^(?:ek|एक|એક)$/i.test(m[1]) ? 1 : toNumber(m[1]); // "for a month", "ek mahina"
      var unit = m[2].toLowerCase().replace(/s$/, '');
      if (n > 0 && UNIT_DAYS[unit]) { out.days = n * UNIT_DAYS[unit]; t = t.replace(m[0], ' '); }
    }
    out.rest = tidy(t);
    return out;
  }

  /**
   * "every Sunday", "Mondays", "Monday and Sunday", "every mon, wed and fri", "हर सोमवार और रविवार",
   * "દર સોમવારે અને ગુરુવારે". One day without "every" ("on Monday") is a one-off date, not a repeat.
   */
  function weekdayRun(t) {
    var words = tidy(t).split(' ');
    var dayOf = function (w) {
      w = String(w || '').toLowerCase().replace(/[,.]$/, '');
      for (var i = 0; i < WEEKDAY_WORDS.length; i++) {
        if (WEEKDAY_WORDS[i].indexOf(w) >= 0 || (/s$/.test(w) && WEEKDAY_WORDS[i].indexOf(w.slice(0, -1)) >= 0)) return i;
        if (w.length >= 3 && /^[a-z]+$/.test(w) && WEEKDAY_WORDS[i][0].indexOf(w) === 0 && w.length <= 4) return i; // mon, wed, thurs
      }
      return -1;
    };
    var CONN = /^(?:and|aur|और|અને|ane|or|&|,|ko|को|ne|ને)$/i;
    var PRE = /^(?:every|each|har|हर|દર|dar|all)$/i;
    for (var i = 0; i < words.length; i++) {
      if (dayOf(words[i]) < 0) continue;
      var j = i, days = [];
      while (j < words.length) {
        var d = dayOf(words[j]);
        if (d >= 0) { if (days.indexOf(d) < 0) days.push(d); j++; continue; }
        if (CONN.test(words[j]) && j + 1 < words.length && dayOf(words[j + 1]) >= 0) { j++; continue; }
        break;
      }
      var prefix = i > 0 && PRE.test(words[i - 1]);
      var plural = /^[a-z]+days$/i.test(words[i]);
      if (prefix || plural || days.length >= 2) {
        var start = prefix ? i - 1 : i;
        if (start > 0 && /^on$/i.test(words[start - 1])) start--; // "on mondays"
        return { days: days.sort(), rest: words.slice(0, start).concat(words.slice(j)).join(' ') };
      }
      i = j;
    }
    return null;
  }

  function isOnce(text) { return ONCE_RE.test(tidy(normRepeatText(text))); }
  function isNoEnd(text) { return NO_END_RE.test(tidy(normRepeatText(text))); }

  /** Next date for a repeating task, strictly after `after` (a day). Keeps the time of day. */
  /** Is `d` the nth (1..5, or -1 = last) weekday of its month? */
  function isNthWeekday(d, nths, weekday) {
    if (d.getDay() !== weekday) return false;
    var n = Math.floor((d.getDate() - 1) / 7) + 1;
    var nextWeek = new Date(d); nextWeek.setDate(d.getDate() + 7);
    var last = nextWeek.getMonth() !== d.getMonth();
    return nths.indexOf(n) >= 0 || (last && nths.indexOf(-1) >= 0);
  }

  /** Same day of the month `monthsAhead` later; the 31st becomes the 30th/28th in short months. */
  function addMonthsKeepDay(d, monthsAhead, day) {
    var x = new Date(d.getFullYear(), d.getMonth() + monthsAhead, 1, d.getHours(), d.getMinutes());
    var lastDay = new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate();
    x.setDate(Math.min(day || d.getDate(), lastDay));
    return x;
  }

  /**
   * Next date for a repeating task, strictly after `after` (a day). Keeps the time of day.
   * opts: { nth: [2, 4], monthDay: 5 } for the monthly kinds.
   */
  /** Is d one of the chosen dates of the month? A date the month doesn't have (31st in April, 30th in
   *  February) falls on that month's last day instead of being skipped. */
  function isMonthDayHit(d, days) {
    var date = d.getDate(), last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    if (days.indexOf(date) >= 0) return true;
    return date === last && days.some(function (n) { return n > last; });
  }

  function nextOccurrence(dueIso, repeat, after, repeatDays, opts) {
    opts = opts || {};
    var d = new Date(dueIso);
    var limit = startOfDay(after || new Date());
    var guard = 0;
    do {
      if (repeat === 'daily') d.setDate(d.getDate() + 1);
      else if (repeat === 'days' && repeatDays && repeatDays.length) {
        do { d.setDate(d.getDate() + 1); } while (repeatDays.indexOf(d.getDay()) < 0);
      }
      else if (repeat === 'nth' && opts.nth && repeatDays && repeatDays.length) {
        do { d.setDate(d.getDate() + 1); } while (!isNthWeekday(d, opts.nth, repeatDays[0]));
      }
      else if (repeat === 'weekdays') { do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6); }
      else if (repeat === 'dates' && repeatDays && repeatDays.length) {
        // only on chosen dates ("2026-12-07", "2026-12-09"…): the next one after d
        var key = d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
        var nxt = repeatDays.slice().sort().filter(function (k) { return k > key; })[0];
        if (!nxt) return null;
        var pz = nxt.split('-');
        d = new Date(+pz[0], +pz[1] - 1, +pz[2], d.getHours(), d.getMinutes());
      }
      else if (repeat === 'weekly') d.setDate(d.getDate() + 7);
      else if (repeat === 'monthly') d = addMonthsKeepDay(d, 1, opts.monthDay);
      else if (repeat === 'yearly') d = addMonthsKeepDay(d, 12, d.getDate());
      else if (repeat === 'monthdays' && repeatDays && repeatDays.length) {
        // chosen dates of every month (1st, 15th…); a 31st is skipped in shorter months
        var g2 = 0;
        do { d.setDate(d.getDate() + 1); } while (!isMonthDayHit(d, repeatDays) && ++g2 < 400);
      }
      else return null;
    } while (startOfDay(d) <= limit && ++guard < 400);
    return d;
  }

  /* ------------------------------------------------------------------ */
  /* schedules said in one go:                                           */
  /*   "on 5th, 7th and 12th December" / "on December 5, 7 and 12"       */
  /*   "from 1st to 10th January" / "from Jan 1 to Jan 10"               */
  /*   "until the end of the month", "this week only", "for this month"  */
  /*   "every year", "yearly", "annually", "har saal"                    */
  /* ------------------------------------------------------------------ */
  var SCH_MON = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  var SCH_D = '(\\d{1,2})(?:st|nd|rd|th)?';
  var SCH_SEP = '(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+|\\s*&\\s*|\\s+)';
  var SCH_TO = '\\s*(?:to|till|until|upto|up\\s+to|through|-|–)\\s*';
  function schMonth(s) { return ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(s.slice(0, 3).toLowerCase()); }
  function schIso(d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function schDate(mon, day, now) {
    // this year, or next year if that day has already gone
    var d = new Date(now.getFullYear(), mon, day);
    if (d.getMonth() !== mon) return null;
    if (d < startOfDay(now)) d = new Date(now.getFullYear() + 1, mon, day);
    return d;
  }
  var SCH_MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  function extractSchedule(text, now) {
    now = now || new Date();
    var t = ' ' + String(text || '') + ' ', out = {}, m, re;
    // a range: "from 1st to 10th January", "1 to 10 jan", "from January 1 to January 10", "from 1 jan to 10 jan", "between … and …"
    var RANGES = [
      new RegExp('\\s(?:from\\s+|between\\s+)?(?:the\\s+)?' + SCH_D + '(?:\\s+' + SCH_MON + ')?(?:' + SCH_TO + '|\\s+and\\s+)(?:the\\s+)?' + SCH_D + '\\s+(?:of\\s+)?' + SCH_MON + '(?=\\s)', 'i'),
      new RegExp('\\s(?:from\\s+|between\\s+)?' + SCH_MON + '\\s+' + SCH_D + '(?:' + SCH_TO + '|\\s+and\\s+)(?:' + SCH_MON + '\\s+)?' + SCH_D + '(?=\\s)', 'i')
    ];
    for (var k = 0; k < RANGES.length && !out.range; k++) {
      m = t.match(RANGES[k]);
      if (!m) continue;
      if (/\sand\s/i.test(m[0]) && !/^\s*between\s/i.test(m[0])) continue;   // "5th, 7th and 12th" is a list; "between 5 and 10" a range
      var m1, d1, m2, d2;
      if (k === 0) { d1 = +m[1]; m1 = schMonth(m[2] || m[4]); d2 = +m[3]; m2 = schMonth(m[4]); }
      else { m1 = schMonth(m[1]); d1 = +m[2]; m2 = m[3] ? schMonth(m[3]) : m1; d2 = +m[4]; }
      var a = schDate(m1, d1, now), b = a && new Date(a.getFullYear() + (m2 < m1 ? 1 : 0), m2, d2);
      if (a && b && b > a && (b - a) / 864e5 <= 366) {
        out.range = { from: schIso(a), to: schIso(b) };
        t = t.replace(m[0], ' on ' + SCH_MONTH_NAMES[a.getMonth()] + ' ' + a.getDate() + ' ');
      }
    }
    // several dates: "on 5th 7th and 12th December", "on December 5, 7 and 12"
    if (!out.range) {
      var LISTS = [
        new RegExp('\\s(?:on\\s+)?(?:the\\s+)?(' + SCH_D.replace('(\\d{1,2})', '\\d{1,2}') + '(?:' + SCH_SEP + '(?:the\\s+)?' + SCH_D.replace('(\\d{1,2})', '\\d{1,2}') + ')+)\\s+(?:of\\s+)?' + SCH_MON + '(?=\\s)', 'i'),
        new RegExp('\\s(?:on\\s+)?' + SCH_MON + '\\s+(' + SCH_D.replace('(\\d{1,2})', '\\d{1,2}') + '(?:' + SCH_SEP + SCH_D.replace('(\\d{1,2})', '\\d{1,2}') + ')+)(?=\\s)', 'i')
      ];
      for (k = 0; k < LISTS.length && !out.dates; k++) {
        m = t.match(LISTS[k]);
        if (!m) continue;
        var mon = schMonth(k === 0 ? m[2] : m[1]), nums = (k === 0 ? m[1] : m[2]).match(/\d{1,2}/g).map(Number);
        // "at 7" after the list is a time, not a date: the list must not end in a clock word
        var list = nums.map(function (n) { return schDate(mon, n, now); }).filter(Boolean)
          .map(schIso).filter(function (x, i, arr) { return arr.indexOf(x) === i; }).sort();
        if (list.length >= 2) {
          out.dates = list;
          var first = new Date(list[0] + 'T00:00');
          t = t.replace(m[0], ' on ' + SCH_MONTH_NAMES[first.getMonth()] + ' ' + first.getDate() + ' ');
        }
      }
    }
    // how long: "until the end of the month", "till month end", "this week only", "for this month", "rest of the week"
    var repeating = /\b(?:every|each|daily|weekdays?|weekly|monthly|roz|rozana|har|dar|daroj)\b/i.test(t);
    re = /\s(?:(?:until|till|til|upto|up\s+to|to)\s+(?:the\s+)?end\s+of\s+(?:this\s+|the\s+)?(week|month|year)|(?:until|till|til)\s+(?:the\s+)?(week|month|year)\s*end|(?:for\s+)?(?:the\s+)?rest\s+of\s+(?:this|the)\s+(week|month|year)|(?:for\s+)?this\s+(week|month|year)\s+only|only\s+(?:for\s+)?this\s+(week|month|year)|for\s+(?:this|the)\s+(?:whole\s+|entire\s+|full\s+)?(week|month|year))(?=\s)/i;
    m = t.match(re);
    if (!m && repeating) m = t.match(/\s()this\s+(week|month|year)(?=\s)/i);
    if (m) {
      var unit = (m[1] || m[2] || m[3] || m[4] || m[5] || m[6] || '').toLowerCase();
      if (unit === 'week' || unit === 'month' || unit === 'year') { out.until = unit; t = t.replace(m[0], ' '); }
    }
    // dates of every month: "every month on the 1st and 15th", "on the 1st, 10th and 20th of every month"
    var DLIST = '(\\d{1,2}(?:st|nd|rd|th)?(?:' + SCH_SEP + '(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)?)+)';
    var MD_RES = [
      new RegExp('\\s(?:every|each)\\s+month\\s+on\\s+(?:the\\s+)?' + DLIST + '(?=\\s)', 'i'),
      new RegExp('\\s(?:on\\s+)?(?:the\\s+)?' + DLIST + '\\s+(?:of\\s+)?(?:every|each)\\s+month(?=\\s)', 'i'),
      new RegExp('\\s(?:on\\s+)?(?:the\\s+)?' + DLIST + '\\s+monthly(?=\\s)', 'i')
    ];
    for (k = 0; k < MD_RES.length && !out.monthDays; k++) {
      m = t.match(MD_RES[k]);
      if (!m) continue;
      var mds = m[1].match(/\d{1,2}/g).map(Number).filter(function (n, i, a) { return n >= 1 && n <= 31 && a.indexOf(n) === i; }).sort(function (a, b) { return a - b; });
      if (mds.length >= 2) { out.monthDays = mds; t = t.replace(m[0], ' '); }
    }
    // every year
    m = t.match(/\s(?:every\s+year|each\s+year|yearly|annually|once\s+a\s+year|every\s+birthday|har\s+saal|har\s+sal|dar\s+varshe|हर\s+साल|દર\s+વર્ષે)(?=\s)/i);
    if (m) { out.yearly = true; t = t.replace(m[0], ' '); }
    if (!out.range && !out.dates && !out.until && !out.yearly && !out.monthDays) return null;
    out.rest = t.replace(/\s+/g, ' ').trim();
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* holidays: "add holiday on this task on 25 December", "no office    */
  /* tomorrow", "kal chhutti hai", "skip gym on friday", "कल छुट्टी है"  */
  /* ------------------------------------------------------------------ */

  var HOLIDAY_RE = /(?:^|\s)(?:holidays?|vacation|leave|day\s+off|off\s+day|chhutti|chutti|chhuti|chuti|chhuttee|छुट्टी|छुटी|अवकाश|रजा|રજા|છુટ્ટી|છુટ્ટીનો)(?=\s|$)/i;
  var HOLIDAY_FILL = /(?:^|\s)(?:as|christmas|xmas|diwali|holi|eid|navratri|festival|public|national|bank|new\s+year|from|between|till|until|add|mark|set|put|make|give|take|keep|on|for|to|from|of|in|at|task|tasks|is|be|will|have|has|a|an|the|my|i|me|we|there|it's|its|hai|he|ko|pe|par|ka|ki|ke|mein|wala|wali|che|chhe|thi|ma|maa|nu|na|ne|day|holidays?|vacation|leave|off|chhutti|chutti|chhuti|chuti|chhuttee|please|है|को|पर|का|की|के|में|वाला|छुट्टी|छुटी|अवकाश|रजा|છે|માં|નો|ના|ને|પર|રજા|છુટ્ટી|છુટ્ટીનો)(?=\s|$)/gi;
  var HOLIDAY_PRONOUN = /(?:^|\s)(?:this|that|it|isko|ise|iss|aa|aane|isme|इसे|इस|इसको|इसमें|આ|આને|તે)(?=\s|$)/i;

  /*
   * Regular days off: "Sunday off", "Sunday ko chhutti", "weekends off",
   * "Sunday aur dusre aur chauthe Saturday ko chhutti", "हर रविवार छुट्टी", "દર રવિવારે રજા".
   * "this / next Sunday off" is a one-time holiday instead (parseHoliday).
   */
  var OFF_WORD = /(?:^|\s)(?:holidays?|vacation|leave|off|day\s+off|off\s+day|chhutti|chutti|chhuti|chuti|chhuttee|band|छुट्टी|छुटी|अवकाश|रजा|बंद|રજા|છુટ્ટી|બંધ)(?=\s|$)/i;
  var ONE_TIME = /^(?:this|next|coming|agle|agla|agli|is|iss|aane|अगले|अगला|इस|आने|આ|આવતા|આવતી|આવતો)$/i;
  var OFF_FILL = /(?:^|\s)(?:yes|yeah|yep|haan|han|ha|ji|ok|okay|aur|and|or|&|ko|every|each|har|all|sab|sare|saare|fir|phir|then|also|nahin|nahi|no|sorry|weekly|week|on|the|is|are|be|will|hai|hain|rahega|rahegi|rahe|hoga|dar|ane|ne|ma|maa|par|pe|se|a|an|my|for|to|in|of|holidays?|vacation|leave|off|day|chhutti|chutti|chhuti|chuti|chhuttee|band|और|को|हर|है|हैं|पर|छुट्टी|छुटी|अवकाश|रजा|बंद|દર|અને|છે|પર|રજા|છુટ્ટી|બંધ|ને|એ)(?=\s|$)/gi;

  function weekdayIndex(w) {
    w = String(w || '').toLowerCase().replace(/[,.]$/, '');
    for (var i = 0; i < WEEKDAY_WORDS.length; i++) {
      if (WEEKDAY_WORDS[i].indexOf(w) >= 0) return i;
      if (/s$/.test(w) && WEEKDAY_WORDS[i].indexOf(w.slice(0, -1)) >= 0) return i;          // "sundays"
      if (/[ેએ]$/.test(w) && WEEKDAY_WORDS[i].indexOf(w.slice(0, -1)) >= 0) return i;      // "રવિવારે"
    }
    return -1;
  }

  /** { days: [0], nth: [{ n: [2, 4], wd: 6 }], target, pronoun } or null */
  function parseOffRule(text) {
    var t = clean(text);
    t = ' ' + (indic.detect(t) ? indic.normalize(t) : t.toLowerCase().replace(/[,.!?]/g, ' ')) + ' ';
    if (!OFF_WORD.test(t)) return null;
    var nth = [], days = [], oneTime = false, rest = t, nr;
    while ((nr = nthRun(rest))) { nth.push({ n: nr.nth, wd: nr.day }); rest = ' ' + nr.rest + ' '; }
    if (/(?:^|\s)weekends?(?=\s|$)/.test(rest)) { days.push(0, 6); rest = rest.replace(/(?:^|\s)weekends?(?=\s|$)/g, ' '); }
    var words = tidy(rest).split(' '), keep = [];
    words.forEach(function (w, i) {
      var d = weekdayIndex(w);
      if (d < 0) { keep.push(w); return; }
      if (i > 0 && ONE_TIME.test(words[i - 1])) oneTime = true;
      if (days.indexOf(d) < 0) days.push(d);
    });
    if (oneTime || (!days.length && !nth.length)) return null;
    var pronoun = HOLIDAY_PRONOUN.test(' ' + keep.join(' ') + ' ');
    var leftover = (' ' + keep.join(' ') + ' ').replace(HOLIDAY_PRONOUN, ' '), prev;
    do { prev = leftover; leftover = leftover.replace(OFF_FILL, ' ').replace(HOLIDAY_FILL, ' '); } while (leftover !== prev);
    leftover = tidy(leftover);
    return { intent: 'offRule', days: days.sort(), nth: nth, target: leftover || null, pronoun: pronoun && !leftover };
  }

  /** { intent: 'holiday', target, pronoun, parsed } or null */
  function parseHoliday(text, now) {
    var t = tidy(String(text || '').toLowerCase().replace(/[.,!?]/g, ' '));
    if (/^(?:add|create|new|remind me)\s+(?:a\s+|new\s+)?(?:task|todo|reminder)\s+(?:to|for|called|about)\b/.test(t)) return null; // "add a task to apply for leave"
    var skip = t.match(/^(?:skip|no|cancel)\s+(.+)$/);
    var isHoliday = HOLIDAY_RE.test(' ' + t + ' ');
    // "next sunday off": "off" counts only together with a day ("turn off the light" is not a holiday)
    if (!isHoliday && /(?:^|\s)off(?=\s|$)/.test(' ' + t + ' ')) { var od = extractAnyDate(t, now); if (od.found && od.date) isHoliday = true; }
    if (!isHoliday && !skip) return null;
    var body = isHoliday ? t : skip[1];
    // several days at once: "25 to 31 december", "25, 26 and 27 dec", "from dec 25 to jan 1"
    var many = null, sch = extractSchedule(body, now);
    if (sch && (sch.range || sch.dates)) {
      if (sch.dates) many = sch.dates.slice();
      else {
        many = [];
        for (var c0 = new Date(sch.range.from + 'T00:00'), e0 = new Date(sch.range.to + 'T00:00'); c0 <= e0 && many.length < 92; c0.setDate(c0.getDate() + 1)) many.push(c0.getFullYear() + '-' + ('0' + (c0.getMonth() + 1)).slice(-2) + '-' + ('0' + c0.getDate()).slice(-2));
      }
      body = tidy(sch.rest.toLowerCase());
    }
    var pd = extractAnyDate(body, now);
    if (!isHoliday && !(pd.found && pd.date)) return null;  // "no thanks" is not a holiday
    var pronoun = HOLIDAY_PRONOUN.test(' ' + body + ' ');
    // what is left after the date, the holiday words and small words is the task name
    var rest = ' ' + (pd.found ? String(pd.rest || '') : body) + ' ';
    rest = rest.replace(HOLIDAY_PRONOUN, ' ');
    var prev;
    do { prev = rest; rest = rest.replace(HOLIDAY_FILL, ' '); } while (rest !== prev);
    rest = tidy(rest);
    if (!isHoliday && !rest) return null;
    return { intent: 'holiday', target: rest || null, pronoun: pronoun && !rest, parsed: pd, days: many && many.length > 1 ? many : null };
  }

  /*
   * Corrections: "no, 10 am to 7 pm", "sorry I meant 9 am", "not 10 pm, 10 am", "actually 8",
   * "10 pm… sorry 7 pm", "nahi nahi 9 baje", "matlab 9 baje", "ના, 9 વાગ્યે".
   * Returns the part after the last correction word, which is what the user really means.
   */
  var CORRECTION_RE = /(?:^|\s)(?:no+|nope|sorry|oops|i mean|i meant|i said|actually|correction|wait|rather|instead|make it|change it to|not that|matlab|nahi nahi|nahin nahin|nahi|nahin|galti se|galti|maaf karna|ना|नहीं|मतलब|गलती से|ના|નહીં|એટલે|ભૂલથી)(?:\s*,)?(?=\s|$)/gi;
  function correctionTail(text) {
    // "not 10 pm, 10 am" -> drop the wrong part
    var t = ' ' + clean(text).replace(/,/g, ' , ') + ' ';
    t = t.replace(/(?:^|\s)not\s+(?:at\s+)?\d{1,2}(?::\d{2})?(?:\s*(?:am|pm))?(?:\s+to\s+\d{1,2}(?::\d{2})?(?:\s*(?:am|pm))?)?\s*,?/gi, ' , ');
    var re = new RegExp(CORRECTION_RE.source, 'gi'), m, last = -1, any = false;
    while ((m = re.exec(t))) { last = m.index + m[0].length; any = true; }
    var dropped = /,/.test(t) && /(?:^|\s)not\s/i.test(clean(text));
    if (!any && !dropped) return { text: tidy(clean(text)), corrected: false };
    var tail = tidy((last >= 0 ? t.slice(last) : t).replace(/^[\s,]+/, '').replace(/,/g, ' '));
    return { text: tail, corrected: !!tail };
  }

  /*
   * Schedule questions: "what tasks today?", "what's at 5 pm?", "what do I have tomorrow?",
   * "am I free at 3?", "kal kya hai?", "आज के टास्क", "આજે શું છે?". Needs a day or a time.
   */
  var AGENDA_ASK = /(?:^|\s)(?:what|what's|whats|which|any|anything|do\s+i\s+have|show|list|tell|read|agenda|schedule|plan|plans|free|busy|tasks?|todos?|kaam|kya|kaun|koi|kuch|शु|શું|કયા|કંઈ|क्या|कौन|कोई|कुछ|बताओ|दिखाओ|બતાવો|टास्क|काम|ટાસ્ક|કામ)(?=\s|$)/i;
  var AGENDA_FILL = /(?:^|\s)(?:what|what's|whats|which|any|anything|do|i|have|got|is|are|there|on|at|for|from|my|the|tasks?|todos?|things?|plans?|schedule|agenda|show|me|list|tell|read|due|happening|going|planned|scheduled|so|far|to|am|be|will|free|busy|kya|kaun|kon|se|hai|hain|mera|mere|meri|koi|kaam|kam|task|kuch|ke|ka|ki|liye|bata|batao|dikhao|शु|શું|છે|કયા|મારા|કોઈ|કંઈ|કામ|ટાસ્ક|બતાવો|ના|નું|ની|क्या|कौन|से|है|हैं|मेरा|मेरे|मेरी|कोई|कुछ|काम|टास्क|के|का|की|लिए|बताओ|दिखाओ)(?=\s|$)/gi;
  var NOT_AGENDA = /^(?:add|create|new|make|delete|remove|cancel|mark|complete|finish|change|update|edit|move|rename|set|search|find|remind|skip|no)\b/i;

  function parseAgenda(text, now) {
    var t = tidy(clean(text).replace(/\b(today|tomorrow|yesterday)'s\b/gi, '$1'));
    if (NOT_AGENDA.test(t) || !AGENDA_ASK.test(' ' + t.toLowerCase() + ' ')) return null;
    var pd = extractAnyDate(t, now);
    if (!pd.found) return null;
    var rest = ' ' + String(pd.rest || '').toLowerCase() + ' ', prev;
    do { prev = rest; rest = rest.replace(AGENDA_FILL, ' '); } while (rest !== prev);
    if (tidy(rest.replace(/[?.,!]/g, ''))) return null;      // other words: a different command
    return { intent: 'agenda', parsed: pd, free: /(?:^|\s)(?:free|busy)(?=\s|$)/i.test(t) };
  }

  /** The sentence as understood, for display: "ad task work" -> "Add task work", "8 task" -> "Add task", "at eat" -> "at 8". */
  function understoodText(raw) {
    var t = clean(raw);
    if (!indic.detect(t)) t = fixMishears(accentFix(t));
    t = tidy(t);
    return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
  }

  /**
   * A task said the way people say it, with no command word: "gym at 7 am", "7 pm meeting",
   * "call mom tomorrow at 5", "kal 7 baje gym", "कल 7 बजे जिम", "આવતીકાલે 7 વાગ્યે જીમ".
   */
  function draftFromPhrase(text, now) {
    var t = clean(text), dr;
    if (indic.detect(t)) dr = indic.buildDraft(t, now, extractDateTime);
    else if (indic.isHinglish(t)) {
      var dev = indic.romanToDev(t), gu = indic.looksGujarati(dev);
      dr = indic.buildDraft(gu ? indic.devToGuj(dev) : dev, now, extractDateTime, gu ? 'gu' : 'hi');
      dr.title = indic.devToRoman(dr.title, t, true);
    } else dr = buildDraft(stripPolite(t), now);
    if (extractGoal(t, now)) return applyGoal(dr, t, now);
    if (dr.parsed && dr.parsed.date && deadlineOf(t)) {
      dr.deadline = deadlineOf(t);
      dr.title = capitalize(tidy(String(dr.title || '').replace(/(?:^|\s)(?:(?:se|say|thi|से|થી)\s+)?(?:pehle|pahle|pehele|pehla|pahela|पहले|પહેલાં|પહેલા|before|by)$/i, '')));
    }
    return dr;
  }

  /** Date/time in any form the recognisers produce, including Hinglish in English letters ("kal shaam 5 baje"). */
  function extractAnyDate(text, now) {
    var t = accentFix(clean(text));
    // an answer that is just an hour: "8", "eight", "8:30", "eat" -> at 8
    var bare = t.toLowerCase().match(new RegExp('^(?:at\\s+)?(\\d{1,2}(?::\\d{2})?|' + HOUR_ALT + ')$'));
    if (bare) t = 'at ' + (hourOf(bare[1]) || bare[1]);
    if (!indic.detect(t) && indic.isHinglish(t)) return extractDateTime(indic.romanToDev(t), now);
    var p = extractDateTime(t, now);
    if (!p.found && !indic.detect(t)) {
      var dev = indic.romanToDev(t); // "7 baje", "subah 9"
      if (indic.detect(dev)) p = extractDateTime(dev, now);
    }
    return p;
  }

  /** Converts a parse result to {due, dueHasTime}, merging with an existing task's due date. */
  function resolveDue(p, now, existing) {
    if (!p || !p.found || (!p.date && !p.time)) return null;
    now = now || new Date();
    var base = null, hasTime = !!p.time;
    var ex = existing && existing.due ? new Date(existing.due) : null;
    if (p.date) base = new Date(p.date.y, p.date.m, p.date.d);
    else if (ex) base = startOfDay(ex);
    if (p.time) {
      // "at 8" with no am/pm and no day, at 10:30 AM: the next 8 o'clock is 8 PM today, not 8 AM tomorrow
      if (p.time.amb && !p.date && p.time.h < 12 && !p.end) {
        var amToday = startOfDay(now); amToday.setHours(p.time.h, p.time.min, 0, 0);
        var pmToday = new Date(amToday); pmToday.setHours(p.time.h + 12);
        var exDay = ex ? startOfDay(ex).getTime() : startOfDay(now).getTime();
        if (exDay === startOfDay(now).getTime() && amToday <= now && pmToday > now) p = Object.assign({}, p, { time: { h: p.time.h + 12, min: p.time.min } });
      }
      if (!base) {
        base = startOfDay(now);
        var cand = new Date(base); cand.setHours(p.time.h, p.time.min, 0, 0);
        if (cand <= now) base = addDays(base, 1);
      }
      base.setHours(p.time.h, p.time.min, 0, 0);
      // a new time with no date that has already passed today ("10 pm" -> "no, 10 am" at 10:30) means tomorrow
      if (!p.date && ex && base <= now && startOfDay(base).getTime() === startOfDay(now).getTime()) base = addDays(base, 1);
    } else if (ex && existing.dueHasTime) {
      base.setHours(ex.getHours(), ex.getMinutes(), 0, 0);
      hasTime = true;
    }
    var dueEnd = null;
    if (p.end && hasTime) {
      var e = new Date(base); e.setHours(p.end.h, p.end.min, 0, 0);
      if (e <= base) e = addDays(e, 1);                 // night shift: "10 pm to 6 am"
      dueEnd = e.toISOString();
    } else if (hasTime && existing && existing.due && existing.dueEnd) {
      // moving a "10 AM to 7 PM" task keeps its length
      dueEnd = new Date(base.getTime() + (new Date(existing.dueEnd) - new Date(existing.due))).toISOString();
    }
    return { due: base.toISOString(), dueHasTime: hasTime, dueEnd: dueEnd };
  }

  function formatTime(d) {
    var h = d.getHours(), m = d.getMinutes();
    var suffix = h >= 12 ? 'PM' : 'AM';
    var h12 = h % 12 === 0 ? 12 : h % 12;
    return h12 + (m ? ':' + (m < 10 ? '0' : '') + m : '') + ' ' + suffix;
  }

  function formatDue(iso, hasTime, now) {
    if (!iso) return '';
    now = now || new Date();
    var d = new Date(iso);
    var diff = Math.round((startOfDay(d) - startOfDay(now)) / 86400000);
    var day;
    if (diff === 0) day = 'today';
    else if (diff === 1) day = 'tomorrow';
    else if (diff === -1) day = 'yesterday';
    else if (diff > 1 && diff < 7) day = WEEKDAYS[d.getDay()].charAt(0).toUpperCase() + WEEKDAYS[d.getDay()].slice(1);
    else {
      var opts = { month: 'long', day: 'numeric' };
      if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
      day = d.toLocaleDateString('en-US', opts);
    }
    return hasTime ? day + ' at ' + formatTime(d) : day;
  }

  /* ---------- targets, yes/no, ordinals ---------- */

  function cleanTarget(s) {
    if (indic.detect(s) === 'hi' && indic.looksGujarati(s)) return indic.cleanEdges(indic.devToGuj(s), 'gu');
    if (indic.detect(s)) return indic.cleanEdges(s);
    var en = cleanTargetEnglish(s);
    // "meeting wala", "doodh ka kaam" -> "meeting", "doodh"
    if (/(?:^|s)(?:wala|waala|vala|wali|waali|wale|waale|ka|ki|ke|ko|kaam|wala|mera|meri|mere)(?:s|$)/i.test(en)) {
      return indic.cleanEdges(indic.romanToDev(en), 'hi');
    }
    return en;
  }

  function cleanTargetEnglish(s) {
    var t = tidy(s), prev;
    do {
      prev = t;
      t = t.replace(/^(?:the|my|a|an|that|this|our|all|any|about|for)\s+/i, '')
        .replace(/^(?:tasks?|todos?|items?|reminders?|entry|entries)\s+(?:called|named|titled|about|for|that says|saying|to|with)?\s*/i, '')
        .replace(/\s+(?:from|off|in|on)\s+(?:my|the)\s+(?:todo\s+|task\s+)?(?:list|tasks)$/i, '')
        .replace(/\s+(?:tasks?|todos?|items?|reminders?|entry)$/i, '')
        .replace(/^(?:called|named|titled)\s+/i, '')
        .replace(/\s+(?:please|for me|now|again)$/i, '')
        .replace(/\s+as\s+(?:done|completed?|finished)$/i, '')
        .replace(/'s$/i, '');
      t = tidy(t);
    } while (t !== prev);
    return t;
  }

  /* ------------------------------------------------------------------ */
  /* Indian-English pronunciation                                        */
  /* ------------------------------------------------------------------ */

  /*
   * A sound key that ignores what varies most in Indian-English speech and its
   * transcription: vowels ("dilit"/"delete"), v/w, th/t, dh/d, sh/s, z/j, ph/f,
   * c/k, doubled letters, a silent final "w"/"y". Only the leading vowel is kept.
   */
  function accentKey(word) {
    var w = String(word || '').toLowerCase().replace(/[^a-z]/g, '');
    if (!w) return '';
    var lead = /^[aeiou]/.test(w) ? 'V' : '';
    w = w.replace(/w$/, '').replace(/ph/g, 'f').replace(/([tdbgk])h/g, '$1').replace(/sh/g, 's').replace(/ch/g, 'C')
      .replace(/ck/g, 'k').replace(/q/g, 'k').replace(/x/g, 'ks').replace(/c/g, 'k').replace(/C/g, 'c')
      .replace(/z/g, 'j').replace(/w/g, 'v');
    w = w.charAt(0) + w.slice(1).replace(/[yh]/g, '');
    return lead + w.replace(/[aeiou]/g, '').replace(/(.)\1+/g, '$1');
  }

  function editDistance1(a, b) {
    if (a === b || Math.abs(a.length - b.length) > 1) return a === b;
    var i = 0, j = 0, e = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++e > 1) return false;
      if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
    }
    return e + (a.length - i) + (b.length - j) <= 1;
  }

  // words the app listens for; anything sounding like them is read as them
  var VOCAB = ['add', 'create', 'delete', 'remove', 'update', 'change', 'edit', 'rename', 'search', 'find', 'show', 'complete',
    'completed', 'mark', 'done', 'pending', 'yes', 'okay', 'first', 'second', 'third', 'fourth', 'fifth', 'both', 'cancel',
    'help', 'stop', 'listening', 'description', 'clear', 'tomorrow', 'today', 'tonight', 'morning', 'evening', 'afternoon',
    'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'task', 'tasks'];
  var DATE_WORDS = { tomorrow: 1, today: 1, tonight: 1, morning: 1, evening: 1, afternoon: 1, monday: 1, tuesday: 1,
    wednesday: 1, thursday: 1, friday: 1, saturday: 1, sunday: 1 };
  var ACTION_WORDS = { add: 1, create: 1, delete: 1, remove: 1, update: 1, change: 1, edit: 1, rename: 1, search: 1,
    find: 1, show: 1, complete: 1, mark: 1, cancel: 1, clear: 1, stop: 1, help: 1 };
  var KEY_TO_WORD = {};
  (function () {
    var seen = {};
    VOCAB.forEach(function (w) { var k = accentKey(w); seen[k] = (seen[k] || 0) + 1; KEY_TO_WORD[k] = w; });
    Object.keys(seen).forEach(function (k) { if (seen[k] > 1) delete KEY_TO_WORD[k]; }); // ambiguous sounds: leave alone
  })();
  // common English words that must never be "corrected"
  var KEEP = /^(?:a|an|the|to|so|and|or|of|on|in|at|it|is|as|my|me|we|do|go|no|not|for|by|be|are|all|was|has|had|but|can|get|set|let|put|last|list|lost|time|team|timer|tea|ten|desk|tax|test|dan|don|dune|den|fast|food|fist|mark|bot|both|done|did|todo|todos|today's|data|date|dad|toy|tidy)$/;

  function vocabFor(token, allowEdit) {
    var lw = token.toLowerCase();
    if (KEEP.test(lw) || VOCAB.indexOf(lw) >= 0 || indic.isRomanIndicWord(lw) || lw.length < 2) return null;
    var k = accentKey(lw);
    var hit = KEY_TO_WORD[k];
    if (!hit) return null;
    // very short sound keys ("yes", "both", "today") collide easily ("beta", "todo"):
    // for those the spelling must also be within one letter ("yas", "bot", "tuday")
    if (k.replace(/^V/, '').length < 3 && !editDistance1(lw, hit)) return null;
    // date words must also end the same way ("tumaro" -> tomorrow, but "timer" stays)
    if (DATE_WORDS[hit] && /[aeiouwy]$/.test(hit) !== /[aeiouwy]$/.test(lw)) return null;
    if (hit.charAt(0) !== lw.charAt(0) && !/^[aeiou]/.test(hit)) return null; // same first sound
    return hit;
  }

  /**
   * Rewrites accent spellings of command words: "dilit da miting tusk" -> "delete da miting task",
   * "fast and sekand" -> "first and second", "yas" -> "yes". Task names are left alone
   * except in short answers; task-name matching handles accents separately.
   */
  function accentFix(text) {
    var words = tidy(text).split(' ');
    if (!words[0] || indic.detect(text)) return text;
    var short = words.length <= 4;
    var DET = /^(?:a|an|the|my|new|this|that|another|wala|wali|wale|valu|ka|ki|ke|nu)$/i;
    // "to bye milk" -> "to buy milk" (a bare "bye" is still goodbye)
    words = words.map(function (w, i) {
      return /^bye$/i.test(w) && words[i + 1] && /^(?:to|and|a|please|i|we)$/i.test(words[i - 1] || '') ? 'buy' : w;
    });
    return words.map(function (w, i) {
      var edge = i < 2 || i >= words.length - 2;
      var fix = vocabFor(w, edge || short);
      if (!fix) return w;
      if (fix === 'task' || fix === 'tasks') {
        var prev = (words[i - 1] || '').toLowerCase(), next = (words[i + 1] || '').toLowerCase();
        return DET.test(prev) || /^(?:to|for|called|named|add|karo|kar)$/.test(next) || i === words.length - 1 ? fix : w;
      }
      if (DATE_WORDS[fix]) return fix;
      // action words only where a command goes: the start, or before "karo / kar do"
      if (ACTION_WORDS[fix]) {
        return i < 2 || /^(?:karo|kar|kardo|karna|kijiye|kariye|karjo|karvu|kro)$/i.test(words[i + 1] || '') || words.length === 1 ? fix : w;
      }
      return edge || short ? fix : w;
    }).join(' ');
  }

  var PRONOUN_RE = /^(?:it|that|this|that one|this one|the last one|last one|same one|the same one|the one i just added|the one you just added|the new one)$/i;
  function isPronoun(t) { return PRONOUN_RE.test(tidy(t)) || indic.isPronoun(t) || indic.isPronoun(indic.romanToDev(t)); }

  /** "number 2", "task three", "the second one", "last" -> 2 / 3 / 2 / -1 ; otherwise 0 */
  function parseIndex(t) {
    if (indic.detect(t)) return indic.parseIndex(t) || indic.parseIndex(indic.devToGuj(t)) || indic.parseIndex(indic.gujToDev(t));
    var en = parseIndexEnglish(t) ||
      parseIndexEnglish(tidy(t).split(' ').filter(function (w) { return !/^(?:wala|wali|wale|waala|valu|vala|one|wala task)$/i.test(w); }).join(' '));
    return en || indic.parseIndex(indic.romanToDev(t)); // "dusra wala", "sekand wala"
  }

  // Indian-English spellings the recogniser produces for ordinals
  var ORD_ACCENT = {
    fast: 'first', farst: 'first', fust: 'first', frist: 'first', firts: 'first', furst: 'first', fist: 'first',
    sekand: 'second', secand: 'second', sekond: 'second', secant: 'second', seconds: 'second', sacond: 'second', saken: 'second',
    tard: 'third', thard: 'third', turd: 'third', theard: 'third', thurd: 'third',
    fort: 'fourth', forth: 'fourth', fourt: 'fourth', fift: 'fifth', fifty: 'fifth', lass: 'last', laast: 'last'
  };
  function fixOrdinal(w) { var l = String(w || '').toLowerCase(); return ORD_ACCENT[l] || l; }

  function parseIndexEnglish(t) {
    t = tidy(t).toLowerCase().replace(/^the\s+/, '').split(' ').map(fixOrdinal).join(' ');
    var m = t.match(/^(?:(?:task|item|number|no\.?|#)\s*)*(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)$/);
    if (m && (/^(?:task|item|number|no|#)/.test(t) || /^\d+$/.test(m[1]))) return toNumber(m[1]) || 0;
    m = t.match(/^(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last)(?:\s+(?:one|task|item))?$/);
    if (m) return ORDINALS[m[1]];
    return 0;
  }

  function wordCount(t) { return tidy(t).split(' ').filter(Boolean).length; }

  function isYes(text) {
    if (indic.detect(text)) return indic.isYes(text);
    if (isYesEnglish(text)) return true;
    return wordCount(text) <= 6 && indic.isYes(indic.romanToDev(clean(text))); // "haan", "haan hata do"
  }

  function isYesEnglish(text) {
    var t = clean(text).toLowerCase().replace(/[,.!]/g, '');
    if (wordCount(t) > 6) return false;
    return /^(?:yes|yeah|yea|yep|yup|ya|yas|yess|yesh|yaa|yah|es|yes yes|sure|shoor|ok|okay|okey|ohk|confirm|confirmed|correct|right|affirmative|absolutely|definitely|of course|do it|go ahead|please do|i'm sure|i am sure|delete it|add it|that's right|that is right|sounds good|alright|all right|fine|why not|sure thing|yes sure|go for it|perfect|great|good|exactly|true|agreed|done deal|ji haan|ha ji)\b/.test(t) && (!/\b(?:no|not|don't)\b/.test(t) || /^why not\b/.test(t));
  }

  function isNo(text) {
    if (indic.detect(text)) return indic.isNo(text);
    if (isNoEnglish(text)) return true;
    return wordCount(text) <= 6 && indic.isNo(indic.romanToDev(clean(text))); // "nahi", "rehne do"
  }

  function isNoEnglish(text) {
    var t = clean(text).toLowerCase().replace(/[,.!]/g, '');
    if (wordCount(t) > 6) return false;
    return /^(?:no|nope|nah|cancel|don't|do not|dont|stop|never ?mind|forget it|keep it|abort|negative|not now|leave it|skip it|skip|not really|no way|not at all|not yet|wrong|incorrect|false|nothing|not this|none)\b/.test(t);
  }

  /* ---------- create drafts ---------- */

  function buildDraft(text, now) {
    if (indic.detect(text)) return indic.buildDraft(text, now, extractDateTime);
    var titlePart = text, description = '';
    var dm = text.match(/(?:,\s*|\s+(?:with|and)\s+)(?:a\s+|the\s+)?(?:description|details|notes?|desc)\s*(?:is|says|saying|of|that says|:)?\s+(.+)$/i);
    if (dm) { titlePart = text.slice(0, dm.index); description = dm[1]; }
    var p = extractDateTime(titlePart, now);
    var title = p.rest;
    if (!p.found && description) {
      var pd = extractDateTime(description, now);
      if (pd.found) { p = pd; description = pd.rest; }
    }
    title = tidy(title)
      .replace(/^(?:to|that|about)\s+/i, '')
      .replace(/\s+(?:task|todo)$/i, '');
    return { title: capitalize(stripEdgeConnectors(title)), description: capitalize(description), parsed: p };
  }

  /* ---------- update helpers ---------- */

  // every way to split "X to Y" into a target and a value
  function splits(rest, sepRe) {
    var out = [], re = new RegExp(sepRe, 'gi'), m;
    while ((m = re.exec(rest))) {
      var left = rest.slice(0, m.index), right = rest.slice(m.index + m[0].length);
      if (tidy(left) && tidy(right)) out.push({ target: tidy(left), value: tidy(right) });
      re.lastIndex = m.index + 1;
    }
    return out;
  }

  var FIELD_WORDS = {
    title: 'title', name: 'title', description: 'description', details: 'description', note: 'description', notes: 'description',
    'due date': 'due', 'due time': 'due', deadline: 'due', date: 'due', time: 'due', due: 'due'
  };
  function fieldOf(word) { return FIELD_WORDS[tidy(word).toLowerCase().replace(/\s+/g, ' ')] || null; }

  /* ---------- the main parser ---------- */

  function parseList(t) {
    var L = t.toLowerCase();
    if (!/^(?:show|list|read|display|tell|give|what|whats|what's|view|see|open|which|how many|go back to|bring up|let me see|let me hear)\b/.test(L)) return null;
    var rest = (' ' + L + ' ')
      .replace(/\b(?:to do|todo list|to-do|need to do|have to do|got to do|so far|out loud|right now)\b/g, ' ')
      .replace(/\b(?:show|list|lists|read|display|tell|give|me|all|my|the|of|out|what|whats|what's|are|is|on|view|see|open|every|everything|current|entire|whole|task|tasks|todo|todos|item|items|please|again|do|i|have|got|left|remaining|pending|completed|complete|done|finished|finish|incomplete|outstanding|active|unfinished|did|which|how|many|there|any|plate|aloud|still|need|go|back|to|bring|up|let|hear|so|far|now|currently|open|ones|that|and|i've|already|today|you|can|could|everything|things|thing|stuff|list|missed|miss|failed|fail|late|skipped|overdue|not)\b/g, ' ')
      .replace(/[^a-z0-9]+/g, ' ').trim();
    if (rest) return null;
    var done = /\b(?:completed|complete|done|finished|finish)\b/.test(L) || /\bwhat did i\b/.test(L);
    var open = /\b(?:pending|left|remaining|outstanding|incomplete|unfinished|active|still|need to do|have to do|got to do)\b/.test(L);
    if (/\b(?:missed|miss|failed|fail|late|skipped|overdue)\b/.test(L) || /\bnot done\b/.test(L)) return { intent: 'list', filter: 'missed' };
    var filter = done && !open ? 'completed' : open && !done ? 'pending' : 'all';
    return { intent: 'list', filter: filter };
  }

  var DONE_RE = '(?:completed?|done|finished|finish|dan|dun|complit|completed)';
  var UNDONE_RE = '(?:not\\s+(?:yet\\s+)?(?:done|completed?|finished)|incomplete|uncompleted|unfinished|pending|undone|open|active|todo|to do|not complete)';

  /* ---------- goals: "learn guitar in 2 months", "1 month goal lose 5 kg", "2 mahine me guitar sikhna" ---------- */

  var GOAL_NUM = { a: 1, an: 1, one: 1, ek: 1, two: 2, do: 2, three: 3, teen: 3, four: 4, char: 4, chaar: 4, five: 5, paanch: 5, panch: 5,
    six: 6, chhe: 6, che: 6, seven: 7, saat: 7, eight: 8, aath: 8, nine: 9, nau: 9, ten: 10, das: 10, twelve: 12 };
  var GOAL_UNIT = { day: 'day', days: 'day', din: 'day', week: 'week', weeks: 'week', hafta: 'week', hafte: 'week', month: 'month', months: 'month',
    mahina: 'month', mahine: 'month', mahino: 'month', year: 'year', years: 'year', saal: 'year', varsh: 'year' };
  var GOAL_N = '(\\d{1,3}|a|an|one|ek|two|do|three|teen|four|chaar|char|five|paanch|panch|six|chhe|che|seven|saat|eight|aath|nine|nau|ten|das|twelve)';
  var GOAL_U = '(days?|din|weeks?|hafta|hafte|months?|mahina|mahine|mahino|years?|saal|varsh)';
  var GOAL_WORD = '(?:goal|target|challenge|mission|lakshya|lakshay)';
  var GOAL_RES = [
    // "in 2 months", "within 3 weeks", "in the next 30 days"
    new RegExp('(?:^|\\s)(?:in|within|under|over|in\\s+the\\s+next|in\\s+next)\\s+' + GOAL_N + '\\s+' + GOAL_U + '(?:\\s+' + GOAL_WORD + ')?(?=\\s|$)', 'i'),
    // "1 month goal", "30 day challenge", "for 2 months goal"
    new RegExp('(?:^|\\s)(?:for\\s+)?(?:a\\s+)?' + GOAL_N + '[\\s-]+' + GOAL_U + '(?:\\s+(?:ka|nu|no|ki|ke))?\\s+' + GOAL_WORD + '(?=\\s|$)', 'i'),
    // "2 mahine me", "3 hafte mein", "ek mahina ma", "1 month ke andar"
    new RegExp('(?:^|\\s)' + GOAL_N + '\\s+' + GOAL_U + '\\s+(?:me|mein|main|ma|maa|ke\\s+andar|andar|ni\\s+andar)(?=\\s|$)', 'i'),
    // "goal: lose 5 kg for 1 month" / "goal for 2 months"
    new RegExp('(?:^|\\s)(?:for\\s+)?' + GOAL_N + '\\s+' + GOAL_U + '(?=\\s|$)', 'i')
  ];
  var GOAL_WORD_RE = new RegExp('(?:^|\\s)(?:my\\s+|a\\s+|new\\s+)?' + GOAL_WORD + '(?:\\s+(?:is|hai|che|to|of))?(?=\\s|$)', 'gi');

  /** A goal with a time to reach it. Returns { label: '2 months', date: {y,m,d}, rest } or null. */
  function extractGoal(text, now) {
    var t = ' ' + String(text || '') + ' ';
    var hasWord = new RegExp('(?:^|\\s)' + GOAL_WORD + '(?=\\s|$)', 'i').test(t);
    for (var i = 0; i < GOAL_RES.length; i++) {
      if (i === GOAL_RES.length - 1 && !hasWord) break;   // a bare "for 1 month" is how long a task repeats, not a goal
      var m = t.match(GOAL_RES[i]);
      if (!m) continue;
      var n = /^\d+$/.test(m[1]) ? +m[1] : GOAL_NUM[m[1].toLowerCase()];
      var unit = GOAL_UNIT[m[2].toLowerCase()];
      if (!n || !unit) continue;
      var d = startOfDay(now || new Date());
      if (unit === 'day') d.setDate(d.getDate() + n);
      else if (unit === 'week') d.setDate(d.getDate() + 7 * n);
      else if (unit === 'month') d.setMonth(d.getMonth() + n);
      else d.setFullYear(d.getFullYear() + n);
      var rest = tidy((t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length)).replace(GOAL_WORD_RE, ' '));
      return { label: n + ' ' + unit + (n > 1 ? 's' : ''), date: { y: d.getFullYear(), m: d.getMonth(), d: d.getDate() }, rest: rest };
    }
    return null;
  }

  /** Makes a draft a goal: a clean title ("Lose 5 kg"), due by the end date, and no repeat. */
  function applyGoal(draft, said, now) {
    var g = extractGoal(said, now);
    if (!g || !draft) return draft;
    var title = extractGoal(draft.title || '', now);
    var clean0 = title ? title.rest : tidy(' ' + (draft.title || '') + ' ').replace(GOAL_WORD_RE, ' ');
    clean0 = tidy(clean0).replace(/^(?:to|that|about|my)\s+/i, '');
    if (!clean0 && g.rest) clean0 = g.rest;
    draft.title = capitalize(stripEdgeConnectors(tidy(clean0)));
    draft.parsed = { found: true, date: g.date, time: null, rest: '' };
    draft.goal = g.label;
    draft.deadline = 'by';
    draft.repeat = { repeat: null, days: null, rest: draft.title };
    return draft;
  }

  // "pay bill before Monday", "by Friday", "Monday se pehle", "सोमवार से पहले", "સોમવાર પહેલાં": due by that day
  var DEADLINE_EN = /(?:^|\s)(before|by)\s+(?:the\s+)?(?:this\s+|next\s+|coming\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|tomorrow|tonight|today|end\s+of|\d)/i;
  var DEADLINE_IN = /(?:^|\s)(?:se|say|thi|થી|से)\s+(?:pehle|pahle|pehele|pehla|pahela|પહેલાં|પહેલા|पहले)(?=\s|$)|(?:^|\s)(?:પહેલાં)(?=\s|$)/i;
  function deadlineOf(text) {
    var m = String(text || '').match(DEADLINE_EN);
    if (m) return m[1].toLowerCase();
    return DEADLINE_IN.test(String(text || '')) ? 'before' : null;
  }

  // "I missed gym", "didn't go to work today", "forgot to pay bill", "mark gym as missed"
  var MISS_RE = /^(?:i\s+)?(?:have\s+|had\s+)?(?:missed|skipped|forgot(?:\s+to(?:\s+do)?)?|didn'?t\s+(?:do|go\s+to|go\s+for|go|pay|finish|attend)|did\s+not\s+(?:do|go\s+to|go\s+for|go|pay|finish|attend)|couldn'?t\s+(?:do|go\s+to|go\s+for|go|finish|attend))\s+(?:the\s+|my\s+)?(.+?)(?:\s+(?:today|yesterday|this time|again))?$/i;
  var MISS_MARK = /^mark\s+(.+?)\s+as\s+(?:missed|failed|skipped)$/i;
  // "did I pay the bill?", "have I done gym today?", "is pay bill done?"
  var STATUS_RE = /^(?:did|have|has)\s+i\s+(?:already\s+|really\s+)?(?:done\s+|finished\s+|completed\s+|do\s+|finish\s+|complete\s+)?(?:the\s+|my\s+)?(.+?)(?:\s+(?:yet|already|today|or not))*\??$/i;
  var STATUS_IS = /^(?:is|was)\s+(?:the\s+|my\s+)?(.+?)\s+(?:done|completed|complete|finished|paid|over)(?:\s+(?:yet|already|or not))*\??$/i;
  // "give 3 extra days to pay bill", "extend pay bill by 2 days"
  var DAYS_N = '(\\d{1,2}|a|an|one|two|three|four|five|six|seven|ten|ek|do|teen|char|paanch)';
  var EXTEND_GIVE = new RegExp('^(?:give|add)\\s+(?:me\\s+)?' + DAYS_N + '\\s+(?:more|extra)\\s+days?\\s+(?:to|for)\\s+(?:the\\s+|my\\s+)?(.+)$', 'i');
  var EXTEND_BY = new RegExp('^extend\\s+(?:the\\s+|my\\s+)?(.+?)\\s+(?:by|for)\\s+' + DAYS_N + '\\s+(?:more\\s+|extra\\s+)?days?$', 'i');
  var DAY_WORDS = { a: 1, an: 1, one: 1, ek: 1, two: 2, do: 2, three: 3, teen: 3, four: 4, char: 4, five: 5, paanch: 5, six: 6, seven: 7, ten: 10 };
  function dayCount(w) { return /^\d+$/.test(w) ? +w : DAY_WORDS[String(w).toLowerCase()] || 0; }
  // "when is my next holiday?", "next day off", "chhutti kab hai", "agli chhutti"
  var NEXT_OFF = /(?:^|\s)(?:(?:next|upcoming|coming)\s+(?:holiday|holidays|day off|days off|off day|off days|chhutti|leave)|(?:when|kab)\b.*\b(?:holiday|holidays|chhutti|day off|off)\b|(?:holiday|holidays|chhutti|chutti)\s+kab|agli\s+chhutti|अगली छुट्टी|छुट्टी कब|આગામી રજા|રજા ક્યારે)/i;
  /* ---------- finding tasks, done / not done, undo, what's next ---------- */

  // "undo", "undo that", "go back", "revert"
  var UNDO_RE = /^(?:undo|undo (?:that|it|this|the last (?:one|thing|change|step|action))|go back|revert(?: that| it)?|oops,? undo(?: that)?|take that back)$/i;
  // "what's my next task?", "what's next", "what should I do now?"
  var NEXT_TASK_RE = /^(?:what(?:'s| is)?\s+(?:my\s+)?next(?:\s+task)?|what(?:'s| is)? next(?: on my list)?|next task|what do i have next|what should i do (?:now|next)|what(?:'s| is) coming up(?: next)?)$/i;
  // "find …", "search for …", "show me …", "look for …", "where is …"
  var FIND_RE = /^(?:find|search(?:\s+for)?|look\s+for|look\s+up|show(?:\s+me)?|list|where(?:'s|\s+is|\s+are)?)\s+(.*)$/i;
  var DAY_WORD_RE = /(?:^|\s)(today|today's|todays|tonight|tomorrow|tomorrow's|tomorrows|yesterday|this week|next week|this weekend|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?=\s|$)/i;

  /** Filters inside a find request: status, day, time, kind; what is left is text to match. */
  function findFilters(rest, now) {
    var t = ' ' + tidy(rest).toLowerCase() + ' ', f = {};
    var take = function (re) { var m = t.match(re); if (m) t = t.replace(re, ' '); return m; };
    if (take(/\s(?:completed|complete|done|finished)(?=\s)/)) f.status = 'done';
    else if (take(/\s(?:missed|failed|skipped)(?=\s)/)) f.status = 'missed';
    else if (take(/\s(?:late|overdue)(?=\s)/)) f.status = 'late';
    else if (take(/\s(?:pending|open|remaining|unfinished|incomplete|to do|todo|not done)(?=\s)/)) f.status = 'pending';
    if (take(/\s(?:routine|routines|repeating|recurring|daily|regular)(?=\s)/)) f.kind = 'repeat';
    else if (take(/\s(?:goal|goals)(?=\s)/)) f.kind = 'goal';
    else if (take(/\s(?:deadline|deadlines)(?=\s)/)) f.kind = 'deadline';
    else if (take(/\s(?:with|having)\s+(?:a\s+)?(?:notes?|descriptions?)(?=\s)/)) f.kind = 'note';
    var wk = take(/\s(this|next)\s+week(?=\s)/);
    if (wk) f.week = wk[1];
    else {
      var dm = t.match(DAY_WORD_RE);
      var pd = extractAnyDate(tidy(t).replace(/\b(today|tomorrow)'?s\b/g, '$1'), now);
      if (pd.found && (pd.date || pd.time)) {
        if (pd.date) f.date = pd.date;
        if (pd.time) f.time = pd.time;
        t = ' ' + pd.rest + ' ';
      } else if (dm) { f.date = extractAnyDate(dm[1].replace(/'?s$/, ''), now).date; t = t.replace(dm[0], ' '); }
    }
    // the words that are left ("milk", "meeting with sales") are matched against task names and notes
    var text = tidy(t.replace(/\s(?:the|my|all|a|an|any|tasks?|todos?|items?|things?|for|on|at|in|of|with|that|are|is|i|have|do|due|scheduled|what|which|me|please|list)(?=\s)/g, ' ')
      .replace(/\s(?:the|my|all|a|an|any|tasks?|todos?|items?|things?|for|on|at|in|of|with|that|are|is|i|have|do|due|scheduled|what|which|me|please|list)(?=\s)/g, ' '));
    if (text) f.text = text;
    return f;
  }

  // "I bought milk", "I went to the gym", "I've called mom", "I paid the bill"
  var PAST = { bought: 'buy', went: 'go', paid: 'pay', did: 'do', made: 'make', took: 'take', ate: 'eat', wrote: 'write', sent: 'send',
    met: 'meet', got: 'get', gave: 'give', read: 'read', ran: 'run', drank: 'drink', brought: 'bring', sold: 'sell', told: 'tell',
    found: 'find', left: 'leave', kept: 'keep', fed: 'feed', cleaned: 'clean', washed: 'wash', called: 'call', finished: 'finish',
    completed: 'complete', submitted: 'submit', watered: 'water', booked: 'book', fixed: 'fix', picked: 'pick', dropped: 'drop' };
  function doneClaim(t) {
    var m = t.match(/^i\s+(?:have\s+|'ve\s+|already\s+|just\s+|finally\s+)*([a-z]+)\s+(.+?)(?:\s+(?:today|already|just now|now))?$/i);
    if (!m) return null;
    var v = m[1].toLowerCase();
    if (/^(?:added|created|deleted|removed|missed|skipped|forgot|wanted|needed|planned|decided|started|tried|failed|changed|updated|moved|renamed|marked|scheduled|set|need|want|have|will|am|was|think|thought|guess|hope|wish|said|asked|heard|saw)$/.test(v)) return null;
    var base = PAST[v] || (/ed$/.test(v) ? v.replace(/ied$/, 'y').replace(/([^aeiou])\1ed$/, '$1').replace(/e?d$/, '') : null);
    if (!base) return null;
    var obj = m[2].replace(/^(?:to|for)\s+/i, '');
    return [base + ' ' + m[2], base + ' ' + obj, m[2], obj];
  }
  // "milk done", "the report is finished", "read a book is not done"
  var DONE_TAIL = /^(.+?)\s+(?:is\s+|are\s+|has been\s+|have been\s+|was\s+)?(done|completed|complete|finished|over|not done|not completed|not finished|undone|incomplete|still pending)$/i;
  var NOT_A_TASK = /^(?:all|everything|it'?s|that'?s|that is|i am|i'?m|we are|we'?re|am|bas|you are|you'?re|this is|the day|today|work is|my day)$/i;

  /*
   * Everyday words for the same command, turned into the words the parser knows:
   * "jot down / remember to / schedule / plan" -> add, "get rid of / scrap / bin" -> delete,
   * "reschedule / bring forward" -> move, "wrap up / knock out" -> complete, "bring back / reactivate" -> reopen,
   * "locate" -> find, "PTO / time off / office closed" -> holiday, "leave it / scratch that" -> never mind.
   */
  var SYNONYMS = [
    // "what's", "it's", "I've": the long forms are understood everywhere
    [/\bwhat's\b/gi, 'what is'], [/\bwhere's\b/gi, 'where is'], [/\bit's\b/gi, 'it is'], [/\bthat's\b/gi, 'that is'],
    [/\bthere's\b/gi, 'there is'], [/\bi've\b/gi, 'i have'], [/\bi'm\b/gi, 'i am'], [/\bwe've\b/gi, 'we have'], [/\bhow's\b/gi, 'how is'],
    // never mind
    [/^(?:leave it|leave that|drop it|forget that|scratch that|stop that|no need|not needed|ignore (?:it|that)|cancel (?:that|it|this))$/i, 'never mind'],
    // back to the full list
    [/^(?:show (?:all|everything)(?: tasks)? again|show all again|reset (?:the )?(?:search|filter|view)|clear (?:the )?(?:filter|results)|remove (?:the )?(?:filter|search)|go back to (?:all|the full list|everything))$/i, 'clear search'],
    [/^note\s+(?!down\b)(.+)$/i, 'add $1'],
    // add
    [/^(?:please\s+)?(?:remember to|don'?t let me forget(?: to)?|don'?t forget(?: to)?|make sure (?:i|to)|make sure i|i should|i ought to|i gotta|gotta|i'?ve got to|i have got to|i got to)\s+(.+)$/i, 'add $1'],
    // "completed tasks" / "done ones" on their own: show them (never "mark something done")
    [/^(?:completed?|done|finished)\s+(?:my\s+|all\s+|the\s+)?(?:tasks?|items|todos?|ones|list)$/i, 'show completed tasks'],
    [/^(?:please\s+)?(?:schedule|plan|book in|pencil in|save|include|log|record|queue|enter|register|line up|set up|organi[sz]e|arrange)\s+(?!(?:my|the|all)\s+(?:tasks?|list)\b)(.+)$/i, 'add $1'],
    [/^(?:please\s+)?(?:add|put)\s+(?:on|to|in)\s+(?:my|the)\s+(?:list|to ?do(?: list)?)\s+(.+)$/i, 'add $1'],
    // delete
    [/^(?:please\s+)?(?:get rid of|bin|strike(?: out)?|kill|dump|eliminate|wipe(?: out)?|axe|ditch|nuke|toss|throw (?:away|out)|cross out|scrap|forget about|do away with|cancel)\s+(?:the\s+|my\s+)?(.+?)(?:\s+(?:from|off)\s+(?:my|the)\s+(?:list|to ?do(?: list)?))?$/i, 'delete $1'],
    [/^(?:please\s+)?take\s+(.+?)\s+(?:off|out of|from)\s+(?:my|the)\s+(?:list|to ?do(?: list)?)$/i, 'delete $1'],
    // move / change
    [/^(?:please\s+)?(?:bring|pull)\s+(.+?)\s+forward\s+to\s+(.+)$/i, 'move $1 to $2'],
    [/^(?:please\s+)?(?:reschedule|re-schedule|rearrange|re-time|retime)\s+(.+)$/i, 'move $1'],
    // done
    [/^(?:please\s+)?(?:wrap up|wrapped up|accomplish(?:ed)?|knock(?:ed)? out|knock(?:ed)? off|nailed|finished|done(?: with)?|completed)\s+(?:the\s+|my\s+)?(?!(?:all\s+)?(?:tasks?|list|ones|items|todos?)$)(.+)$/i, 'complete $1'],
    [/^(.+?)\s+(?:is\s+|was\s+|got\s+)?(?:sorted|handled|taken care of|ticked off|checked off|out of the way|wrapped up|all done|over and done)$/i, '$1 is done'],
    // not done
    [/^(?:please\s+)?undo\s+(?:the\s+)?(.+?)\s+(?:done|completed?|complete|finished)$/i, 'mark $1 as not done'],
    [/^(?:please\s+)?undo\s+(?:done|completed?|complete|finished)\s+(?:on|for)?\s*(.+)$/i, 'mark $1 as not done'],
    [/^(?:please\s+)?(?:reactivate|bring back|restore|revive|resume|un-?complete|un-?done|un-?finish)\s+(.+)$/i, 'reopen $1'],
    // find / list
    [/^(?:please\s+)?(?:locate|track down|hunt for|dig up|pull up|fetch)\s+(.+)$/i, 'find $1'],
    [/^(?:my|all my|all|show all)\s+(?:tasks|todos|to dos|list|to ?do list|things to do)$/i, 'show my tasks'],
  ];
  // days off: PTO, time off, rest day, sick day, office closed, bank / public holiday, a break from work
  // (not inside a new task: "add buy diwali festival gifts", "add get the closed shoes repaired")
  var OFF_SYNONYMS = [
    [/(^|\s)(?:bank|public|national|festival|gazetted)\s+holiday\s+on\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?=\s|$)/gi, '$1holiday this $2'],
    [/(^|\s)(?:pto|paid time off|time off|rest day|sick day|bank holiday|public holiday|festival|vacay)(?=\s|$)/gi, '$1holiday'],
    // "office closed tomorrow", "school is shut on monday" (but not "shut up")
    [/(^|\s)(office|school|college|shop|store|gym|bank|class|classes|factory|work)\s+(?:is\s+|will be\s+|stays\s+)?(?:closed|shut)(?=\s|$)/gi, '$1$2 holiday'],
    [/(^|\s)(?:a\s+)?break from (work|office|job|school|college|gym)(?=\s|$)/gi, '$1holiday from $2']
  ];
  var MAKES_TASK = /^(?:add|create|make|new|put|remind|note|jot|write|set|schedule|plan|save|include|log|record|book|pencil|arrange|organi[sz]e|i need|i have to|i must|i should)\b/i;
  function synonymize(t) {
    var s = tidy(t), i;
    for (i = 0; i < SYNONYMS.length; i++) s = s.replace(SYNONYMS[i][0], SYNONYMS[i][1]);
    if (!MAKES_TASK.test(s)) for (i = 0; i < OFF_SYNONYMS.length; i++) s = s.replace(OFF_SYNONYMS[i][0], OFF_SYNONYMS[i][1]);
    return tidy(s);
  }

  /* ---------- questions for the assistant: plan my day, best time, free time, fix my day, progress, tips ---------- */
  var DAY_OF = /\b(today|tonight|tomorrow|day after tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;
  var ASK = [
    ['planDay', /^(?:so\s+|ok\s+|okay\s+)?(?:what should i (?:do|focus on|work on|start with|do first)(?: (?:today|first|tomorrow))?|plan my day|plan (?:today|tomorrow)|help me plan(?: my day| (?:today|tomorrow))?|what(?: is| was)? my plan(?: for (?:today|tomorrow))?|how should i plan (?:my day|today|tomorrow)|what to do (?:today|now|tomorrow)|suggest (?:something|a plan|what to do|me something)(?: (?:today|for today))?|what do you suggest|any suggestions?|give me a plan|make a plan(?: for (?:today|tomorrow))?|what is (?:important|urgent|most important|my priority)(?: today)?|prioriti[sz]e(?: my tasks| my day)?|where should i start|what first|how does my day look|how is my day(?: looking)?|how does tomorrow look|brief me|daily briefing|morning briefing|good morning what do i have)$/i],
    ['suggestTime', /^(?:(?:which|what) time (?:is |would be |will be )?(?:good|best|free|ok|okay|right|better) (?:for|to)\s+(.+)|when (?:should|can|could|do) i (?:do |schedule |go to |go for |fit in |have |plan |make )?(.+?)|(?:find|suggest|give me) (?:a |me a |some )?(?:good |free |best )?(?:time|slot|time slot)(?: for| to)?\s+(.+)|best time (?:for|to)\s+(.+)|when is (?:a )?good time (?:for|to)\s+(.+)|where can i fit(?: in)?\s+(.+))$/i],
    ['freeTime', /^(?:when am i free|when will i be free|am i free(?: (?:today|tomorrow|tonight|on \w+))?|(?:any |my )?free time(?: (?:today|tomorrow|on \w+))?|when do i have (?:some |any )?(?:free|spare) time|do i have (?:any )?(?:free|spare) time|what time am i free|how much free time do i have|free slots?(?: (?:today|tomorrow))?|when can i take a break)(?: (?:today|tomorrow|tonight|on \w+))?$/i],
    ['fixDay', /^(?:how (?:can|do|should) i fix (?:that|this|it|my (?:day|schedule|plan|list))|fix my (?:day|schedule|plan)|i(?: am)? (?:too |so |very )?busy|i have too (?:much|many (?:tasks|things))(?: to do)?|i(?: am)? overloaded|too many tasks|any clashes|do i have (?:any )?clash(?:es)?|check (?:for )?clash(?:es)?|is my day too (?:full|busy)|is there any (?:clash|overlap)|anything overlapping|what can i move|what should i move|i(?: am)? running late|i(?: am)? behind)(?: (?:today|tomorrow))?$/i],
    ['progress', /^(?:how am i doing|how did i do(?: today)?|my progress|show my progress|progress report|how (?:much|many(?: tasks)?) (?:did i|have i) (?:do|done|finish(?:ed)?|complete(?:d)?)(?: today| this week)?|how productive (?:am i|was i|have i been)(?: today| this week)?|what did i (?:do|finish|complete|get done)(?: today| this week)?|what have i (?:done|finished|completed)(?: today| this week)?|my stats|stats|summary|give me a summary|how is my week(?: going)?|weekly summary|daily summary)$/i],
    ['tip', /^(?:give me a tip|any tips?|a tip|tips|productivity tips?|motivate me|i need (?:some )?motivation|motivation|i(?: am)? (?:feeling )?(?:lazy|tired|stressed|bored|overwhelmed|not motivated|demotivated|stuck)|i(?: am)? procrastinating|i can(?:not|'?t) focus|help me focus|how (?:can|do|should) i (?:be more productive|stay focused|focus|stop procrastinating|get things done|manage my time|be productive)|tell me something motivating|cheer me up|i don'?t feel like (?:doing anything|working))$/i]
  ];
  /* ---------- talking with the assistant (not tasks): repeat, "that's wrong", who are you, jokes, time ---------- */
  var CHAT = [
    // "wait", "hold on": a pause, not "no"
    ['wait', /^(?:wait|wait wait|hold on|hold it|hang on|one sec(?:ond)?|one minute|one moment|a moment|just a (?:sec(?:ond)?|minute|moment)|give me a (?:sec(?:ond)?|minute|moment)|wait a (?:sec(?:ond)?|minute|moment|bit)|let me think|let me check|let me see|thinking|um+ wait|ruko|ruk(?:o|iye) zara|ek minute|ek second|thoda ruko|ubho|ek minit)$/i],
    // "oops", "I made a mistake": offer to undo
    ['mistake', /^(?:oops|oh no|oh shit|my bad|my mistake|i (?:did|made) (?:a )?mistake|(?:that|it) was (?:a )?mistake|i said (?:it|that) wrong|i said the wrong thing|sorry,? (?:wrong|my mistake|my bad|that was wrong)|wrong command|i messed up|galti (?:ho gayi|se)|bhool se|bhul thai gai)$/i],
    // "I was talking to someone else", "not you", "ignore that"
    ['notYou', /^(?:sorry,?\s+)?(?:i (?:was|am|'m) (?:talking|speaking) to (?:someone|somebody|my \w+|him|her|them|a friend|my friend)(?: else)?|not (?:talking to )?you|(?:that|this) (?:wasn'?t|was not|isn'?t|is not) for you|i wasn'?t talking to you|i was not talking to you|ignore (?:that|it|this|what i (?:said|just said))|don'?t listen(?: to that)?|that was not for you|(?:i was )?talking to someone else|someone else was talking|that wasn'?t me)$/i],
    ['repeat', /^(?:what|huh|eh|sorry|pardon(?: me)?|come again|say (?:that|it) again|(?:please )?repeat(?: that| it| please| again| yourself)?|again|once more|one more time|what did you (?:just )?say|what was that|i didn'?t (?:get|catch|hear|understand) (?:it|that|you|what you said)|i did not (?:get|catch|hear|understand) (?:it|that|you)|i don'?t understand|i do not understand|didn'?t get (?:it|that)|didn'?t catch (?:it|that)|can you (?:please )?repeat(?: that| it)?|could you repeat(?: that)?|say again|i missed (?:that|what you said))$/i],
    ['wrong', /^(?:no,?\s+)?(?:(?:you(?:'re| are)|that(?:'s| is)|it(?:'s| is)) (?:wrong|not right|incorrect|mistaken|not correct)|not that(?: one)?|wrong(?: one| task)?|that was wrong|you (?:didn'?t|did not) (?:understand(?: me| that| it)?|get it|get me|hear me)|you misunderstood(?: me)?|(?:no,?\s+)?that'?s not what i (?:said|meant|asked)|not what i (?:said|meant|asked)|you got it wrong|you made a mistake|mistake)$/i],
    ['who', /^(?:who are you|what are you|what(?:'s| is) your name|your name|who made you|who built you|are you (?:a )?(?:robot|human|ai|bot|real)|are you chat ?gpt|introduce yourself)$/i],
    ['there', /^(?:are you there|are you listening|can you hear me|you there|hello are you there|test|testing|testing testing|mic test|mike test|check check|hello hello|is this working|are you working)$/i],
    ['ack', /^(?:hmm+|um+|uh+|ok cool|cool|lol|haha+|hehe+|good job|well done|good one|wow|oh|ah|oh ok|oh okay|i see|got it|understood|makes sense|interesting|nice one|you(?:'re| are) (?:good|great|smart|awesome|the best)|good bot|love it|i love you|i like you)$/i],
    ['slower', /^(?:speak|talk|say it) (?:slower|more slowly|slowly)|^slow down$|^(?:you(?:'re| are) )?(?:speaking |talking )?too fast$/i],
    ['faster', /^(?:speak|talk) (?:faster|quicker|more quickly)|^speed up$|^(?:you(?:'re| are) )?(?:speaking |talking )?too slow$/i],
    ['louder', /^(?:speak |talk )?(?:louder|a bit louder|more loudly)$|^i can'?t hear you$|^(?:you(?:'re| are) )?too quiet$|^volume up$/i],
    ['quieter', /^(?:speak |talk )?(?:quieter|softer|more quietly|lower)$|^(?:you(?:'re| are) )?too loud$|^volume down$/i],
    ['mute', /^(?:be quiet|shut up|stop talking|don'?t talk|mute|silence|quiet|no voice|text only|stop speaking)$/i],
    ['unmute', /^(?:talk again|speak again|unmute|voice on|turn (?:on )?(?:your )?voice(?: on)?|you can talk)$/i],
    ['joke', /^(?:tell me a joke|say something funny|make me laugh|joke|another joke|tell me something funny)$/i],
    ['time', /^(?:what(?:'s| is) the time(?: now)?|what time is it(?: now)?|time please|current time|tell me the time)$/i],
    ['date', /^(?:what(?:'s| is) (?:the |today'?s )?date(?: today)?|what day is (?:it|today)(?: today)?|which day is (?:it|today)|today'?s date|what is today)$/i],
    ['history', /^(?:what did i (?:ask|say|tell you)(?: you)?(?: before| earlier| last| last time| yesterday| today| just now)?|what was my last (?:question|command|request)|what did we (?:talk|speak) about(?: today| yesterday)?|show (?:me )?(?:my )?(?:history|conversation|chat)|my (?:history|questions)|what have i asked(?: you)?|do you remember what i (?:said|asked)|remember what i said)$/i],
    ['bye', /^(?:bye|goodbye|good bye|see you|see ya|that'?s all for today|i'?m done for today|good night bye)$/i]
  ];
  function chatCommand(t) {
    var s = tidy(t).replace(/[?.!]+$/, '');
    for (var i = 0; i < CHAT.length; i++) if (CHAT[i][1].test(s)) return { intent: 'chat', key: CHAT[i][0] };
    return null;
  }

  /* "stop reminders", "turn on reminders", "don't remind me about gym", "remind me 30 minutes before" */
  function remindersCommand(t) {
    var s = tidy(t).replace(/[?.!]+$/, ''), m;
    // one kind: "stop break reminders", "turn off holiday reminders", "turn on the morning summary"
    var KIND = '(break|breaks|lunch break|holiday|holidays|day off|days off|morning|daily|morning summary|daily summary|good morning|task|tasks)';
    if ((m = s.match(new RegExp('^(stop|turn off|disable|mute|pause|switch off|no|no more|don\'?t give me|turn on|enable|start|resume|switch on|unmute|give me)\\s+(?:the\\s+|my\\s+|all\\s+)?' + KIND + '\\s*(?:reminders?|summary|notifications?|alerts?|message|brief|briefing)?$', 'i')))) {
      var k = m[2].toLowerCase();
      var kind = /break/.test(k) ? 'breakReminders' : /holiday|day/.test(k) ? 'holidayReminders' : /morning|daily|good/.test(k) ? 'morningBrief' : 'reminders';
      if (kind === 'reminders' && !/^tasks?$/.test(k)) kind = null;
      if (kind) return { intent: 'reminders', kind: kind, on: /^(?:turn on|enable|start|resume|switch on|unmute|give me)$/i.test(m[1]) };
    }
    if ((m = s.match(/^remind me\s+(\d{1,3}|a|an|one|five|ten|fifteen|twenty|thirty|forty five|sixty)\s*(minutes?|mins?|hours?|hrs?)\s+(?:before|earlier|ahead|in advance)$/i))) {
      var w = { a: 1, an: 1, one: 1, five: 5, ten: 10, fifteen: 15, twenty: 20, thirty: 30, 'forty five': 45, sixty: 60 };
      var q = /^\d+$/.test(m[1]) ? +m[1] : w[m[1].toLowerCase()];
      return { intent: 'reminders', on: true, minutes: /^h/i.test(m[2]) ? q * 60 : q };
    }
    if ((m = s.match(/^(?:don'?t|do not|stop|no more|no)\s+remind(?:ing|er|ers)?\s+(?:me\s+)?(?:about|for|of|on)\s+(.+)$/i)) ||
        (m = s.match(/^(?:stop|turn off|disable|mute|pause|switch off|no)\s+(?:the\s+)?reminders?\s+(?:for|about|on|of)\s+(.+)$/i))) {
      return { intent: 'reminders', on: false, target: m[1] };
    }
    if ((m = s.match(/^(?:turn on|enable|start|resume|switch on|unmute)\s+(?:the\s+)?reminders?\s+(?:for|about|on|of)\s+(.+)$/i))) {
      return { intent: 'reminders', on: true, target: m[1] };
    }
    if (/^(?:(?:stop|turn off|disable|mute|pause|switch off|cancel|no more|silence|block)\s+(?:all\s+|the\s+|my\s+)?reminders?|no reminders?|don'?t remind me(?: anymore| any more| again)?|do not remind me|stop reminding me|reminders? off)$/i.test(s)) {
      return { intent: 'reminders', on: false };
    }
    if (/^(?:(?:turn on|enable|start|resume|switch on|unmute)\s+(?:all\s+|the\s+|my\s+)?reminders?|reminders? on|remind me again)$/i.test(s)) {
      return { intent: 'reminders', on: true };
    }
    return null;
  }

  function askCommand(t, now) {
    var rem = remindersCommand(t);
    if (rem) return rem;
    var chat = chatCommand(t);
    if (chat) return chat;
    var s = tidy(t).replace(/\?$/, '');
    for (var i = 0; i < ASK.length; i++) {
      var m = s.match(ASK[i][1]);
      if (!m) continue;
      var dm = s.match(DAY_OF);
      var day = dm ? extractAnyDate(dm[1], now || new Date()).date : null;
      var target = m.slice(1).filter(Boolean)[0] || '';
      if (ASK[i][0] === 'suggestTime') {
        var lenM = target.match(/(?:for\s+)?(\d+(?:\.\d+)?|an?|one|two|half an?)\s*(hours?|hrs?|minutes?|mins?)/i);
        var len = 0;
        if (lenM) { var q = /^(?:an?|one)$/i.test(lenM[1]) ? 1 : /^two$/i.test(lenM[1]) ? 2 : /^half/i.test(lenM[1]) ? 0.5 : +lenM[1]; len = /^h/i.test(lenM[2]) ? q * 60 : q; target = target.replace(lenM[0], ' '); }
        if (dm) target = target.replace(DAY_OF, ' ');
        var pronoun = /^(?:it|this|that|this task|that task)$/i.test(tidy(target));
        target = tidy(target.replace(/\b(?:it|this|that|today|tomorrow|tonight|the|my|a|an|for|to|in|on)\s*$/i, '').replace(/^(?:the|my|a|an)\s+/i, ''));
        if (pronoun) target = 'it';
        if (!target && !len) return null;
        return { intent: 'suggestTime', target: target, minutes: len, day: day };
      }
      return { intent: ASK[i][0], day: day };
    }
    return null;
  }

  /* ---------- typed text: spelling mistakes and short forms ("tomorow", "delte", "tmrw", "2moro") ---------- */

  // command words are fixed only where a command starts; day and time words anywhere
  var TYPO_COMMANDS = ['add', 'create', 'delete', 'remove', 'update', 'change', 'rename', 'complete', 'finish', 'search', 'find', 'show',
    'list', 'mark', 'undo', 'cancel', 'remind', 'reopen', 'schedule', 'move', 'reschedule', 'postpone'];
  var TYPO_WORDS = ['today', 'tomorrow', 'tonight', 'yesterday', 'morning', 'evening', 'afternoon', 'every', 'everyday', 'daily', 'weekly',
    'monthly', 'weekday', 'weekdays', 'weekend', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
    'january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
    'minutes', 'hours', 'before', 'after', 'until', 'next', 'noon', 'midnight', 'holiday', 'holidays', 'reminder', 'reminders',
    'completed', 'pending', 'missed', 'tasks', 'task', 'first', 'second', 'third', 'last', 'please'];
  var SHORT_FORMS = { tmrw: 'tomorrow', tmr: 'tomorrow', tmrow: 'tomorrow', tomo: 'tomorrow', '2moro': 'tomorrow', '2morrow': 'tomorrow', '2mrw': 'tomorrow',
    '2day': 'today', tdy: 'today', '2nite': 'tonight', tonite: 'tonight', b4: 'before', mins: 'minutes', min: 'minutes', hrs: 'hours', hr: 'hour',
    pls: 'please', plz: 'please', eve: 'evening', mrng: 'morning', wk: 'week', wkend: 'weekend', evry: 'every', evryday: 'every day', asap: 'today', u: 'you', r: 'are' };
  /** Edit distance with swapped letters counted once ("tsak" -> "task" = 1). */
  function editDistance(a, b) {
    var d = [], i, j;
    for (i = 0; i <= a.length; i++) { d[i] = [i]; }
    for (j = 0; j <= b.length; j++) d[0][j] = j;
    for (i = 1; i <= a.length; i++) for (j = 1; j <= b.length; j++) {
      var c = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
    return d[a.length][b.length];
  }
  function closest(w, list) {
    var best = null, bestD = 9;
    for (var i = 0; i < list.length; i++) {
      var v = list[i];
      if (v === w) return v;
      if (Math.abs(v.length - w.length) > 2) continue;
      var dd = editDistance(w, v);
      // 4 letters: only swapped letters ("tsak"); 5-6 letters: one mistake; 7+: two
      var limit = w.length <= 4 ? (dd === 1 && w.split('').sort().join('') === v.split('').sort().join('') ? 1 : 0) : w.length <= 6 ? 1 : 2;
      if (dd <= limit && dd < bestD) { best = v; bestD = dd; }
    }
    return best;
  }
  /** Fixes typing mistakes in command and day / time words; task names are left alone. */
  // real words that look like a misspelt command: never "fix" them ("movie" is not "move")
  var REAL_WORDS = ('movie movies mode model more mole mover moved love lover live lives give gives given gone date dates data dare dele delta '
    + 'lift lifts shift shifts gift gifts list lists last mail mails meal meals game games team teams test tests cake bake book books cook cooks '
    + 'read reads ride rides rent rents bill bills pill pills plant plants plane planes plans plate plates place places paint post posts host '
    + 'hike hikes like likes line lines lane mine mind find kind wind wine time times tome dime done dine dinner diner door does dose doze '
    + 'shop shops ship stop stops step steps show shows snow slow flow glow grow grows draw drew drop drops desk disk dusk task tasks talk walk '
    + 'call calls cell tell sell well wall fall hall mall ball bell belt melt meet meets mate mates note notes vote votes rate move moves '
    + 'make makes male sale tale take takes wake week weeks seek peek pack pick park mark marks work works word words world fork form forms '
    + 'farm firm film films fill fills full pull push rush wash cash case cast fast feast east ease else edit edits exit exam exams').split(' ');
  function fixTypos(text) {
    var words = String(text || '').trim().split(/\s+/), out = [], commandSpot = true;
    for (var i = 0; i < words.length; i++) {
      var raw = words[i], m = raw.match(/^([^\p{L}\p{N}]*)([\p{L}\p{N}']+)([^\p{L}\p{N}]*)$/u);
      if (!m || /[^\x00-\x7F]/.test(m[2])) { out.push(raw); commandSpot = false; continue; }
      var w = m[2].toLowerCase(), fix = SHORT_FORMS[w] || null;
      if (!fix && !/\d/.test(w) && w.length >= 4 && REAL_WORDS.indexOf(w) < 0) fix = (commandSpot && closest(w, TYPO_COMMANDS)) || closest(w, TYPO_WORDS);
      out.push(m[1] + (fix && fix !== w ? fix : m[2]) + m[3]);
      // a command can start after "please", "can you", "i want to"
      commandSpot = /^(?:please|pls|plz|can|could|you|i|want|to|need|kindly|just)$/i.test(w);
    }
    return out.join(' ');
  }

  function parseCommand(raw, now, lang, repeatTaken) {
    if (!indic.detect(raw)) {
      if (NEXT_TASK_RE.test(clean(raw).replace(/\?$/, ''))) return { intent: 'nextTask' };
      var asked = askCommand(stripPolite(clean(raw)), now);   // before synonyms: "plan my day" is a question, not "add my day"
      if (asked) return asked;
      raw = synonymize(clean(raw));
    }
    var said0 = clean(raw);
    if (UNDO_RE.test(said0)) return { intent: 'undo' };
    if (NEXT_TASK_RE.test(said0.replace(/\?$/, ''))) return { intent: 'nextTask' };
    var fm = said0.match(FIND_RE);
    if (fm && !/^(?:my\s+|all\s+(?:my\s+)?)?(?:tasks?|list|to ?do list|everything)$/i.test(tidy(fm[1]))) {
      var ff = findFilters(fm[1], now || new Date());
      // "show completed / pending / missed tasks" opens that tab, as before
      if (ff.status && ff.status !== 'late' && !ff.kind && !ff.date && !ff.time && !ff.week && !ff.text) {
        return { intent: 'list', filter: { done: 'completed', pending: 'pending', missed: 'missed' }[ff.status] };
      }
      if (ff.status || ff.kind || ff.date || ff.time || ff.week) return { intent: 'search', query: ff.text || '', filters: ff };
    }
    var mm0 = said0.match(MISS_MARK) || said0.match(MISS_RE);
    if (mm0 && mm0[1]) return { intent: 'miss', target: mm0[1] };
    var dt = said0.match(DONE_TAIL);
    if (dt && !NOT_A_TASK.test(tidy(dt[1])) && !/^(?:add|create|new|make|mark|is|are|was|delete|remove|clear|erase|show|list|find|search|what|which|how|everything|all)\b/i.test(dt[1])) {
      return { intent: /not|undone|incomplete|pending/i.test(dt[2]) ? 'uncomplete' : 'complete', target: dt[1], loose: true };
    }
    var dc = doneClaim(said0);
    if (dc) {
      var core0 = parseCommandCore(raw, now, lang, repeatTaken);
      if (core0.intent === 'complete' || core0.intent === 'uncomplete') return core0;   // "I finished the report"
      return { intent: 'doneClaim', targets: dc, fallback: core0 };
    }
    var ck = said0.match(/^(?:check|tick|cross)(?:\s+off)?\s+(.+)$/i);
    if (ck && /^(?:my\s+|the\s+|all\s+)?(?:tasks?|list|schedule|to ?do(?: list)?)$/i.test(tidy(ck[1]))) return { intent: 'list', filter: 'all' };   // "check my tasks"
    if (ck && !/^(?:my\s+|the\s+)?(?:tasks?|list|schedule|todo|what|if|whether|when)\b/i.test(ck[1])) {
      var core1 = parseCommandCore(raw, now, lang, repeatTaken);
      if (core1.intent === 'complete' || core1.intent === 'uncomplete') return core1;      // "check off buy milk"
      return { intent: 'doneClaim', targets: [ck[1]], fallback: core1 };
    }
    var mm = said0.match(MISS_MARK) || said0.match(MISS_RE);
    if (NEXT_OFF.test(' ' + said0 + ' ') && !/^(?:add|set|make|mark)\b/i.test(said0)) return { intent: 'nextHoliday' };
    if (mm && mm[1]) return { intent: 'miss', target: mm[1] };
    var em = said0.match(EXTEND_GIVE);
    if (em) return { intent: 'extend', target: em[2], days: dayCount(em[1]) };
    em = said0.match(EXTEND_BY);
    if (em) return { intent: 'extend', target: em[1], days: dayCount(em[2]) };
    var sm = said0.match(STATUS_IS) || (!/^(?:did|have)\s+i\s+(?:have|got)\b/i.test(said0) && said0.match(STATUS_RE));
    if (sm && sm[1]) return { intent: 'status', target: sm[1].replace(/^(?:go(?:ne)?\s+(?:to|for)\s+(?:the\s+)?)/i, '') };
    var cmd = parseCommandCore(raw, now, lang, repeatTaken);
    if (cmd && cmd.intent === 'create') {
      // "on 5th, 7th and 12th Dec", "from 1st to 10th Jan", "this week only", "every year": taken out, the rest read as usual
      var sch = extractSchedule(clean(raw), now || new Date());
      if (sch) {
        var cmd2 = parseCommandCore(sch.rest, now, lang, repeatTaken);
        if (cmd2 && cmd2.intent === 'create' && cmd2.draft && cmd2.draft.title) cmd = cmd2;
        if (cmd.draft) cmd.draft.schedule = sch;
      }
      cmd.said = clean(raw);
      applyGoal(cmd.draft, cmd.said, now || new Date());
      // say back the action: "create / make" -> "Creating task …", otherwise "Adding task …"
      if (cmd.draft) cmd.draft.verb = /^(?:please\s+|can you\s+|could you\s+)?(?:create|make)\b/i.test(cmd.said) ? 'Creating' : 'Adding';
    }
    if (cmd && cmd.intent === 'create' && cmd.draft && cmd.draft.parsed && cmd.draft.parsed.date) {
      var dl = deadlineOf(clean(raw));
      if (dl) cmd.draft.deadline = dl;
    }
    return cmd;
  }

  function parseCommandCore(raw, now, lang, repeatTaken) {
    now = now || new Date();
    var original = clean(raw);
    if (!original) return { intent: 'empty' };
    original = accentFix(original); // "dilit miting tusk" -> "delete miting task"
    if (!indic.detect(original)) original = fixMishears(original); // "8 task work", "it task work" -> "add task work"

    var switchTo = indic.languageSwitch(original);
    if (switchTo) return { intent: 'language', lang: switchTo };
    // "good morning kese ho", "नमस्ते", "કેમ છો"
    var chat = indic.smallTalk(original);
    if (chat) return chat;

    // "Sunday off", "Sunday aur dusre aur chauthe Saturday ko chhutti": regular days off
    var offRule = parseOffRule(original);
    if (offRule) return offRule;
    // "add holiday on this task on 25 December", "no office tomorrow", "kal chhutti hai"
    var holiday = parseHoliday(original, now);
    if (holiday) return holiday;
    // "what tasks today?", "what's at 5 pm?", "kal kya hai?"
    var agenda = parseAgenda(original, now);
    if (agenda) return agenda;

    // "add gym every monday at 6 pm for 8 weeks", "roz subah 7 baje yoga add karo":
    // take the repeat phrase out first, so "monday" is not read as a one-off date
    if (!repeatTaken) {
      var rep = extractRepeat(original, true);
      if ((rep.repeat || rep.days) && rep.rest) {
        var inner = parseCommand(rep.rest, now, lang, true);
        if (inner.intent === 'create' && inner.draft) { inner.draft.repeat = rep; return inner; }
      }
    }

    // Hindi / Gujarati script. The Hindi recogniser also writes Gujarati speech in
    // Devanagari, so try both readings (Gujarati first when it looks Gujarati).
    // If neither understands, fall through to the English rules ("add दूध").
    var script = indic.detect(original);
    if (script) {
      var tries = script === 'gu' || indic.looksGujarati(original) ? ['gu', 'hi'] : ['hi', 'gu'];
      for (var ti = 0; ti < tries.length; ti++) {
        var l = tries[ti];
        var txt = l === script ? original : l === 'gu' ? indic.devToGuj(original) : indic.gujToDev(original);
        var ic = indic.parse(txt, now, l, extractDateTime);
        if (ic.intent !== 'unknown') { ic.spokenLang = l; return ic; }
      }
    } else if (indic.isHinglish(original)) {
      // Hindi or Gujarati written in English letters: "kal shaam 5 baje meeting add karo",
      // "doodh valu task kadhi nakho". Spell it in Devanagari, then read it as Gujarati or Hindi.
      var dev = indic.romanToDev(original);
      var order = indic.looksGujarati(dev) ? ['gu', 'hi'] : ['hi', 'gu'];
      for (var oi = 0; oi < order.length; oi++) {
        var hc = indic.parse(order[oi] === 'gu' ? indic.devToGuj(dev) : dev, now, order[oi], extractDateTime);
        if (hc.intent !== 'unknown') {
          hc.spokenLang = order[oi];
          // keep names in the letters the user spoke them in
          if (hc.draft) hc.draft.title = indic.devToRoman(hc.draft.title, original, true);
          if (hc.draft && hc.draft.description) hc.draft.description = indic.devToRoman(hc.draft.description, original, true);
          if (hc.target) hc.target = indic.devToRoman(hc.target, original);
          if (hc.query) hc.query = indic.devToRoman(hc.query, original);
          if (hc.splits) hc.splits.forEach(function (sp) {
            sp.target = indic.devToRoman(sp.target, original);
            if (sp.value) sp.value = indic.devToRoman(sp.value, original, sp.field === "title");
          });
          return hc;
        }
      }
    }
    var t = fixMishears(stripPolite(original));
    var m;

    if (/^(?:help|help me|what can (?:i|you) (?:say|do)|how (?:does this|do i use this|does it) work|commands|(?:show|list|tell) (?:me )?(?:the |your )?commands|what are the commands)\b/i.test(t)) return { intent: 'help' };
    if (/^(?:stop listening|stop|go to sleep|goodbye|good bye|bye|that's all|that is all|that's it|mute|turn off(?: the)? (?:mic|microphone)|pause|stop the (?:mic|microphone)|be quiet)$/i.test(t)) return { intent: 'stop' };
    if (/^(?:cancel|never ?mind|forget it|forget about it|scratch that)$/i.test(t)) return { intent: 'cancel' };
    if (/^(?:thanks|thank you|thank you so much|cheers|great|awesome|perfect|nice|cool)$/i.test(t)) return { intent: 'thanks' };
    if (/^(?:hi|hello|hey|hey there|good (?:morning|afternoon|evening))$/i.test(t)) return { intent: 'greet' };
    if (/^(?:clear|reset|cancel|exit|close|end|stop|remove)\s+(?:the\s+|my\s+|this\s+)?(?:search|filter|results?|search results|search filter)$/i.test(t) || /^show (?:me )?everything$/i.test(t)) return { intent: 'clearSearch' };

    var list = parseList(t);
    if (list) return list;

    // clear due date / description
    if ((m = t.match(/^(?:remove|clear|delete|drop|erase|unset)\s+(?:the\s+)?(?:due\s+date|due\s+time|deadline|date|time|due)\s+(?:from|of|for|on)\s+(.+)$/i)))
      return { intent: 'update', splits: [{ target: m[1], value: '', field: 'clearDue' }] };
    if ((m = t.match(/^(?:remove|clear|delete|erase)\s+(?:the\s+)?(?:description|notes?|details)\s+(?:from|of|for|on)\s+(.+)$/i)))
      return { intent: 'update', splits: [{ target: m[1], value: '', field: 'clearDescription' }] };

    // add a description / note to an existing task
    if ((m = t.match(/^(?:add|attach|put|set|write)\s+(?:a\s+|the\s+)?(?:description|note|notes|details)\s+(?:to|for|on)\s+(.+?)\s+(?:saying|that says|which says|reading|as|:)\s+(.+)$/i)))
      return { intent: 'update', splits: [{ target: m[1], value: m[2], field: 'description' }] };
    if ((m = t.match(/^(?:add|attach|put|write)\s+(?:a\s+|the\s+)?(?:description|note|notes|details)\s+(?:saying\s+|that says\s+|of\s+)?(.+)$/i))) {
      var ds = splits(m[1], '\\s+(?:to|for|on)\\s+').map(function (s) { return { target: s.value, value: s.target, field: 'description' }; });
      return { intent: 'update', splits: ds.length ? ds : [{ target: '', value: m[1], field: 'description' }] };
    }

    // create
    if ((m = t.match(/^remind me\s+(?:to|about|that i need to|that i have to|that)\s+(.+)$/i)))
      return { intent: 'create', draft: buildDraft(m[1], now) };
    if ((m = t.match(/^(create|add|insert|new|make|set up|setup|set|put|schedule|save|note down|jot down|write down)\b\s*(.*)$/i))) {
      var verb = m[1].toLowerCase(), rest = m[2];
      var taskWord = /^(?:(?:a|an|another|one more|the|one|some)\s+)?(?:new\s+)?(?:tasks?|todos?|items?|reminders?|entry)\b/i;
      var hadTaskWord = taskWord.test(rest);
      rest = rest.replace(taskWord, '').trim();
      rest = rest.replace(/^(?:to|for|called|named|titled|that says|saying|about|which is|of|:)\s+/i, '');
      var hadList = /\s+(?:to|on|in|onto|into)\s+(?:my|the)\s+(?:[a-z]+\s+)?(?:list|tasks)$/i.test(rest);
      rest = rest.replace(/\s+(?:to|on|in|onto|into)\s+(?:my|the)\s+(?:[a-z]+\s+)?(?:list|tasks)$/i, '')
        .replace(/\s+as\s+an?\s+(?:new\s+)?(?:task|todo|item)$/i, '');
      var weakVerb = /^(?:make|put|schedule|save|set up|setup|set)$/.test(verb); // "set a reminder …" adds; "set meeting to 5" updates
      if (!weakVerb || hadTaskWord || hadList) return { intent: 'create', draft: buildDraft(rest, now) };
    }

    // uncomplete (checked before complete: "mark X as not done")
    if ((m = t.match(new RegExp('^(?:mark|set|move|put|change)\\s+(.+?)\\s+(?:as\\s+|to\\s+|back\\s+to\\s+|back\\s+as\\s+)?' + UNDONE_RE + '$', 'i'))))
      return { intent: 'uncomplete', target: m[1] };
    if ((m = t.match(/^(?:reopen|re-open|uncheck|untick|unmark|restore|un-complete|uncomplete)\s+(.+)$/i)))
      return { intent: 'uncomplete', target: m[1] };

    // complete
    if ((m = t.match(new RegExp('^(?:mark|set|move|put|change)\\s+(.+?)\\s+(?:as\\s+|to\\s+)?' + DONE_RE + '$', 'i'))))
      return { intent: 'complete', target: m[1] };
    if ((m = t.match(/^(?:mark|tick|check|cross)\s+(.+?)\s+off$/i)) || (m = t.match(/^(?:mark|tick|check|cross)\s+off\s+(.+)$/i)))
      return { intent: 'complete', target: m[1] };
    if ((m = t.match(/^(?:complete|finish|finished|completed|close|done with)\s+(.+)$/i)))
      return { intent: 'complete', target: m[1] };
    if ((m = t.match(/^(?:i(?:'ve| have)?|we(?:'ve| have)?)\s+(?:just\s+|already\s+)?(?:finished|completed|done|did)\s+(.+)$/i)) ||
        (m = t.match(/^(?:i'm|i am|we're|we are)\s+(?:all\s+)?(?:done|finished)\s+(?:with\s+)?(.+)$/i)))
      return { intent: 'complete', target: m[1] };
    if ((m = t.match(/^(.+?)\s+(?:is|was|has been|are)\s+(?:now\s+|all\s+)?(?:done|completed?|finished)$/i)))
      return { intent: 'complete', target: m[1] };
    if (/^(?:mark(?:\s+(?:as|it as))?\s+)?(?:done|complete|completed|finished|mark (?:as )?done)$/i.test(t))
      return { intent: 'complete', target: '' };

    // update
    if ((m = t.match(/^(?:rename|retitle)\s+(.+)$/i))) {
      var rs = splits(m[1], '\\s+(?:to|as|into)\\s+');
      return { intent: 'update', splits: rs.length ? rs.map(function (s) { s.field = 'title'; return s; }) : [{ target: m[1], value: '', field: 'title' }] };
    }
    if ((m = t.match(/^(?:change|update|set|edit|modify|make)\s+(?:the\s+)?(title|name|description|details|notes?|due\s+date|due\s+time|deadline|date|time|due)\s+(?:of|for|on)\s+(.+)$/i))) {
      var f = fieldOf(m[1]);
      var fs = splits(m[2], '\\s+(?:to|as|into)\\s+');
      return { intent: 'update', splits: fs.length ? fs.map(function (s) { s.field = f; return s; }) : [{ target: m[2], value: '', field: f }] };
    }
    if ((m = t.match(/^(update|change|edit|modify|set|move|reschedule|push|postpone|shift|switch|adjust|delay)\s+(.+)$/i))) {
      var rest2 = m[2];
      var us = splits(rest2, '\\s+(?:to|as|into|until)\\s+');
      var pd = extractDateTime(rest2, now);
      if (pd.found && pd.rest) us.push({ target: pd.rest, value: rest2.replace(pd.rest, ''), field: 'due', parsed: pd });
      us.push({ target: rest2, value: '' });
      return { intent: 'update', splits: us };
    }

    // delete
    if ((m = t.match(/^(?:delete|remove|erase|cancel|drop|trash|discard|scrap|scratch|get rid of|take off|take away|clear)\b\s*(.*)$/i)))
      return { intent: 'delete', target: m[1] };

    // search
    if ((m = t.match(/^(?:search|look)(?:\s+(?:up|for|through|in|my|tasks?)\b)*\s*(.*)$/i)) ||
        (m = t.match(/^find\s+(?:me\s+)?(.*)$/i)) ||
        (m = t.match(/^(?:do i have|is there|are there|have i got|have i added|did i add|any)\s+(?:a\s+|an\s+|any\s+)?(?:tasks?|todos?|things?|anything|something|reminders?)?\s*(?:about|for|called|named|with|regarding|related to|like|to|on)?\s*(.*?)\??$/i)) ||
        (m = t.match(/^(?:show|display|list|see|view|get|pull up|bring up)\s+(?:me\s+)?(?:the\s+|my\s+|all\s+)*(?:tasks?|todos?)\s+(?:about|for|with|matching|containing|called|named|related to|regarding|that mention|mentioning)\s+(.*)$/i)) ||
        (m = t.match(/^(?:show|display|see|view|get|pull up|bring up|where is|where's|what about)\s+(?:me\s+)?(.*)$/i)))
      return { intent: 'search', query: cleanTarget(m[1]) };

    // "I need to call mom" -> a new task
    if ((m = original.match(/^(?:i need to|i have to|i've got to|i got to|i gotta|i must|i should|don't forget to|do not forget to|need to|have to|gotta)\s+(.+)$/i)))
      return { intent: 'create', draft: buildDraft(m[1], now) };

    return { intent: 'unknown', text: t };
  }

  return {
    clean: clean, tidy: tidy, fixMishears: fixMishears, isHinglish: indic.isHinglish,
    accentKey: accentKey, accentFix: accentFix, fixOrdinal: fixOrdinal, extractAnyDate: extractAnyDate, correctionTail: correctionTail,
    draftFromPhrase: draftFromPhrase, deadlineOf: deadlineOf, fixTypos: fixTypos, extractGoal: extractGoal, dayCount: dayCount, findFilters: findFilters, chatCommand: chatCommand, understoodText: understoodText, parseOffRule: parseOffRule,
    extractRepeat: extractRepeat, extractSchedule: extractSchedule, isMonthDayHit: isMonthDayHit, isOnce: isOnce, isNoEnd: isNoEnd, nextOccurrence: nextOccurrence, isNthWeekday: isNthWeekday,
    /** which language a sentence was spoken in: 'gu', 'hi' or 'en' */
    spokenLang: function (t) {
      var s = indic.detect(t);
      if (s === 'gu' || (s === 'hi' && indic.looksGujarati(t))) return 'gu';
      if (indic.isHinglish(t)) return indic.looksGujarati(indic.romanToDev(t)) ? 'gu' : 'hi';
      if (s === 'hi') return 'hi';
      return 'en';
    }, capitalize: capitalize, stripPolite: stripPolite,
    extractDateTime: extractDateTime, resolveDue: resolveDue, formatDue: formatDue, formatTime: formatTime,
    cleanTarget: cleanTarget, isPronoun: isPronoun, parseIndex: parseIndex, isYes: isYes, isNo: isNo,
    buildDraft: buildDraft, fieldOf: fieldOf, parseCommand: parseCommand, startOfDay: startOfDay
  };
});
