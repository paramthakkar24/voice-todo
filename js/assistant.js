/*
 * assistant.js — the conversation manager. Takes recognised speech, performs the
 * matching task operation on the store and returns what to say / show, in the
 * active language (English, Hindi or Gujarati).
 * Keeps short-term state for confirmations, clarifications and "it" references.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./nlu.js'), require('./matcher.js'), require('./i18n.js'));
  else (root.VT = root.VT || {}).assistant = factory(root.VT.nlu, root.VT.matcher, root.VT.i18n);
})(typeof self !== 'undefined' ? self : this, function (nlu, matcher, i18n) {
  'use strict';

  var STRONG_INTENTS = { help: 1, stop: 1, cancel: 1, list: 1, clearSearch: 1, search: 1, create: 1, delete: 1, language: 1,
    agenda: 1, status: 1, nextHoliday: 1, miss: 1, extend: 1 };
  var SPOKEN_LIMIT = 5;

  // a "title" that is really just a (misheard) command word, e.g. "Ad" from "ad task"
  var JUNK_TITLE = /^(?:ad|ads|add|at|had|and|odd|ed|task|tasks|tusk|desk|new|new task|a task|a new task|todo|item|it|this|that|टास्क|काम|नया टास्क|ટાસ્ક|કામ|નવું ટાસ્ક|નવો ટાસ્ક|एड|ऐड|ऍड|એડ|ઍડ)$/i;
  var STATUS_REF = /^(?:(pending|open|incomplete|unfinished|remaining|पेंडिंग|बाकी|अधूरा|अधूरे|બાકી|પેન્ડિંગ|અધૂરું|અધૂરા)|(completed?|done|finished|पूरा|पूरे|पूरी|कंप्लीटेड|कंप्लीट|પૂરું|પૂરા|પૂરાં|કમ્પ્લીટ|પૂર્ણ))(?:\s+(?:one|ones|task|tasks|item|वाला|वाले|वाली|टास्क|વાળું|વાળા|ટાસ્ક))?$/i;

  var COMMAND_WORDS = /^(?:add|remove|delete|update|change|edit|search|find|show|list|complete|done|pending|task|tasks|yes|no|ok|okay|ऐड|एड|रिमूव|डिलीट|अपडेट|चेंज|एडिट|सर्च|फाइंड|शो|लिस्ट|कंप्लीट|कम्प्लीट|डन|पेंडिंग|टास्क|यस|एस|येस|नो|ओके|એડ|રિમૂવ|ડિલીટ|અપડેટ|ચેન્જ|સર્ચ|કમ્પ્લીટ|ડન|પેન્ડિંગ|ટાસ્ક)$/i;
  function onlyCommandWords(title) {
    var words = String(title).toLowerCase().split(/\s+/).filter(Boolean);
    return words.length > 0 && words.every(function (w) { return COMMAND_WORDS.test(w); });
  }

  var STATUS_PREFIX = /^(?:(pending|open|incomplete|unfinished|remaining|पेंडिंग|बाकी|अधूरा|अधूरे|બાકી|પેન્ડિંગ|અધૂરું|અધૂરા)|(completed?|done|finished|पूरा|पूरे|पूरी|कंप्लीटेड|कंप्लीट|પૂરું|પૂરા|પૂરાં|કમ્પ્લીટ|પૂર્ણ))\s+(.+)$/i;

  function createAssistant(opts) {
    var store = opts.store;
    var now = opts.now || function () { return new Date(); };
    var state = { pending: null, lastTaskId: null, lang: opts.lang || 'en', replyLang: null, view: { filter: 'all', query: '', resultIds: null } };

    // Memory: remember the task we last talked about, so "this task" / "it" still works after a refresh.
    var MEMORY_KEY = 'voice-todo.memory';
    var memory = opts.memory || null;
    try {
      var saved = memory && JSON.parse(memory.getItem(MEMORY_KEY) || 'null');
      if (saved && saved.lastTaskId && store.get(saved.lastTaskId)) state.lastTaskId = saved.lastTaskId;
      if (saved && saved.notices) state.notices = saved.notices;
    } catch (e) { /* no memory available */ }
    /* ---------------- learning: "that means …", "when I say X, do Y", and what it didn't understand ---------------- */
    var LEARN_KEY = 'voice-todo.learned';
    // phrases: taught ("that means …"); unknown: not understood; known: confirmed as a task or not; history: the last 100 exchanges
    var learned = { phrases: {}, unknown: [], known: {}, history: [] };
    try {
      var savedL = memory && JSON.parse(memory.getItem(LEARN_KEY) || 'null');
      if (savedL && savedL.phrases) learned = { phrases: savedL.phrases, unknown: savedL.unknown || [], known: savedL.known || {}, history: savedL.history || [] };
    } catch (e) { /* nothing learned yet */ }
    function saveLearned() {
      if (!memory) return;
      try { memory.setItem(LEARN_KEY, JSON.stringify(learned)); } catch (e) { /* ignore */ }
    }
    function phraseKey(t) { return nlu.tidy(String(t || '').toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ')); }
    /** Remembers something it didn't understand (the last 30), so it can be taught later. */
    function noteUnknown(t) {
      var k = phraseKey(t);
      if (!k || k.length < 2) return;
      state.lastUnknown = t;
      learned.unknown = learned.unknown.filter(function (u) { return u !== k; }).concat([k]).slice(-30);
      saveLearned();
    }
    var TEACH_WHEN = /^when i say\s+["']?(.+?)["']?\s*(?:,\s*(?:it means|that means|i mean|then|do|means)?|\s+(?:it means|that means|i mean|it should|you should|please|then|means|do|=))\s*(.+)$/i;
    var TEACH_THAT = /^(?:no,?\s+)?(?:that|it|this)\s+means\s+(.+)$|^(?:no,?\s+)?(?:i meant|what i meant (?:is|was)|i was saying)\s+(.+)$/i;
    var LEARNED_LIST = /^(?:what (?:have|did) you learn(?:ed|t)?|what do you know|show (?:me )?what you learn(?:ed|t)|your learned (?:words|phrases)|learned phrases)$/i;
    var UNKNOWN_LIST = /^(?:what (?:didn'?t|did not|don'?t|do not) you understand|what did you miss|what (?:did|do) you not understand|show (?:me )?what you (?:didn'?t|did not) understand)$/i;
    var FORGET_RE = /^(?:forget|unlearn|stop using)\s+(?:what\s+)?["']?(.+?)["']?(?:\s+means)?$/i;

    /** Teaching and the learned phrases. Returns a reply, or null if this isn't about learning. */
    function learning(text) {
      var t = nlu.tidy(text.replace(/[.?!]+$/, ''));
      var m;
      if (LEARNED_LIST.test(t)) {
        var keys = Object.keys(learned.phrases);
        if (!keys.length) return reply(M('learnedNone'));
        return reply(M('learnedList', { list: joinAnd(keys.slice(-6).map(function (k) { return '"' + k + '" means "' + learned.phrases[k] + '"'; })) }));
      }
      if (UNKNOWN_LIST.test(t)) {
        if (!learned.unknown.length) return reply(M('unknownNone'));
        return reply(M('unknownList', { list: joinAnd(learned.unknown.slice(-5).reverse().map(function (k) { return '"' + k + '"'; })) }));
      }
      if ((m = t.match(FORGET_RE)) && learned.phrases[phraseKey(m[1])]) {
        delete learned.phrases[phraseKey(m[1])];
        saveLearned();
        return reply(M('forgotPhrase', { phrase: phraseKey(m[1]) }), { kind: 'success' });
      }
      var phrase = null, meaning = null;
      if ((m = t.match(TEACH_WHEN))) { phrase = m[1]; meaning = m[2]; }
      else if ((m = t.match(TEACH_THAT)) && state.lastUnknown) {
        meaning = m[1] || m[2];
        // "I meant 9 am" right after a task is a correction of that task, not something to learn
        if (/^(?:i meant|what i meant)/i.test(t) && !/^(?:that|it|this)\s+means/i.test(t) && nlu.extractAnyDate(meaning, now()).found && parse(meaning).intent === 'unknown') return null;
        phrase = state.lastUnknown;
      }
      if (!phrase || !meaning || phraseKey(phrase).length < 2) return null;
      var key = phraseKey(phrase), cmd = parse(meaning);
      if (phraseKey(meaning) === key) return null;
      // it had guessed a new task from that phrase: take the guess back
      if (state.guessedTaskId && phrase === state.lastUnknown) {
        var guessed = store.get(state.guessedTaskId);
        if (guessed) { store.discard ? store.discard(guessed.id) : null; if (store.get(guessed.id)) store.remove(guessed.id); }
        if (state.pending && (state.pending.taskId === state.guessedTaskId)) state.pending = null;
        state.guessedTaskId = null;
      }
      learned.phrases[key] = nlu.tidy(meaning);
      learned.unknown = learned.unknown.filter(function (u) { return u !== key; });
      saveLearned();
      // the question about the misunderstood phrase ("Should I add …?") is answered by this
      if (phrase === state.lastUnknown && state.pending && /^(?:confirmCreateGuess|more|setup)$/.test(state.pending.type)) state.pending = null;
      if (phrase === state.lastUnknown) state.suspended = [];
      state.lastUnknown = null;
      var said = M('learnedIt', { phrase: key, meaning: nlu.tidy(meaning) });
      if (cmd.intent === 'unknown' && !state.pending) return reply(said, { kind: 'success' });
      var res = handleInner(meaning);
      res.say = said + ' ' + res.say;
      return res;
    }

    function remember() {
      if (!memory) return;
      // keep only this week's holiday notices
      var keep = {};
      Object.keys(state.notices || {}).slice(-120).forEach(function (k) { keep[k] = true; });
      try { memory.setItem(MEMORY_KEY, JSON.stringify({ lastTaskId: state.lastTaskId, notices: keep })); } catch (e) { /* ignore */ }
    }

    // Replies are in English by default, whatever language is spoken.
    // With opts.replies === 'spoken' they follow the spoken language instead (en / hi / gu).
    var repliesFollowSpeech = opts.replies === 'spoken';
    // after adding a task without a time, ask when to schedule it (on by default)
    var askForSchedule = opts.askSchedule !== false;
    // "When should I set it for?" / "today or tomorrow?": off by default (no date = today); kept as an option
    var askWhen = opts.askWhen === true;
    // "did you finish it?" after the time: off by default (reminders come before and at the time only; 18 hours later it is missed)
    var askCheckIn = opts.checkIn === true;
    function rl() {
      if (!repliesFollowSpeech) return 'en';
      return state.replyLang || (state.lang === 'mix' ? 'en' : state.lang);
    }
    // Replies can have a few natural phrasings; the app picks one at random so it feels
    // like talking to a person. Without opts.vary (tests) the first phrasing is always used.
    var vary = !!opts.vary;
    function M(key, params) {
      var out = i18n.t(rl(), key, params);
      if (Array.isArray(out)) out = vary ? out[Math.floor(Math.random() * out.length)] : out[0];
      return out;
    }
    /**
     * How a task is said back: a repeating one the way it was set up ("every day from 10 AM to 7 PM",
     * "every Sunday at 6 PM"), never "today"; a deadline as "before Monday"; others by date ("tomorrow at 5 PM").
     */
    function when(task) {
      if (!task.due) return '';
      if (task.repeat) return [i18n.repeatText(task, 'en', false), clockText(task), task.repeatUntil && task.repeat !== 'dates' ? 'until ' + untilText(task) : ''].filter(Boolean).join(' ');
      return whenShort(task);
    }
    // "at 6 PM" / "from 10 AM to 7 PM"
    function clockText(task) {
      if (!task.due || !task.dueHasTime) return '';
      var start = nlu.formatTime(new Date(task.due));
      return task.dueEnd ? 'from ' + start + ' to ' + nlu.formatTime(new Date(task.dueEnd)) : 'at ' + start;
    }
    // "tomorrow at 10 AM to 7 PM"
    function endText(o) { return o.dueEnd && o.dueHasTime ? ' to ' + nlu.formatTime(new Date(o.dueEnd)) : ''; }
    // "tomorrow at 10 AM" + " to 7 PM" reads "tomorrow from 10 AM to 7 PM"
    function withEnd(f, d) { var e = endText(d); return e ? f.replace(/ at (?!.* at )/, ' from ') + e : f; }
    function whenOf(d) { return withEnd(i18n.formatDue(d.due, d.dueHasTime, now(), rl()), d); }
    // date/time only (no repeat details) — for lists and "which one?", to keep replies short
    function whenShort(task) {
      if (!task.due) return '';
      return (task.deadline && !task.repeat ? task.deadline + ' ' : '') + withEnd(i18n.formatDue(task.due, task.dueHasTime, now(), rl()), task);
    }

    function reply(say, extra) {
      var r = { say: say, kind: 'info' };
      if (extra) Object.keys(extra).forEach(function (k) { r[k] = extra[k]; });
      return r;
    }
    function getView() {
      return { filter: state.view.filter, query: state.view.query, resultIds: state.view.resultIds ? state.view.resultIds.slice() : null };
    }
    function resetView() { state.view = { filter: 'all', query: '', resultIds: null }; }
    function parse(text) { return nlu.parseCommand(text, now(), state.lang); }

    function describe(task, withAdded) {
      var parts = ['"' + task.title + '"'];
      if (task.due) parts.push(M('descDue', { when: when(task) }));
      else if (withAdded) parts.push(M('descAdded', { when: i18n.formatDue(task.createdAt, true, now(), rl()) }));
      if (task.completed) parts.push(M('descDone'));
      return parts.join(', ');
    }

    /* ---------------- operations ---------------- */

    /* ---------------- "gym at 7": morning or evening? ---------------- */

    var AM_HINT = /\b(?:breakfast|morning|wake|wake up|alarm|sunrise|school|college|commute|pray|prayer|puja|pooja|namaz|newspaper|milk delivery)\b/i;
    var PM_HINT = /\b(?:dinner|supper|party|movie|night|evening|drinks|bar|club|date night|tv|bedtime|sleep|bed|late|tonight|after work|after office)\b/i;
    /**
     * A time said without AM / PM ("at 7"): 'am', 'pm', 'ask' (both still ahead and nothing says which) or null (not ambiguous).
     * 1-5 o'clock is the afternoon; "breakfast at 8" is morning, "dinner at 8" evening; past this morning's time means evening.
     */
    function ampmOf(p, title) {
      if (!p || !p.time || !p.time.amb || p.end) return null;   // a range ("9 to 6") already knows
      var h = p.time.h > 12 ? p.time.h - 12 : p.time.h;
      if (h === 0 || h === 12) return null;
      if (AM_HINT.test(title)) return 'am';
      if (PM_HINT.test(title)) return 'pm';
      if (h <= 5) return 'pm';
      var day = p.date ? new Date(p.date.y, p.date.m, p.date.d) : nlu.startOfDay(now());
      var morning = new Date(day); morning.setHours(h, p.time.min || 0, 0, 0);
      if (morning <= now()) return 'pm';                // this morning's 7 is gone: 7 PM
      return askForSchedule ? 'ask' : null;             // both ahead: ask (with no questions: the next one comes)
    }
    /** The clock picked AM/PM by itself ("7" said at noon -> 7 PM): remembered on the task, so "tomorrow" can ask again. */
    function isAmPmGuess(p, title) {
      if (!p || !p.time || !p.time.amb || p.end) return false;
      var h = p.time.h > 12 ? p.time.h - 12 : p.time.h;
      return h >= 6 && h <= 11 && !AM_HINT.test(title || '') && !PM_HINT.test(title || '');
    }
    /** After the day changed: if the guessed time could now be morning or evening, ask. Returns a reply or null. */
    function askAmPmAfterDayChange(task, asked) {
      if (!task || !task.ampmGuess || !task.dueHasTime || !askForSchedule) return null;
      var d = new Date(task.due), base = d.getHours() % 12;
      var morning = new Date(d); morning.setHours(base, d.getMinutes(), 0, 0);
      if (morning <= now()) return null;                // only the evening is left: keep it
      state.pending = { type: 'askAmPm', taskId: task.id, mode: 'retime', asked: asked || {} };
      return reply(M('askAmPmDay', { title: task.title, day: i18n.formatDue(nlu.startOfDay(d).toISOString(), false, now(), 'en'),
        h: nlu.formatTime(new Date(2026, 0, 1, base || 12, d.getMinutes())).replace(/ [AP]M$/, '') }), { kind: 'clarify', highlightIds: [task.id] });
    }

    function setAmPm(p, which) {
      var base = p.time.h > 12 ? p.time.h - 12 : p.time.h;
      p.time = { h: which === 'pm' ? base + 12 : base, min: p.time.min || 0 };
      return p;
    }
    // "morning" / "am" / "subah" -> am, "evening" / "pm" / "night" / "shaam" -> pm
    function ampmAnswer(t) {
      if (/\b(?:morning|am|a\.?m\.?|subah|savare|savar|early|before noon|forenoon|din me|din mein)\b/i.test(t)) return 'am';
      if (/\b(?:evening|pm|p\.?m\.?|night|afternoon|tonight|shaam|sham|raat|sanje|saanje|ratre|later|after work)\b/i.test(t)) return 'pm';
      return null;
    }

    function doCreate(draft, skipDuplicate) {
      if (draft.title && (JUNK_TITLE.test(nlu.tidy(draft.title)) || onlyCommandWords(draft.title))) draft.title = '';
      if (!draft.title) {
        state.pending = { type: 'askTitle', draft: draft };
        return reply(M('askTitle'), { kind: 'clarify' });
      }
      if (!skipDuplicate) {
        var key = matcher.normTitle(draft.title);
        var dup = store.all().filter(function (t) { return matcher.normTitle(t.title) === key; })[0];
        if (dup) {
          state.pending = { type: 'confirmDuplicate', draft: draft };
          return reply(M('duplicate', { title: dup.title, done: dup.completed }), { kind: 'confirm', highlightIds: [dup.id] });
        }
      }
      var madeTime = breakInsideTask(draft);
      if (madeTime) return madeTime;
      // "gym at 7" early in the morning, or "gym tomorrow at 7": ask morning or evening
      var ap = ampmOf(draft.parsed, draft.title);
      if (ap === 'ask') {
        state.pending = { type: 'askAmPm', draft: draft, skipDuplicate: true };
        return reply(M('askAmPm', { title: nlu.capitalize(nlu.extractRepeat(draft.title, true).rest || draft.title), h: nlu.formatTime(new Date(2026, 0, 1, draft.parsed.time.h % 12 || 12, draft.parsed.time.min || 0)).replace(/ [AP]M$/, '') }), { kind: 'clarify' });
      }
      // picked by the clock, not by words like "dinner" (kept, so a later "tomorrow" can ask)
      var guessAmPm = isAmPmGuess(draft.parsed, draft.title);
      if (ap) setAmPm(draft.parsed, ap);
      // "every day", "weekdays", "every Monday", "for 30 days", "roz", "દરરોજ" inside the sentence
      var rep = draft.repeat || nlu.extractRepeat(draft.title, true);
      var title = draft.title;
      if (!draft.repeat && (rep.repeat || rep.days)) title = nlu.capitalize(rep.rest) || draft.title;
      var d = nlu.resolveDue(draft.parsed, now(), null);
      // a date or time that has already gone ("yesterday", "today at 9 am" at 10:30)
      var past = d && isPast(d) && !(rep.repeat || rep.days);
      if (past && !askForSchedule) { d = futureVersion(d); past = false; }   // no questions: the next time it comes round
      var task = store.add({
        title: title, description: draft.description || (draft.goal && d ? goalNote(draft.goal, d.due) : ''),
        due: d && !past ? d.due : null, dueHasTime: d && !past ? d.dueHasTime : false, dueEnd: d && !past ? d.dueEnd : null,
        deadline: d && !past && draft.deadline ? draft.deadline : null,   // pay bill before Monday
        ampmGuess: !!(guessAmPm && d && d.dueHasTime),
        dayGuess: !!(d && d.dueHasTime && draft.parsed && !draft.parsed.date && !(rep.repeat || rep.days) && !draft.repeat),
        goal: draft.goal || null,                                         // "learn guitar in 2 months"
        draft: askForSchedule   // not on the list until the user is done adding details
      }, now());
      if (past && askForSchedule) { state.lastTaskId = task.id; return askPastFix(task, d, { when: true }); }
      if (rep.repeat || rep.days) task = applyRepeat(task, rep);
      if (draft.schedule) task = applySchedule(task, draft.schedule);
      // no date said: today (no "today, tomorrow or every day?" question); a date said is used as it is
      if (askForSchedule && !askWhen && !task.due && !task.repeat) task = store.update(task.id, { due: nlu.startOfDay(now()).toISOString(), dueHasTime: false }, now());
      state.lastTaskId = task.id;
      resetView();
      if (!task.draft) return reply(addedText(task), { kind: 'success', changedId: task.id });
      return startSetup(task, M('drafted', { title: task.title, when: when(task), verb: draft.verb }));
    }

    /** Chosen dates of every month (1st, 15th…): starts on the next of those dates. */
    function setMonthDays(task, days) {
      var list = days.map(Number).filter(function (n, i, a) { return n >= 1 && n <= 31 && a.indexOf(n) === i; }).sort(function (a, b) { return a - b; });
      if (list.length === 1) return applyRepeat(task, { repeat: 'monthly', monthDay: list[0] });
      var base = task.due ? new Date(task.due) : nlu.startOfDay(now()), g = 0;
      if (base < nlu.startOfDay(now())) base = nlu.startOfDay(now());
      while ((!nlu.isMonthDayHit(base, list) || (task.dueHasTime && base <= now())) && ++g < 400) base.setDate(base.getDate() + 1);
      return store.update(task.id, { repeat: 'monthdays', repeatDays: list, repeatNth: null, monthDay: null, due: base.toISOString(), dueHasTime: !!task.dueHasTime }, now());
    }

    /** "on 5th, 7th and 12th", "from 1st to 10th", "this week only", "until the end of the month", "every year" */
    function applySchedule(task, s) {
      var day = function (k) { var p = k.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); };
      if (s.yearly && task.due) task = applyRepeat(task, { repeat: 'yearly' });
      if (s.monthDays && s.monthDays.length > 1) task = setMonthDays(task, s.monthDays);
      if (s.dates && s.dates.length > 1 && task.due) {
        task = store.update(task.id, { repeat: 'dates', repeatDays: s.dates.slice(), repeatNth: null, monthDay: null, repeatUntil: dayIso(day(s.dates[s.dates.length - 1])) }, now());
      }
      if (s.range && task.due) {
        if (!task.repeat) task = applyRepeat(task, { repeat: 'daily' });
        task = store.update(task.id, { repeatUntil: dayIso(day(s.range.to)) }, now());
      }
      if (s.until) {
        if (!task.repeat) task = applyRepeat(task, { repeat: 'daily' });
        var base = task.due ? new Date(task.due) : now(), end;
        if (s.until === 'week') { end = nlu.startOfDay(base); end.setDate(end.getDate() + (7 - end.getDay()) % 7); }
        else if (s.until === 'year') end = new Date(base.getFullYear(), 11, 31);
        else end = new Date(base.getFullYear(), base.getMonth() + 1, 0);
        task = store.update(task.id, { repeatUntil: dayIso(end) }, now());
      }
      return task;
    }

    // "2-month goal, finish by February 3, 2027"
    function goalNote(label, dueIso) {
      return label.replace(/ (\w+?)s?$/, '-$1') + ' goal, finish by ' + new Date(dueIso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    }

    /* ---------------- setting up a new task: when? repeat? how long? breaks? ---------------- */

    var NO_TIME = /^(?:no|nope|no time|no date|none|skip|skip it|later|not now|leave it|nothing|anytime|any time|whenever|no need|nahi|nahin|nhi|na|koi time nahi|koi nahi|baad mein|baad me|rehne do|chhodo|pachi|nathi|kai nahi|नहीं|ना|बाद में|रहने दो|कोई टाइम नहीं|ના|નહીં|પછી|રહેવા દો)(?:\s+(?:thanks|thank you|please|time|date))?$/i;
    // "not for now", "not today", "maybe later", "abhi nahi": skip this for now (it can be added later)
    var NOT_NOW = /^(?:(?:no|nope|na|nahi|nahin)[\s,]+)?(?:not\s+(?:for\s+)?now|not\s+for|not\s+right(?:\s+now)?|not\s+today|not\s+yet|not\s+now\s+thanks|maybe\s+later|later|later\s+on|some\s+other\s+time|another\s+time|i'?ll\s+(?:add|do|tell)\s+(?:it\s+)?later|will\s+add\s+later|abhi\s+(?:nahi|nahin|nhi)|abhi\s+nahi\s+baad\s+(?:mein|me)|baad\s+(?:mein|me)(?:\s+(?:karunga|karungi|bataunga|add\s+karunga))?|hamna\s+nahi|pachi(?:\s+karish)?|अभी\s+नहीं|बाद\s+में|હમણાં\s+નહીં|પછી)(?:[\s,]+(?:thanks|thank you|please|ji))?$/i;

    var WORK_LIKE = /(?:^|\s)(?:job|work|working|office|duty|shift|naukri|college|school|class|classes|lecture|lectures|study|studies|studying|tuition|coaching|ऑफिस|नौकरी|ड्यूटी|जॉब|कॉलेज|स्कूल|पढ़ाई|पढाई|ઓફિસ|નોકરી|ડ્યુટી|જોબ|કોલેજ|સ્કૂલ|ભણવાનું)(?=\s|$)/i;
    var BREAK_KINDS = [
      { re: /lunch|launch|lanch|khana|khaana|jaman|jamvanu|लंच|खाना|જમવાનું|લંચ/i, title: 'Lunch break', h: 13, m: 0, len: 30 },
      { re: /tea|chai|chay|coffee|cofee|चाय|कॉफी|ચા|કોફી/i, title: 'Tea break', h: 16, m: 0, len: 15 },
      { re: /breakfast|nashta|nasta|नाश्ता|નાસ્તો/i, title: 'Breakfast', h: 9, m: 0, len: 30 },
      { re: /dinner|डिनर|ડિનર/i, title: 'Dinner', h: 20, m: 0, len: 45 },
      { re: /break|rest|aaram|आराम|આરામ|ब्रेक|બ્રેક/i, title: 'Break', h: 11, m: 0, len: 15 }
    ];

    function dayIso(d) { return nlu.startOfDay(d).toISOString(); }

    /** Applies "every day / weekdays / every Monday / for N days" to a task. */
    function applyRepeat(task, rep) {
      var patch = {};
      var base = task.due ? new Date(task.due) : nlu.startOfDay(now());
      if (rep.repeat) {
        patch.repeat = rep.repeat;
        if (rep.repeat === 'weekly' && rep.weekday != null) {
          while (base.getDay() !== rep.weekday || base < nlu.startOfDay(now())) base.setDate(base.getDate() + 1);
        }
        if (rep.repeat === 'days' && rep.weekdays && rep.weekdays.length) {
          // "Monday and Sunday": start on the first of those days from today on
          patch.repeatDays = rep.weekdays.slice();
          while (rep.weekdays.indexOf(base.getDay()) < 0 || base < nlu.startOfDay(now())) base.setDate(base.getDate() + 1);
        }
        if (rep.repeat === 'weekdays') while (base.getDay() === 0 || base.getDay() === 6) base.setDate(base.getDate() + 1);
        if (rep.repeat === 'nth' && rep.nth && rep.weekday != null) {
          // "2nd and 4th Saturday": the first such day from today on
          patch.repeatNth = rep.nth.slice();
          patch.repeatDays = [rep.weekday];
          while (!nlu.isNthWeekday(base, rep.nth, rep.weekday) || base < nlu.startOfDay(now())) base.setDate(base.getDate() + 1);
        }
        if (rep.repeat === 'monthly' && rep.monthDay) {
          // "5th of every month": this month's 5th if still ahead, else next month's
          patch.monthDay = rep.monthDay;
          var thisMonth = new Date(base.getFullYear(), base.getMonth(), Math.min(rep.monthDay, new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate()), base.getHours(), base.getMinutes());
          if (thisMonth < nlu.startOfDay(now())) thisMonth = new Date(base.getFullYear(), base.getMonth() + 1, Math.min(rep.monthDay, new Date(base.getFullYear(), base.getMonth() + 2, 0).getDate()), base.getHours(), base.getMinutes());
          base = thisMonth;
        }
        // "every day at 9 am" said at 10:30: start with the next one, not one already gone
        var guard = 0;
        while (task.dueHasTime && base <= now() && ++guard < 400) {
          var nb = nlu.nextOccurrence(base.toISOString(), rep.repeat, base, patch.repeatDays || task.repeatDays,
            { nth: patch.repeatNth || task.repeatNth, monthDay: patch.monthDay || task.monthDay });
          if (!nb) break;
          base = nb;
        }
        if (!task.due || base.getTime() !== new Date(task.due).getTime()) { patch.due = base.toISOString(); patch.dueHasTime = !!task.dueHasTime; }
      }
      if (rep.days) {
        var end = nlu.startOfDay(base);
        end.setDate(end.getDate() + rep.days - 1);
        patch.repeatUntil = dayIso(end);
        if (!task.repeat && !patch.repeat) { patch.repeat = 'daily'; }
        if (!task.due && !patch.due) { patch.due = base.toISOString(); patch.dueHasTime = false; }
      }
      if (patch.due && task.due && task.dueEnd) patch.dueEnd = shiftEnd(task, patch.due);
      return store.update(task.id, patch, now());
    }

    var ANY_TIME = /^(?:any ?time|all day|whole day|full day|no fixed time|pura din|poora din|aakho divas|kabhi bhi|kyare pan)$/i;

    /** Puts a time ("10 AM to 7 PM") on a task. A repeating one keeps its days and starts from the next one still ahead. */
    function setClock(task, pd) {
      var d = nlu.resolveDue(pd, now(), null), s = new Date(d.due);
      if (!task.repeat || pd.date) {
        if (isPast(d)) d = futureVersion(d);
        return store.update(task.id, { due: d.due, dueHasTime: d.dueHasTime, dueEnd: d.dueEnd || null }, now());
      }
      var base = task.due ? new Date(task.due) : nlu.startOfDay(now());
      base.setHours(s.getHours(), s.getMinutes(), 0, 0);
      // "9 am" for a 10-to-7 task keeps its length (9 to 6)
      var len = d.dueEnd ? new Date(d.dueEnd) - s : task.dueEnd && task.dueHasTime ? new Date(task.dueEnd) - new Date(task.due) : 0;
      var end = len > 0 ? new Date(base.getTime() + len) : null;
      task = store.update(task.id, { due: base.toISOString(), dueHasTime: true, dueEnd: end ? end.toISOString() : null }, now());
      return applyRepeat(task, { repeat: task.repeat });
    }

    // words that only say *which* detail is meant: "work time 10 to 7", "every day time 10 to 7", "office timing 9 to 6"
    var FOCUS_FILL = /(?:^|\s)(?:yes|yeah|haan|ha|ok|okay|time|times|timing|timings|hours|hour|schedule|samay|samai|taim|its|it's|it|is|will be|should be|for it|for this|this task|that task|the task|task|ka|ki|ke|hai|hoga|che|chhe|nu|no|ni|का|की|के|है|समय|टाइम|ટાઈમ|ટાઇમ|સમય|નો|નું|છે)(?=\s|$)/gi;
    function focusText(task, t) {
      var out = ' ' + withoutTitle(task, t) + ' ';
      return nlu.tidy(out.replace(FOCUS_FILL, ' ').replace(FOCUS_FILL, ' '));
    }
    /** The words of `t` that are not the task's own name ("work time 10 to 7" for "Work" -> "time 10 to 7"). */
    function withoutTitle(task, t) {
      var out = ' ' + t + ' ';
      if (task && task.title) {
        nlu.tidy(task.title).toLowerCase().split(/\s+/).forEach(function (w) {
          if (w.length >= 3) out = out.replace(new RegExp('(^|\\s)' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=\\s|$)', 'gi'), ' ');
        });
      }
      return nlu.tidy(out);
    }

    // keep a "10 AM to 7 PM" task's length when its date moves
    function shiftEnd(task, newDueIso) {
      return new Date(new Date(newDueIso).getTime() + (new Date(task.dueEnd) - new Date(task.due))).toISOString();
    }

    function hasBreaks(task) { return store.all().some(function (t) { return t.parentId === task.id; }); }

    // Keep it short: only ask "When?" (no time given) and, for a repeating work task, about breaks.
    // Repeat and end date are taken from what the user says ("every day", "for 30 days"), never asked.
    function nextQuestion(task, asked) {
      if (!askForSchedule || asked.stop) return null;
      // by default no "When?" and no "today or tomorrow?": no date = today, "gym at 7" = its next 7
      if (askWhen && !task.due && !asked.when) return 'when';
      // "every day" / "every Sunday" with no time: ask once what time ("10 AM to 7 PM", or "any time")
      if (task.repeat && !task.dueHasTime && !asked.time) return 'time';
      if (askWhen && task.dayGuess && !task.repeat && task.dueHasTime && !asked.day) return 'day';
      return null;
    }

    // Breaks are offered at the end, for work-type tasks or anything 4+ hours long ("10 AM to 7 PM").
    function wantsBreaks(task, asked) {
      if (!task || task.parentId || asked.breaks || hasBreaks(task)) return false;
      var long = task.due && task.dueEnd && (new Date(task.dueEnd) - new Date(task.due)) >= 4 * 3600000;
      return long || WORK_LIKE.test(' ' + task.title + ' ');
    }

    function question(step, task) {
      if (step === 'when') return M('askSchedule');
      if (step === 'time') return M('askTime', { title: task.title });
      if (step === 'day') {
        var guess = i18n.formatDue(nlu.startOfDay(new Date(task.due)).toISOString(), false, now(), 'en');
        return M('askDay', { title: task.title, clock: clockText(task), guess: guess, other: guess === 'today' ? 'tomorrow' : 'another day' });
      }
      if (step === 'repeat') return M('askRepeat', { title: task.title });
      if (step === 'end') return M('askRepeatEnd');
      if (step === 'leave') return M('askLeave');
      return M('askBreaks', { title: task.title });
    }

    /** Says `said`, then asks the next setup question for the task (if any). */
    function startSetup(task, said, asked) {
      asked = asked || {};
      var step = nextQuestion(task, asked);
      if (!step) {
        state.pending = null;
        if (askForSchedule && !asked.stop) {
          // leave room to add more, one detail at a time ("every day", "for a month", "lunch at 1")
          state.pending = { type: 'more', taskId: task.id, asked: asked };
          return reply(said + ' ' + M('anythingElse'), { kind: 'success', changedId: task.id });
        }
        return reply(said, { kind: 'success', changedId: task.id });
      }
      asked[step] = true;
      state.pending = { type: 'setup', step: step, taskId: task.id, asked: asked, tries: 0 };
      // the day question already says the time: no "Got it, today at 7 PM." before it
      return reply((step === 'day' ? '' : said + ' ') + question(step, task), { kind: 'clarify', changedId: task.id });
    }

    function retrySetup(p, task, text) {
      if (p.tries < 1) {
        state.pending = { type: 'setup', step: p.step, taskId: task.id, asked: p.asked, tries: p.tries + 1, brk: p.brk, suggest: p.suggest };
        var again = p.step === 'repeat' ? M('askRepeatAgain') : p.step === 'breakTime'
          ? M('askBreakTime', { title: p.brk.title, work: task.title, suggest: nlu.formatTime(new Date(p.suggest.due)) + ' to ' + nlu.formatTime(new Date(p.suggest.dueEnd)) })
          : question(p.step, task);
        return reply(M('retrySetup') + ' ' + again, { kind: 'clarify', highlightIds: [task.id] });
      }
      p.asked.stop = true;
      return finishDraft(task);
    }

    /** The middle of the work hours for a break of `len` minutes, on the half hour ("10 AM – 7 PM" -> 2:30 PM). */
    function middleSlot(task, len) {
      var s = new Date(task.due), e = task.dueEnd ? new Date(task.dueEnd) : new Date(s.getTime() + 8 * 3600000);
      var mid = new Date(s.getTime() + (e - s) / 2 - len * 30000);
      mid.setMinutes(Math.round(mid.getMinutes() / 30) * 30, 0, 0);
      if (mid < s) mid = new Date(s);
      return { due: mid.toISOString(), dueEnd: new Date(mid.getTime() + len * 60000).toISOString() };
    }

    /** After breaks: a repeating job without days off is asked about leave; otherwise the task is added. */
    function afterBreaks(task, asked, said) {
      task = store.get(task.id);
      var kids = store.childrenOf(task.id);
      var hasOff = (task.offDays || []).length || (task.offNth || []).length || (task.skipDates || []).length;
      if (task.repeat && !asked.leave && !hasOff && WORK_LIKE.test(' ' + task.title + ' ')) {
        asked.leave = true;
        state.pending = { type: 'setup', step: 'leave', taskId: task.id, asked: asked, tries: 0 };
        return reply((said || (kids.length ? M('breaksNoted', { list: breaksText(kids) }) : M('noBreaks'))) + ' ' + M('askLeave'), { kind: 'clarify', changedId: task.id });
      }
      return finishDraft(task, said && said !== M('noBreaks') ? said : '');
    }

    function parseBreaks(t, task) {
      var base = task.due ? new Date(task.due) : nlu.startOfDay(now());
      var made = [];
      t.split(/\s*(?:,|\band\b|\baur\b|और|અને|\bane\b|\+|\bthen\b)\s*/i).forEach(function (seg) {
        var kind = BREAK_KINDS.filter(function (k) { return k.re.test(seg); })[0];
        if (!kind) return;
        var pd = nlu.extractAnyDate(seg, now());
        var at = nlu.startOfDay(base);
        if (pd.time) at.setHours(pd.time.h, pd.time.min, 0, 0); else at.setHours(kind.h, kind.m, 0, 0);
        var end = new Date(at.getTime() + kind.len * 60000);
        if (pd.end) { end = new Date(at); end.setHours(pd.end.h, pd.end.min, 0, 0); if (end <= at) end = new Date(at.getTime() + kind.len * 60000); }
        made.push({ title: kind.title, due: at.toISOString(), dueEnd: end.toISOString(), timed: !!pd.time, len: kind.len });
      });
      return made;
    }

    function setupAnswer(p, text) {
      var task = store.get(p.taskId);
      state.pending = null;
      if (!task) return null;
      var t = nlu.tidy(nlu.stripPolite(nlu.clean(text)));
      var cmd = parse(t);
      if (cmd.intent === 'cancel') return dropDraft(task);
      if (cmd.intent === 'stop') { addDraftNow(task); return execute(cmd); }
      // "any time" / "no time" answers the time question (not a search for "time")
      if (p.step === 'time' && (NO_TIME.test(t) || ANY_TIME.test(t) || NOT_NOW.test(t))) { state.lastTaskId = task.id; return startSetup(task, M('noTimeOk'), p.asked); }
      // "add time 10 to 7", "add work time tomorrow": still this task, not a new one called "Time"
      if (cmd.intent === 'create' && aboutThisTask(task, cmd)) {
        var det0 = detailsFor(task, t, false, p.asked);
        if (det0 && det0.response) return det0.response;
        if (det0) { p.asked[p.step] = true; return startSetup(det0.task, M('moreAdded', { parts: det0.parts.join(', ') }), p.asked); }
      }
      // a different command ("show my tasks", "delete milk"): add this task first, then go ahead
      var breakAnswer = p.step === 'breaks' && parseBreaks(t, task).length;
      if (!breakAnswer && (STRONG_INTENTS[cmd.intent] || cmd.intent === 'update' || cmd.intent === 'complete' || cmd.intent === 'uncomplete')) {
        addDraftNow(task);
        suspend(p);                                    // ask it again once the other command is done
        return execute(cmd);
      }
      state.lastTaskId = task.id;
      var asked = p.asked, said, rep, pd;

      if (p.step === 'when') {
        if (NO_TIME.test(t) || NOT_NOW.test(t)) { asked.stop = true; return finishDraft(task); }
        // "10 pm… sorry, 7 pm", "no, 10 am to 7 pm": use what comes after the correction
        var corr = nlu.correctionTail(t);
        if (corr.corrected) t = corr.text;
        t = focusText(task, t) || t;     // "every day time 10 to 7", "work time 10 am to 7 pm"
        rep = nlu.extractRepeat(t, false);
        pd = nlu.extractAnyDate(rep.rest || t, now());
        if (!pd.found && !rep.repeat && !rep.days) return retrySetup(p, task, t);
        if (pd.found) {
          var apW = ampmOf(pd, task.title), guessW = isAmPmGuess(pd, task.title);
          if (apW === 'ask') {
            state.pending = { type: 'askAmPm', taskId: task.id, mode: 'when', pd: pd, rep: rep, asked: asked };
            return reply(M('askAmPm', { title: task.title, h: nlu.formatTime(new Date(2026, 0, 1, pd.time.h % 12 || 12, pd.time.min || 0)).replace(/ [AP]M$/, '') }), { kind: 'clarify' });
          }
          if (apW) setAmPm(pd, apW);
          var d = nlu.resolveDue(pd, now(), null);
          if (isPast(d) && !rep.repeat) return askPastFix(task, d, asked);
          task = store.update(task.id, { due: d.due, dueHasTime: d.dueHasTime, dueEnd: d.dueEnd, ampmGuess: !!(guessW && d.dueHasTime),
            dayGuess: !!(d.dueHasTime && !pd.date && !rep.repeat && !rep.days) }, now());
        }
        if (rep.repeat || rep.days) { task = applyRepeat(task, rep); asked.repeat = true; }
        said = M('scheduled', { title: task.title, when: when(task) });
      } else if (p.step === 'day') {
        // "today", "tomorrow", "every day", "monday", "25 december", or "ok" / "that's fine" (keep the guess)
        var corrD = nlu.correctionTail(t);
        if (corrD.corrected) t = corrD.text;
        var repD = nlu.extractRepeat(t, false), pdD = nlu.extractAnyDate(repD.rest || t, now());
        if (pdD.found && pdD.time && !pdD.date && !repD.repeat && !repD.days && justTime(pdD)) {
          // "sorry, 8 am": a new time, then the day question again
          var ap0 = ampmOf(pdD, task.title);
          if (ap0 && ap0 !== 'ask') setAmPm(pdD, ap0);
          var dT = nlu.resolveDue(pdD, now(), null);         // "10 am to 7 pm" keeps its range
          task = store.update(task.id, { due: dT.due, dueEnd: dT.dueEnd || null, dueHasTime: true }, now());
          state.pending = { type: 'setup', step: 'day', taskId: task.id, asked: asked, tries: 0 };
          return reply(M('corrected', { parts: 'changed it to ' + clockText(task).replace(/^(?:at|from) /, '') }) + ' ' + question('day', task), { kind: 'clarify', changedId: task.id });
        }
        if (repD.repeat || repD.days) {
          task = applyRepeat(store.update(task.id, { dayGuess: false }, now()), repD);
        } else if (pdD.found && pdD.date) {
          var dd = new Date(task.due), at = new Date(pdD.date.y, pdD.date.m, pdD.date.d, dd.getHours(), dd.getMinutes());
          if (pdD.time) at.setHours(pdD.time.h, pdD.time.min || 0, 0, 0);
          var lenD = task.dueEnd ? new Date(task.dueEnd) - dd : 0;
          if (at <= now()) return askPastFix(task, { due: at.toISOString(), dueHasTime: true, dueEnd: lenD ? new Date(at.getTime() + lenD).toISOString() : null }, asked);
          task = store.update(task.id, { due: at.toISOString(), dueEnd: lenD ? new Date(at.getTime() + lenD).toISOString() : null, dayGuess: false }, now());
          var amD = askAmPmAfterDayChange(task, asked);
          if (amD) return amD;
        } else if (nlu.isYes(t) || /^(?:ok|okay|fine|that'?s fine|sure|same|keep it|that|that one|as you said|whatever)$/i.test(t) || nlu.isNo(t) || NO_TIME.test(t) || NOT_NOW.test(t)) {
          task = store.update(task.id, { dayGuess: false }, now());
        } else return retrySetup(p, task, t);
        said = M('scheduled', { title: task.title, when: when(task) });
      } else if (p.step === 'time') {
        // "10 am to 7 pm", "6 baje", "time 10 to 7", "any time"
        if (NO_TIME.test(t) || ANY_TIME.test(t)) said = M('noTimeOk');
        else {
          var tt = focusText(task, nlu.correctionTail(t).text || t) || t;
          rep = nlu.extractRepeat(tt, false);
          pd = nlu.extractAnyDate(rep.rest || tt, now());
          if (!pd.found || !pd.time || !justTime(pd)) return retrySetup(p, task, t);   // "gym at 7" is not a time for "Work"
          if (rep.repeat || rep.days) task = applyRepeat(task, rep);
          task = setClock(task, pd);
          said = M('scheduled', { title: task.title, when: when(task) });
        }
      } else if (p.step === 'repeat') {
        rep = nlu.extractRepeat(t, false);
        if (!rep.repeat && nlu.isOnce(t)) { said = M('onceOk'); }
        else if (rep.repeat || rep.days) {
          pd = nlu.extractAnyDate(rep.rest, now());
          if (pd.found && pd.time) { var d2 = nlu.resolveDue(pd, now(), task); task = store.update(task.id, { due: d2.due, dueHasTime: d2.dueHasTime }, now()); }
          task = applyRepeat(task, rep);
          said = M('repeatSet', { title: task.title, label: repeatLabel(task) });
        } else return retrySetup(p, task, t);
      } else if (p.step === 'end') {
        rep = nlu.extractRepeat(t, false);
        if (rep.days) { task = applyRepeat(task, { days: rep.days }); said = M('endSet', { date: untilText(task) }); }
        else if (nlu.isNoEnd(t)) { said = M('noEndOk'); }
        else {
          pd = nlu.extractAnyDate(t.replace(/(?:^|\s)(?:till|until|up\s*to|tak|sudhi|तक|સુધી)(?=\s|$)/gi, ' '), now());
          if (!pd.found || !pd.date) return retrySetup(p, task, t);
          task = store.update(task.id, { repeatUntil: dayIso(new Date(pd.date.y, pd.date.m, pd.date.d)) }, now());
          said = M('endSet', { date: untilText(task) });
        }
      } else if (p.step === 'leave') {
        // "25 December", "25 december and 1 january", "next friday", "no"
        if (nlu.isNo(t) || NO_TIME.test(t) || DONE_MORE.test(t) || NOT_NOW.test(t)) return finishDraft(task);
        var days = [];
        t.split(/\s*(?:,|\band\b|\baur\b|और|અને|\bane\b|&)\s*/i).forEach(function (seg) {
          var dd = nlu.extractAnyDate(seg, now());
          if (dd.found && dd.date) days.push(new Date(dd.date.y, dd.date.m, dd.date.d));
        });
        if (!days.length) return retrySetup(p, task, t);
        days.forEach(function (day) {
          [task].concat(store.childrenOf(task.id)).forEach(function (x) {
            var skips = (x.skipDates || []).slice();
            if (skips.indexOf(dayKey(day)) < 0) skips.push(dayKey(day));
            store.update(x.id, { skipDates: skips }, now());
          });
        });
        task = store.get(task.id);
        var dayList = days.map(function (dd) { return i18n.formatDue(dd.toISOString(), false, now(), 'en'); });
        return finishDraft(task, M('leaveNoted', { days: dayList.length <= 1 ? dayList.join('') : dayList.slice(0, -1).join(', ') + ' and ' + dayList[dayList.length - 1] }));
      } else if (p.step !== 'breakTime') {
        var breaks = parseBreaks(t, task);
        if (!breaks.length && nlu.isYes(t)) breaks = parseBreaks('lunch', task);
        if (!breaks.length && NOT_NOW.test(t)) said = M('breaksLater', { title: task.title });
        else if (!breaks.length && (nlu.isNo(t) || NO_TIME.test(t))) said = M('noBreaks');
        else if (!breaks.length) return retrySetup(p, task, t);
        else if (breaks.length === 1 && !breaks[0].timed && task.dueHasTime) {
          // "yes" / "lunch": ask when, suggesting the middle of the work hours
          var sug = middleSlot(task, breaks[0].len);
          state.pending = { type: 'setup', step: 'breakTime', taskId: task.id, asked: asked, tries: 0, brk: { title: breaks[0].title, len: breaks[0].len }, suggest: sug };
          return reply(M('askBreakTime', { title: breaks[0].title, work: task.title, suggest: nlu.formatTime(new Date(sug.due)) + ' to ' + nlu.formatTime(new Date(sug.dueEnd)) }),
            { kind: 'clarify', highlightIds: [task.id] });
        }
        else addBreaks(task, breaks);
        return afterBreaks(task, asked, breaks.length ? null : said);
      } else if (p.step === 'breakTime') {
        // "1 to 1:30", "at 2", "ok" (the suggested middle time), "not for now"
        var slot = null;
        if (NOT_NOW.test(t) || nlu.isNo(t) || NO_TIME.test(t)) return afterBreaks(task, asked, M('breaksLater', { title: task.title }));
        if (nlu.isYes(t) || /^(?:ok|okay|fine|sure|that'?s fine|sounds good|theek hai|thik hai|chalega|barabar)$/i.test(t)) slot = p.suggest;
        else {
          var bt = nlu.extractAnyDate(t, now());
          if (bt.found && bt.time) {
            var bAt = nlu.startOfDay(task.due ? new Date(task.due) : now());
            var hh = bt.time.h;
            // "at 2" during a 10-to-7 job means 2 PM
            if (hh < 12 && task.dueHasTime && new Date(task.due).getHours() > hh && hh + 12 < 24) hh += 12;
            bAt.setHours(hh, bt.time.min || 0, 0, 0);
            var bEnd = new Date(bAt.getTime() + p.brk.len * 60000);
            if (bt.end) { bEnd = new Date(bAt); var eh = bt.end.h; if (eh < 12 && eh + 12 > hh && eh < hh) eh += 12; bEnd.setHours(eh, bt.end.min || 0, 0, 0); if (bEnd <= bAt) bEnd = new Date(bAt.getTime() + p.brk.len * 60000); }
            slot = { due: bAt.toISOString(), dueEnd: bEnd.toISOString() };
          }
        }
        if (!slot) return retrySetup(p, task, t);
        addBreaks(task, [{ title: p.brk.title, due: slot.due, dueEnd: slot.dueEnd }]);
        return afterBreaks(task, asked, null);
      }
      resetView();
      return startSetup(task, said, asked);
    }

    /* ---------------- finishing a new task ---------------- */

    function addedText(task) {
      var parent = task.parentId && store.get(task.parentId);
      if (parent && !parent.draft) return M('madeTime', { title: task.title, parent: parent.title, when: task.repeat ? when(task) : whenShort(task) });
      return M('added', { title: task.title, when: when(task), desc: !!task.description });
    }

    /* ---------------- no tasks in the past ---------------- */

    function isPast(d) {
      if (!d || !d.due) return false;
      var due = new Date(d.due);
      return d.dueHasTime ? due <= now() : nlu.startOfDay(due) < nlu.startOfDay(now());
    }

    /** The same time on the next day(s) until it is still ahead ("today 9 AM" at 10:30 -> tomorrow 9 AM). */
    function futureVersion(d) {
      var due = new Date(d.due), len = d.dueEnd ? new Date(d.dueEnd) - due : 0, guard = 0;
      while (isPast({ due: due.toISOString(), dueHasTime: d.dueHasTime }) && ++guard < 800) due.setDate(due.getDate() + 1);
      return { due: due.toISOString(), dueHasTime: d.dueHasTime, dueEnd: d.dueEnd ? new Date(due.getTime() + len).toISOString() : null };
    }

    /** "Today at 9 AM has already passed. Should I set it for tomorrow at 9 AM instead?" */
    function askPastFix(task, d, asked) {
      var s = futureVersion(d);
      state.pending = { type: 'pastFix', taskId: task.id, suggestion: s, asked: asked || {} };
      return reply(M('pastTime', { when: whenOf(d), suggest: whenOf(s) }), { kind: 'confirm', highlightIds: [task.id] });
    }

    function pastFixAnswer(p, text) {
      var task = store.get(p.taskId);
      state.pending = null;
      if (!task) return reply(M('gone'));
      var t = nlu.tidy(nlu.stripPolite(nlu.clean(text)));
      var use = null;
      if (nlu.isYes(t)) use = p.suggestion;
      else {
        // they gave another time instead ("no, 6 pm", "Monday at 9")
        var pd = nlu.extractAnyDate(nlu.correctionTail(t).text || t, now());
        if (justTime(pd)) {
          var d = nlu.resolveDue(pd, now(), task.due ? task : null);
          if (isPast(d)) return askPastFix(task, d, p.asked);
          use = d;
        }
      }
      if (use) {
        task = store.update(task.id, { due: use.due, dueHasTime: use.dueHasTime, dueEnd: use.dueEnd || null }, now());
        state.lastTaskId = task.id;
        if (task.draft) return startSetup(task, M('scheduled', { title: task.title, when: when(task) }), p.asked || {});
        resetView();
        return reply(M('correctedTask', { title: task.title, parts: 'set for ' + whenShort(task) }), { kind: 'success', changedId: task.id });
      }
      if (nlu.isNo(t)) {
        if (task.draft) {
          state.pending = { type: 'setup', step: 'when', taskId: task.id, asked: p.asked || { when: true }, tries: 0 };
          return reply(M('pastAskAgain'), { kind: 'clarify' });
        }
        return reply(M('unchanged', { title: task.title }));
      }
      var cmd = parse(t);
      if (cmd.intent === 'cancel' && task.draft) return dropDraft(task);
      if (cmd.intent !== 'unknown' && cmd.intent !== 'empty') { addDraftNow(task); suspend(p); return execute(cmd); }
      state.pending = p;                                // ask again
      return reply(M('pastTime', { when: whenOf(p.suggestion), suggest: whenOf(p.suggestion) }).replace(/^.*?Should/, 'Should'), { kind: 'confirm' });
    }

    /** The user moved on to another command: add the task before running it, so lists include it. */
    function addDraftNow(task) {
      if (!task || !task.draft) return;
      task = store.finalize(task.id, now());
      state.addedFirst = addedText(task);
      state.lastTaskId = task.id;
    }

    /** "cancel" / "never mind" while setting up: don't add the task at all. */
    function dropDraft(task) {
      store.discard(task.id); // the draft and any breaks made for it
      state.pending = null;
      if (state.lastTaskId === task.id) state.lastTaskId = null;
      return reply(M('notAdded'), { kind: 'info' });
    }

    /* ---------------- "what tasks today?", "what's at 5 pm?" ---------------- */

    /** When a task happens on `day` (repeats and holidays included), its start that day; otherwise null. */
    function occurrenceOn(task, day) {
      if (!task.due || task.completed) return null;
      var target = nlu.startOfDay(day).getTime(), d = new Date(task.due), guard = 0;
      while (nlu.startOfDay(d).getTime() < target && task.repeat && ++guard < 800) {
        var n = nlu.nextOccurrence(d.toISOString(), task.repeat, d, task.repeatDays, { nth: task.repeatNth, monthDay: task.monthDay });
        if (!n) return null;
        d = n;
      }
      if (nlu.startOfDay(d).getTime() !== target || isSkipped(task, d)) return null;
      if (task.repeatUntil && nlu.startOfDay(d) > nlu.startOfDay(new Date(task.repeatUntil))) return null;
      return d;
    }

    /* ---------------- holidays coming up: "tomorrow is a holiday", "this Saturday (2nd Saturday) is off" ---------------- */

    /** Would this routine normally happen on `d` (ignoring its days off)? */
    function onPattern(task, d) {
      if (!task.repeat || task.completed) return false;
      var day0 = nlu.startOfDay(d);
      if (task.repeatUntil && day0 > nlu.startOfDay(new Date(task.repeatUntil))) return false;
      if (task.createdAt && day0 < nlu.startOfDay(new Date(task.createdAt))) return false;
      var wd = d.getDay(), days = task.repeatDays && task.repeatDays.length ? task.repeatDays : [new Date(task.due).getDay()];
      switch (task.repeat) {
        case 'daily': return true;
        case 'weekdays': return wd >= 1 && wd <= 5;
        case 'weekly': case 'days': return days.indexOf(wd) >= 0;
        case 'nth': return nlu.isNthWeekday(d, task.repeatNth || [], days[0]);
        case 'monthly': return d.getDate() === (task.monthDay || new Date(task.due).getDate());
        case 'dates': return (task.repeatDays || []).indexOf(isoKey(d)) >= 0;
        case 'yearly': var y0 = new Date(task.due); return d.getMonth() === y0.getMonth() && d.getDate() === y0.getDate();
        case 'monthdays': return nlu.isMonthDayHit(d, task.repeatDays || []);
      }
      return false;
    }
    /** Why a day is off: "holiday", "Sunday", "2nd Saturday". */
    function offReason(task, d) {
      if ((task.skipDates || []).indexOf(dayKey(d)) >= 0) return 'holiday';
      if ((task.offDays || []).indexOf(d.getDay()) >= 0) return OFF_DAY_NAMES[d.getDay()];
      // say it the way the rule says it: "2nd Saturday", or "last Friday" for a "last" rule
      var nth = Math.ceil(d.getDate() / 7);
      var r = (task.offNth || []).filter(function (x) { return x.wd === d.getDay(); })[0];
      if (r && r.n.indexOf(nth) < 0 && r.n.indexOf(-1) >= 0) return 'last ' + OFF_DAY_NAMES[d.getDay()];
      return ordinal(nth) + ' ' + OFF_DAY_NAMES[d.getDay()];
    }
    /** The next few days off for a routine, from today: [{ date, reason, label }] ("tomorrow (Sunday)"). */
    function upcomingOff(task, count, within) {
      var out = [], d = nlu.startOfDay(now());
      for (var i = 0; i < (within || 31) && out.length < (count || 1); i++, d.setDate(d.getDate() + 1)) {
        if (!onPattern(task, d) || !isSkipped(task, d)) continue;
        var reason = offReason(task, d);
        out.push({ date: new Date(d), reason: reason, label: dayLabel(new Date(d)) + (reason === 'holiday' || dayLabel(new Date(d)).indexOf(reason) >= 0 ? '' : ' (' + reason + ')') });
      }
      return out;
    }
    // "today", "tomorrow", "this Saturday", "Saturday, December 19"
    function dayLabel(d) {
      var diff = Math.round((nlu.startOfDay(d) - nlu.startOfDay(now())) / 86400000);
      if (diff === 0) return 'today';
      if (diff === 1) return 'tomorrow';
      if (diff < 7) return 'this ' + OFF_DAY_NAMES[d.getDay()];
      return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
    }

    function doNextHoliday() {
      var routines = store.ordered(now()).filter(function (t) { return t.repeat && !t.completed; });
      var items = [];
      routines.forEach(function (t) {
        var offs = upcomingOff(t, 2, 62);
        if (offs.length) items.push(M('nextOffItem', { title: t.title, list: offs.map(function (o) { return o.label; }) }));
      });
      if (!items.length) return reply(M('noUpcomingOff'));
      return reply(items.slice(0, 3).join(' '), { highlightIds: routines.map(function (t) { return t.id; }) });
    }

    // reminder settings: on / off, how many minutes before; remembered in this browser
    var PREFS_KEY = 'voice-todo.prefs';
    // reminders: tasks, breaks, holidays and the morning summary can each be on or off
    var prefs = { reminders: true, remindBefore: 10, breakReminders: true, holidayReminders: true, morningBrief: true };
    try { var sp = memory && JSON.parse(memory.getItem(PREFS_KEY) || 'null'); if (sp) prefs = Object.assign(prefs, sp); } catch (e) { /* defaults */ }
    function savePrefs() { if (memory) try { memory.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) { /* ignore */ } }

    var PREF_NAMES = { reminders: 'Task reminders', breakReminders: 'Break reminders', holidayReminders: 'Holiday reminders', morningBrief: 'The morning summary' };
    function setPref(key, value) {
      if (key === 'remindBefore') { prefs.remindBefore = Math.max(0, Math.min(180, Number(value) || 0)); savePrefs(); return reply(M('remindLeadSet', { n: prefs.remindBefore }), { kind: 'success' }); }
      if (!(key in PREF_NAMES)) return reply(M('gone'));
      prefs[key] = !!value; savePrefs();
      return reply(M('prefSet', { what: PREF_NAMES[key], on: prefs[key] }), { kind: 'success' });
    }

    /** "stop reminders", "turn on reminders", "don't remind me about gym", "remind me 30 minutes before" */
    function doReminders(cmd) {
      if (cmd.kind) return setPref(cmd.kind, cmd.on);           // "stop break reminders", "turn on the morning summary"
      if (cmd.minutes) {
        prefs.remindBefore = Math.max(1, Math.min(180, cmd.minutes)); prefs.reminders = true; savePrefs();
        return reply(M('remindLeadSet', { n: prefs.remindBefore }), { kind: 'success' });
      }
      if (cmd.target) {
        var r = resolve('update', cmd.target, null);
        if (r.response) return r.response;
        var list = r.tasks || [r.task];
        list.forEach(function (t) { store.update(t.id, { noRemind: !cmd.on }, now()); });
        state.lastTaskId = list[0].id;
        return reply(M(cmd.on ? 'remindTaskOn' : 'remindTaskOff', { title: list[0].title }), { kind: 'success', changedId: list[0].id });
      }
      // "stop reminders" / "turn on reminders": all kinds at once
      prefs.reminders = prefs.breakReminders = prefs.holidayReminders = prefs.morningBrief = !!cmd.on; savePrefs();
      return reply(M(cmd.on ? 'remindersOn' : 'remindersOff', { n: prefs.remindBefore }), { kind: 'success' });
    }

    var REMIND_BEFORE = 10;   // minutes (prefs.remindBefore can change it)
    /**
     * Reminders, each said once: a good-morning list of today's tasks, "Gym at 7 AM, in 10 minutes", "It's time for Gym".
     * (After the time, checkDue asks "Did you finish it?".)
     */
    function reminderNotice() {
      var n = now(), key = dayKey(n), notes = state.notices || (state.notices = {});
      var isBreak = function (t) { return !!(t.parentId && store.get(t.parentId)); };
      var items = dayItems(n).filter(function (x) {
        if (!x.timed || x.task.noRemind) return false;
        if (isBreak(x.task)) return prefs.breakReminders && !store.get(x.task.parentId).noRemind;   // break reminders on / off
        return prefs.reminders;                                                                        // task reminders on / off
      });
      // good morning: today's list, once, between 6 AM and noon (the morning summary can be turned off)
      if (prefs.morningBrief && n.getHours() >= 6 && n.getHours() < 12 && !notes[key + '|brief']) {
        var all = dayItems(n).filter(function (x) { return !x.task.parentId && (!x.timed || x.end > n.getTime()); });
        notes[key + '|brief'] = true;
        if (all.length) {
          return reply(M('morningBrief', { list: joinAnd(all.slice(0, 5).map(function (x) {
            return '"' + x.task.title + '"' + (x.timed ? ' at ' + hm(x.start) + (x.task.dueEnd ? ' to ' + hm(x.end) : '') : '');
          })), more: all.length > 5 ? all.length - 5 : 0 }), { highlightIds: all.map(function (x) { return x.task.id; }) });
        }
      }
      for (var i = 0; i < items.length; i++) {
        var x = items[i], k = x.task.id + '|' + x.start, mins = (x.start - n.getTime()) / 60000, brk = isBreak(x.task);
        var parent = brk ? store.get(x.task.parentId) : null;
        // a break is over: "Break's over, back to Work (until 7 PM)"
        if (brk) {
          var endMins = (x.end - n.getTime()) / 60000;
          if (endMins <= 0 && endMins > -5 && !notes['over|' + k]) {
            notes['over|' + k] = notes['now|' + k] = notes['soon|' + k] = true;
            var pEnd = parent.dueEnd && parent.dueHasTime ? occurrenceOn(parent, n) : null;
            return reply(M('breakOver', { title: x.task.title, parent: parent.title,
              until: pEnd ? hm(pEnd.getTime() + (new Date(parent.dueEnd) - new Date(parent.due))) : '' }), { highlightIds: [parent.id], reminder: true, kind: 'info' });
          }
        }
        // it's time ("It's 7 AM, time for Gym"; "It's 1 PM, lunch break until 1:30 PM"), until 5 minutes after the start
        if (mins <= 0 && mins > -5 && !notes['now|' + k]) {
          notes['now|' + k] = notes['soon|' + k] = true;
          state.lastTaskId = brk ? parent.id : x.task.id;
          if (brk) return reply(M('breakNow', { title: x.task.title, at: hm(x.start), end: hm(x.end) }), { highlightIds: [parent.id], remindTitle: x.task.title, alarm: !!(x.task.alarm || parent.alarm) });
          return reply(M('remindNow', { title: x.task.title, at: hm(x.start), end: x.task.dueEnd ? hm(x.end) : '' }), { highlightIds: [x.task.id], remindTitle: x.task.title, alarm: !!x.task.alarm });
        }
        // a few minutes before ("Reminder: Gym at 7 AM, in 10 minutes")
        var lead = typeof x.task.remindBefore === 'number' ? x.task.remindBefore : (prefs.remindBefore || REMIND_BEFORE);
        if (mins > 0 && mins <= lead && !notes['soon|' + k]) {
          notes['soon|' + k] = true;
          state.lastTaskId = x.task.id;
          return reply(M('remindSoon', { title: x.task.title, at: hm(x.start), mins: Math.max(1, Math.round(mins)) }), { highlightIds: [x.task.id], remindTitle: x.task.title, alarm: !!x.task.alarm });
        }
      }
      return null;
    }

    /** Once a day: "No Work today, it's your Sunday off." and, in the evening, "Tomorrow is a holiday from Work." */
    function holidayNotice() {
      if (!prefs.holidayReminders) return null;            // holiday reminders on / off
      var routines = store.ordered(now()).filter(function (t) { return t.repeat && !t.completed && !t.parentId; });
      var key = dayKey(now()), notes = state.notices || (state.notices = {});
      for (var i = 0; i < routines.length; i++) {
        var t = routines[i], off = upcomingOff(t, 1, 2)[0];
        if (!off) continue;
        var which = off.label.indexOf('today') === 0 ? 'today' : now().getHours() >= 17 ? 'tomorrow' : null;
        if (!which || off.label.indexOf(which) !== 0) continue;
        var nk = key + '|' + which + '|' + t.id;
        if (notes[nk]) continue;
        notes[nk] = true;
        remember();
        return reply(M(which === 'today' ? 'offToday' : 'offTomorrow', { title: t.title, reason: off.reason }), { kind: 'info', highlightIds: [t.id] });
      }
      return null;
    }

    function doAgenda(cmd) {
      var p = cmd.parsed;
      var at = null, day;
      if (p.time) { var d = nlu.resolveDue(p, now(), null); at = new Date(d.due); day = nlu.startOfDay(at); }
      else day = new Date(p.date.y, p.date.m, p.date.d);
      var dayText = i18n.formatDue(day.toISOString(), false, now(), 'en');
      if (!/^(?:today|tomorrow|yesterday)$/.test(dayText)) dayText = 'on ' + dayText;   // "on Saturday", "on December 12"
      var items = [];
      store.all().forEach(function (t) {
        var start = occurrenceOn(t, day);
        if (!start) return;
        var len = t.dueEnd ? new Date(t.dueEnd) - new Date(t.due) : 0;
        var end = new Date(start.getTime() + len);
        if (at) {
          if (!t.dueHasTime) return;
          var stop = len ? end.getTime() : start.getTime() + 30 * 60000;    // a task without an end takes ~30 min
          if (!(start.getTime() <= at.getTime() && at.getTime() < stop)) return;
        }
        items.push({ task: t, start: start, end: len ? end : null });
      });
      items.sort(function (a, b) {
        if (a.task.dueHasTime !== b.task.dueHasTime) return a.task.dueHasTime ? 1 : -1;
        return a.start - b.start;
      });
      var label = at ? nlu.formatTime(at) + ' ' + dayText : dayText;
      state.view = { filter: 'all', query: label, resultIds: items.map(function (x) { return x.task.id; }) };
      if (items.length === 1) state.lastTaskId = items[0].task.id;
      var list = items.slice(0, 6).map(function (x) {
        return '"' + x.task.title + '"' + (x.task.dueHasTime ? ' at ' + nlu.formatTime(x.start) + (x.end ? ' to ' + nlu.formatTime(x.end) : '') : '');
      });
      var listText = list.length <= 1 ? list.join('') : list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1];
      if (items.length > 6) listText += ', and ' + (items.length - 6) + ' more';
      var when0 = at ? 'at ' + nlu.formatTime(at) + ' ' + dayText : dayText;
      if (!items.length) {
        state.view = { filter: 'all', query: '', resultIds: null };
        return reply(M(cmd.free ? 'agendaFreeYes' : 'agendaNone', { when: when0 }), { kind: 'success' });
      }
      if (cmd.free) return reply(M('agendaBusy', { when: when0, list: listText }), { kind: 'info', highlightIds: state.view.resultIds });
      return reply(M('agendaList', { when: when0, n: items.length, list: listText }), { kind: 'success', highlightIds: state.view.resultIds });
    }

    /* ---------------- making time for a break inside a task ---------------- */

    /**
     * "add lunch break to job at 1 to 1:30", or "add tea break at 4" while a long task (job, shift)
     * covers 4 PM: the break goes inside that task and repeats with it.
     */
    function breakInsideTask(draft) {
      var kind = BREAK_KINDS.filter(function (k) { return k.re.test(draft.title || ''); })[0];
      if (!kind || draft.title.split(' ').length > 6) return null;
      var tops = store.all().filter(function (t) { return !t.parentId && !t.completed && t.due && t.dueHasTime; });
      var parent = null, named = draft.title.match(/s(?:to|in|for|during|into|of|on)s+(?:mys+|thes+)?(.+)$/i);
      if (named) parent = matcher.findBest(nlu.cleanTarget(named[1]), tops)[0] || null;
      var p = draft.parsed && draft.parsed.found ? draft.parsed : null;
      if (!parent && p && p.time) {
        // the long task happening at that time
        parent = tops.filter(function (t) {
          var sp = span(t);
          if (!sp || sp[1] - sp[0] < CONTAINER) return false;
          var at = new Date(t.due); at.setHours(p.time.h, p.time.min, 0, 0);
          return sp[0] <= at.getTime() && at.getTime() < sp[1];
        })[0] || null;
      }
      if (!parent) return null;
      var start = new Date(parent.due);
      if (p && p.time) start.setHours(p.time.h, p.time.min, 0, 0); else start.setHours(kind.h, kind.m, 0, 0);
      var end = new Date(start.getTime() + kind.len * 60000);
      if (p && p.end) { end = new Date(start); end.setHours(p.end.h, p.end.min, 0, 0); if (end <= start) end = new Date(start.getTime() + kind.len * 60000); }
      var child = store.add({ title: kind.title, due: start.toISOString(), dueEnd: end.toISOString(), dueHasTime: true,
        repeat: parent.repeat, repeatDays: parent.repeatDays, repeatNth: parent.repeatNth, monthDay: parent.monthDay,
        repeatUntil: parent.repeatUntil, skipDates: (parent.skipDates || []).slice(), offDays: (parent.offDays || []).slice(),
        offNth: (parent.offNth || []).slice(), parentId: parent.id, draft: true }, now());
      return finishDraft(child);
    }

    /* ---------------- clashes with tasks already on the list ---------------- */

    var DEFAULT_LEN = 30 * 60000;
    function span(t) {
      if (!t || !t.due || !t.dueHasTime) return null;
      var s0 = new Date(t.due).getTime();
      return [s0, t.dueEnd ? new Date(t.dueEnd).getTime() : s0 + DEFAULT_LEN];
    }
    // a break inside its own job is not a clash
    function related(a, b) { return a.id === b.id || a.parentId === b.id || b.parentId === a.id || (!!a.parentId && a.parentId === b.parentId); }
    // a short task inside a long one (a 10-to-7 job holding a meeting or a break) is fine, not a clash
    var CONTAINER = 3 * 3600000;
    function inside(inner, outer) { return outer[1] - outer[0] >= CONTAINER && outer[0] <= inner[0] && inner[1] <= outer[1]; }
    function clashWith(t) {
      var sa = span(t);
      if (!sa) return null;
      return store.all().filter(function (o) {
        if (o.completed || related(o, t)) return false;
        var so = span(o);
        return so && so[0] < sa[1] && sa[0] < so[1] && !inside(sa, so) && !inside(so, sa);
      })[0] || null;
    }
    /** The first free time after the clash, keeping the task's length. */
    function freeSlot(t) {
      var sa = span(t), len = sa[1] - sa[0], start = sa[0], probe = Object.assign({}, t), guard = 0;
      while (++guard < 30) {
        probe.due = new Date(start).toISOString();
        probe.dueEnd = new Date(start + len).toISOString();
        var c = clashWith(probe);
        if (!c) return { due: probe.due, dueEnd: t.dueEnd ? probe.dueEnd : null, dueHasTime: true };
        start = span(c)[1];
      }
      return null;
    }
    function rangeText(t) { return t.repeat ? when(t) : whenShort(t); }

    /** The user is done: check for clashes, then the draft (and its breaks) becomes real. */
    function finishDraft(task, extra, keep) {
      keep = keep || {};
      var family = [task].concat(store.childrenOf(task.id));
      for (var i = 0; i < family.length; i++) {
        var item = family[i], other = !keep[item.id] && clashWith(item), slot = other && freeSlot(item);
        if (slot) {
          state.pending = { type: 'clash', itemId: item.id, rootId: task.id, slot: slot, keep: keep };
          return reply(M('clash', { other: other.title, otherWhen: rangeText(other), title: item.title, suggest: whenOf(slot) }),
            { kind: 'confirm', highlightIds: [other.id] });
        }
      }
      task = store.finalize(task.id, now()) || task;
      state.pending = null;
      state.lastTaskId = task.id;
      resetView();
      var kids = store.childrenOf(task.id);
      var tail = [kids.length ? M('breaksAdded', { list: breaksText(kids) }) : '', extra || ''].filter(Boolean).join(' ');
      return reply((keep.note ? keep.note + ' ' : '') + addedText(task) + (tail ? ' ' + tail : ''), { kind: 'success', changedId: task.id });
    }

    function clashAnswer(p, text) {
      var item = store.get(p.itemId), root = store.get(p.rootId);
      state.pending = null;
      if (!item || !root) return null;
      var t = nlu.tidy(nlu.stripPolite(nlu.clean(text)));
      var use = null, cmd0 = parse(t);
      var isCommand = cmd0.intent !== 'unknown' && cmd0.intent !== 'empty' && cmd0.intent !== 'update';
      if (nlu.isYes(t)) use = p.slot;
      else if (!isCommand) {
        var pd = nlu.extractAnyDate(nlu.correctionTail(t).text || t.replace(/^(?:move it to|move to|make it|at)\s+/i, ''), now());   // "move it to 3", "no, 2:30"
        if (justTime(pd) && pd.time) use = nlu.resolveDue(pd, now(), item);
      }
      if (use) {
        store.update(item.id, { due: use.due, dueEnd: use.dueEnd || (item.dueEnd ? new Date(new Date(use.due).getTime() + (new Date(item.dueEnd) - new Date(item.due))).toISOString() : null) }, now());
        return finishDraft(root, '', p.keep);
      }
      if (nlu.isNo(t) || DONE_MORE.test(t)) {
        p.keep[item.id] = true;
        p.keep.note = M('keptClash');
        return finishDraft(root, '', p.keep);
      }
      var cmd = parse(t);
      if (cmd.intent === 'cancel') return dropDraft(root);
      addDraftNow(root);
      return null;
    }

    /* ---------------- "Anything else for it?" ---------------- */

    var DONE_MORE = /^(?:no|nope|nah|nothing|nothing else|nothing more|no more|that'?ll do|that will do|that'?s enough|that is enough|i'?m good|i am good|all good|we'?re done|we are done|good enough|looks good|that'?s fine|that is fine|that'?s all for now|save it|finish it|done for now|i'?m done|i am done|that'?s it|that is it|that'?s all|that is all|it'?s done|done|all done|all set|enough|finish|finished|bas|bus|bas itna|itna hi|bas itna hi|ho gaya|bas ho gaya|nahi|nahin|kuch nahi|ok|okay|thanks|thank you|no thanks|na|बस|नहीं|कुछ नहीं|हो गया|ना|ના|નહીં|બસ|કંઈ નહીં|થઈ ગયું)(?:\s+(?:thanks|thank you|bas|ji))?$/i;
    var NOTE_RE = /^(?:(?:add|with)\s+(?:a\s+)?)?(?:note|description|details|vivaran|नोट|विवरण|નોંધ|વિગત)\s*(?::|is|saying|that says|ke|hai)?\s+(.+)$/i;

    function addBreaks(task, breaks) {
      return breaks.map(function (b) {
        return store.add({ title: b.title, due: b.due, dueEnd: b.dueEnd || null, dueHasTime: true, repeat: task.repeat, repeatDays: task.repeatDays,
          repeatNth: task.repeatNth, monthDay: task.monthDay, repeatUntil: task.repeatUntil, parentId: task.id, draft: !!task.draft,
          // a break follows its task's days off and holidays
          skipDates: (task.skipDates || []).slice(), offDays: (task.offDays || []).slice(), offNth: (task.offNth || []).slice() }, now());
      });
    }
    function breaksText(added) {
      return added.map(function (b) {
        return '"' + b.title + '" at ' + nlu.formatTime(new Date(b.due)) + (b.dueEnd ? ' to ' + nlu.formatTime(new Date(b.dueEnd)) : '');
      }).join(' and ');
    }

    /** Extra details for the task just added: a time, a repeat, an end, breaks or a note. */
    function moreAnswer(p, text) {
      var task = store.get(p.taskId);
      state.pending = null;
      if (!task) return null;
      var t = nlu.tidy(nlu.stripPolite(nlu.clean(text)));
      // "Sunday aur dusre aur chauthe Saturday ko chhutti": days off for this task, not a new repeat
      var off = nlu.parseOffRule(t);
      if (off) {
        var offChanged = applyOffRule([task], off);
        if (!offChanged.length) { state.pending = p; return reply(M('holidayOneOff', { title: task.title }) + ' ' + M('anythingElse'), { kind: 'clarify' }); }
        return startSetup(store.get(task.id), M('offRuleNoted', { when: offText(off) }), p.asked || {});
      }
      // "cancel" / "never mind" / "don't add it": the new task is dropped (not "no, nothing else")
      if (task.draft && /^(?:cancel|cancel it|cancel this|cancel that|never ?mind|forget it|forget about it|don'?t add it|do not add it|scrap it|scratch that|drop it|delete it|remove it)$/i.test(t)) return dropDraft(task);
      // "no, 10 am to 7 pm" is a correction, not "no, nothing else"
      var fix = tryCorrection(task, t, p.asked);
      if (fix && fix.response) return fix.response;
      if (fix) return startSetup(fix.task, M('corrected', { parts: fix.parts.join(', ') }), p.asked || {});
      if (DONE_MORE.test(t) || nlu.isNo(t) || NOT_NOW.test(t)) {
        // finished adding details: offer breaks for work / long tasks, otherwise done
        var asked = p.asked || {};
        if (wantsBreaks(task, asked)) {
          asked.breaks = true;
          state.pending = { type: 'setup', step: 'breaks', taskId: task.id, asked: asked, tries: 0 };
          return reply(M('askBreaks', { title: task.title }), { kind: 'clarify', highlightIds: [task.id] });
        }
        return finishDraft(task);
      }
      if (nlu.isYes(t)) { state.pending = p; return reply(M('whatElse'), { kind: 'clarify' }); }

      var cmd = parse(t);
      if (cmd.intent === 'cancel') return dropDraft(task);
      var det = detailsFor(task, t, false, p.asked);
      if (det && det.response) return det.response;
      if (!det) {
        // Not understood as a detail: stay on this task. Only a real command ("add new task …", "delete milk",
        // "show my tasks") moves on, and then this task is added first.
        if (cmd.intent === 'unknown' || cmd.intent === 'empty' || cmd.intent === 'greet' || cmd.intent === 'thanks') {
          state.pending = p;
          noteUnknown(t);
          return reply(M('moreUnclear', { title: task.title }), { kind: 'clarify', highlightIds: [task.id] });
        }
        addDraftNow(task);
        suspend(p);
        return null;
      }
      return startSetup(det.task, M('moreAdded', { parts: det.parts.join(', ') }), p.asked || {});
    }

    /**
     * Applies details said on their own to a task: a time ("10 am to 7 pm"), a repeat ("every day"),
     * an end ("for a month"), breaks ("lunch at 1") or a note. Returns { task, parts } or null.
     * correcting: the user is fixing what they said ("no, 10 am"), so the time is "changed".
     */
    function applyDetails(task, t, correcting, asked) {
      var cmd = parse(t);
      var rep = nlu.extractRepeat(t, false);
      var rest = nlu.tidy(rep.rest.replace(/^(?:make it|set it|also|and|then|it|its|it's|plus|aur|bhi|pan)\s+/i, '').replace(/^(?:make it|set it)\s+/i, ''));
      var note = t.match(NOTE_RE);
      // a break goes inside a work-like or long task, or when the word "break" is said ("dinner at 8" after "Gym" is a new task)
      var longTask = task.due && task.dueEnd && (new Date(task.dueEnd) - new Date(task.due)) >= 3 * 3600000;
      var breakOk = /\b(?:break|breaks)\b/i.test(t) || ((WORK_LIKE.test(' ' + task.title + ' ') || longTask) && /\b(?:lunch|launch|tea|chai|coffee|breakfast|dinner|nashta)\b/i.test(t));
      var breaks = !note && breakOk && BREAK_KINDS.some(function (k) { return k.re.test(t); }) && (cmd.intent === 'unknown' || cmd.intent === 'create') ? parseBreaks(t, task) : [];
      var pd = !note && !breaks.length && rest ? nlu.extractAnyDate(rest, now()) : { found: false, rest: '' };
      var timeOnly = pd.found && !nlu.tidy(String(pd.rest || '').replace(/(?:^|\s)(?:from|at|on|for|to|it|set|make|the)(?=\s|$)/gi, ' '));
      // a full command ("roz subah 7 baje walk add karo", "delete milk") is new, not a detail for this task
      var breakCreate = cmd.intent === 'create' && cmd.draft && BREAK_KINDS.some(function (k) { return k.re.test(cmd.draft.title || ''); });
      if (cmd.intent !== 'unknown' && cmd.intent !== 'holiday' && !note && !breakCreate) return null;
      if (!(rep.repeat || rep.days || note || breaks.length || timeOnly)) return null;
      // a task name in it ("office every weekday 10 am to 7 pm") makes it a new task, not a detail
      var leftover = timeOnly ? '' : nlu.tidy(String(pd.found ? pd.rest : rest).replace(DETAIL_FILL, ' '));
      if (!note && !breaks.length && leftover) return null;
      var parts = [];
      if (timeOnly && (task.repeat || rep.repeat) && pd.time && !pd.date) {
        if (rep.repeat || rep.days) { task = applyRepeat(task, rep); rep = { rest: '' }; }
        task = setClock(task, pd);
        parts.push((correcting ? 'changed it to ' : '') + when(task));
      } else if (timeOnly) {
        var d = nlu.resolveDue(pd, now(), task);
        if (isPast(d) && !rep.repeat) return { response: askPastFix(task, d, asked) };
        var patch = { due: d.due, dueHasTime: d.dueHasTime, dueEnd: d.dueEnd || null };
        if (pd.time) patch.ampmGuess = isAmPmGuess(pd, task.title);   // a new time said: guessed again or not
        task = store.update(task.id, patch, now());
        if (pd.date) {
          var amAsk = askAmPmAfterDayChange(task, asked);
          if (amAsk) return { response: amAsk };
        }
        parts.push((correcting ? 'changed it to ' : 'set for ') + (task.repeat ? clockText(task) || when(task) : whenShort(task)));
      }
      if (rep.repeat || rep.days) {
        task = applyRepeat(task, rep);
        parts.push((correcting ? 'it now repeats ' : '') + (rep.repeat ? when(task) : 'until ' + untilText(task)));
      }
      if (breaks.length) parts.push('added ' + breaksText(addBreaks(task, breaks)));
      if (note) { task = store.update(task.id, { description: nlu.capitalize(note[1]) }, now()); parts.push('note added'); }
      state.lastTaskId = task.id;
      resetView();
      return { task: task, parts: parts };
    }

    // small words that can sit around a time or repeat without being a task name
    var DETAIL_FILL = /(?:^|\s)(?:from|at|on|for|to|it|its|it's|set|make|the|move|change|instead|please|ok|okay|also|and|then|plus|aur|bhi|pan|ko|se|tak|baje|vagye|पर|को|से|तक|બજે|એ)(?=\s|$)/gi;
    /** A date/time with nothing else in it ("7 pm", "move it to 3"), not a whole new task. */
    function justTime(pd) { return pd.found && !nlu.tidy(String(pd.rest || '').replace(DETAIL_FILL, ' ')); }

    /** "no, 10 am to 7 pm", "sorry I meant 9", "actually every weekday": fix the task we are talking about. */
    function tryCorrection(task, t, asked) {
      if (!task) return null;
      var corr = nlu.correctionTail(t);
      if (!corr.corrected) return null;
      return detailsFor(task, corr.text, true, asked);
    }
    /** applyDetails, also understanding "work time 10 to 7" / "time 10 to 7" / "every day time 10 to 7" for this task. */
    function detailsFor(task, t, correcting, asked) {
      var det = applyDetails(task, t, correcting, asked);
      if (det) return det;
      var f = focusText(task, t.replace(ADD_LEAD, ''));
      return f && f !== t ? applyDetails(task, f, correcting, asked) : null;
    }
    var ADD_LEAD = /^(?:please\s+)?(?:add|set|put|make|keep|give|rakho|rakh do|add karo)\s+(?:the\s+|a\s+)?/i;
    /** "add time 10 to 7" while talking about "Work": the "new task" is only words about this task plus a time or repeat. */
    function aboutThisTask(task, cmd) {
      if (!cmd.draft || !cmd.draft.title) return false;
      // its words minus the task's own name must be only "time" / "timing" / "schedule"… ("add call mom" again is a new task)
      var rest = withoutTitle(task, cmd.draft.title);
      return !!rest && !focusText(null, rest);
    }

    /* ---------------- repeat labels ---------------- */

    function untilText(task) {
      return task.repeatUntil ? new Date(task.repeatUntil).toLocaleDateString('en-US', { month: 'long', day: 'numeric' }) : '';
    }
    function repeatLabel(task) {
      if (!task.repeat) return '';
      return i18n.repeatText(task, 'en', false) + (task.repeatUntil && task.repeat !== 'dates' ? ' until ' + untilText(task) : '');
    }

    function askDelete(task, how) {
      state.lastTaskId = task.id;
      state.pending = { type: 'confirmDelete', taskId: task.id };
      return reply(M(how === 'last' ? 'confirmDeleteLast' : 'confirmDelete', { title: task.title }), { kind: 'confirm', highlightIds: [task.id] });
    }

    /**
     * "delete gym" with one clear match: deleted at once, no yes/no. "don't delete" / "keep it" / "undo" right after
     * brings it back; saying nothing leaves it deleted.
     */
    function clearDeleteTarget(target) {
      var raw = nlu.tidy(target || ''), ct = nlu.cleanTarget(raw);
      if (!ct || nlu.isPronoun(raw) || nlu.isPronoun(ct) || nlu.parseIndex(ct) || manyRefs(raw)) return null;
      if (/^(?:the\s+|a\s+|my\s+)?(?:task|tasks|todo|item|one|last|first|latest|newest|oldest|it|this|that)$/i.test(ct)) return null;
      if (STATUS_REF.test(ct) || /^(?:all\s+)?(?:my\s+)?(?:today|tomorrow|yesterday)(?:'s|s)?(?:\s+tasks?)?$/i.test(ct)) return null;
      var ranked = matcher.rank(ct, store.all().filter(function (t) { return !t.parentId || !store.get(t.parentId); }));
      var strong = ranked.filter(function (r) { return r.score >= 1; });
      if (strong.length !== 1) return null;                                   // none, or several: ask
      if (ranked[1] && ranked[1].score > 0.8) return null;                    // a close second: ask which
      return strong[0].task;
    }
    function deleteNow(task) {
      var before = store.snapshot();
      store.remove(task.id);
      state.justDeleted = { before: before, title: task.title, turn: state.turn };
      if (state.lastTaskId === task.id) state.lastTaskId = null;
      resetView();
      return reply(M('deletedNow', { title: task.title }), { kind: 'success', deletedId: task.id });
    }
    var KEEP_IT = /^(?:no|nope|no wait|wait no|don'?t|do not|don'?t delete(?: it| that)?|do not delete(?: it)?|keep it|keep that|i want to keep it|bring it back|restore(?: it)?|put it back|undo(?: that| it)?|i didn'?t mean (?:it|that)|not that(?: one)?|cancel(?: that| it)?|oh no|wrong one|no no|nahi|nahin|mat hatao|mat karo|rehne do|wapas lao|vapas lao|na|nathi|rehva do|paachu lavo|नहीं|ना|मत हटाओ|मत करो|रहने दो|वापस लाओ|ના|નહીં|રહેવા દો|પાછું લાવો|ન કાઢો)$/i;
    /** Right after a direct delete: "don't delete" brings it back. Returns a reply or null. */
    function undoDeleteIfAsked(text) {
      var jd = state.justDeleted;
      if (!jd || jd.turn !== state.turn - 1) return null;
      if (!KEEP_IT.test(nlu.tidy(nlu.stripPolite(text).replace(/[,.!]/g, '')))) return null;
      store.restore(jd.before);
      state.justDeleted = null;
      state.justUndid = true;
      if (state.history && state.history.length) state.history.pop();
      resetView();
      return reply(M('restoredIt', { title: jd.title }), { kind: 'success' });
    }

    /**
     * Marks a task done. A repeating task moves on to its next date instead
     * (until its last day, when it is completed for good). Returns the next date or null.
     */
    /* ---------------- holidays ---------------- */

    function dayKey(d) { d = new Date(d); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
    function isoKey(d) { d = new Date(d); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
    /** The first real day of a routine from `from` on (its pattern, days off and holidays), at its time. */
    function firstRun(task, from) {
      var d = nlu.startOfDay(from), st = new Date(task.due);
      for (var i = 0; i < 400; i++) {
        if (onPattern(task, d) && !isSkipped(task, d)) { var r = new Date(d); r.setHours(st.getHours(), st.getMinutes(), 0, 0); return r; }
        d.setDate(d.getDate() + 1);
      }
      return null;
    }
    /** A routine whose next date drifted too far ahead (it was ticked several times) goes back to its real next day:
     *  today (or the next day after today when today's is done), skipping days off and holidays. */
    /** Logged in and the end time has come: logged out by itself, complete (yellow if the login was late). No tap needed. */
    function finishShifts() {
      var done = 0;
      store.all().forEach(function (task) {
        if (task.completed || !task.loginAt || !task.due || !task.dueEnd || !task.dueHasTime) return;
        if (nlu.startOfDay(new Date(task.loginAt)).getTime() !== nlu.startOfDay(new Date(task.due)).getTime()) return;
        var end = shiftEnd0(task);
        if (now() < end) return;
        var late = !!task.loginLate, endIso = end.toISOString();
        if (task.repeat) {
          completeOne(task);
          store.update(task.id, { lastDoneAt: endIso, loginAt: null, loginLate: false, lastDoneLate: late, lastDoneWhy: late ? 'late' : '' }, now());
        } else {
          store.update(task.id, { completed: true, missed: false, loginAt: null, loginLate: false, lateDone: late, lateWhy: late ? 'late' : '' }, now());
          store.update(task.id, { completedAt: endIso }, now());            // done at its end time
        }
        done++;
        (state.endNotes = state.endNotes || []).push({ title: task.title, at: shiftClock(end), late: late, recent: now() - end < 30 * 60e3 });
      });
      return done;
    }

    function repairRoutines() {
      finishShifts();
      var t0 = nlu.startOfDay(now()).getTime(), fixed = 0;
      store.all().forEach(function (task) {
        if (!task.repeat || task.completed || !task.due || task.repeat === 'dates') return;
        var doneToday = task.lastDoneAt && nlu.startOfDay(new Date(task.lastDoneAt)).getTime() === t0;
        var from = new Date(t0); if (doneToday) from.setDate(from.getDate() + 1);
        if (task.createdAt && nlu.startOfDay(new Date(task.createdAt)) > from) return;
        var want = firstRun(task, from);
        // never before the routine was made: one already over when it was added doesn't count
        var created = task.createdAt ? new Date(task.createdAt) : null, len = 0;
        if (task.dueEnd) {   // length from the clock times only (start 10 AM, end 7 PM = 9 hours)
          var ds = new Date(task.due), de = new Date(task.dueEnd);
          len = ((de.getHours() * 60 + de.getMinutes()) - (ds.getHours() * 60 + ds.getMinutes()) + 1440) % 1440 * 60e3;
        }
        var endOf = function (d) { if (!task.dueHasTime) { var e = nlu.startOfDay(d); e.setDate(e.getDate() + 1); return e; } return new Date(d.getTime() + len); };
        var guard = 0;
        while (want && created && endOf(want) <= created && ++guard < 400) { var nx = nlu.startOfDay(want); nx.setDate(nx.getDate() + 1); want = firstRun(task, nx); }
        if (!want || nlu.startOfDay(new Date(task.due)) <= nlu.startOfDay(want)) return;   // not ahead: fine
        var patch = { due: want.toISOString() };
        if (task.dueEnd) patch.dueEnd = shiftEnd(task, patch.due);
        store.update(task.id, patch, now());
        fixed++;
      });
      return fixed;
    }

    function isSkipped(task, d) {
      d = new Date(d);
      if ((task.skipDates || []).indexOf(dayKey(d)) >= 0) return true;                       // one-time holidays
      if ((task.offDays || []).indexOf(d.getDay()) >= 0) return true;                       // "Sunday off"
      return (task.offNth || []).some(function (r) { return nlu.isNthWeekday(d, r.n, r.wd); });  // "2nd & 4th Saturday off"
    }

    /* ---------------- regular days off: "Sunday aur dusre aur chauthe Saturday ko chhutti" ---------------- */

    var OFF_DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    function joinAnd(a) { return a.length <= 1 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]; }
    function ordinal(n) { if (n === -1) return 'last'; var s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
    function offText(rule) {
      var parts = [];
      if (rule.days && rule.days.length) parts.push('every ' + joinAnd(rule.days.map(function (d) { return OFF_DAY_NAMES[d]; })));
      (rule.nth || []).forEach(function (r) { parts.push('on the ' + joinAnd(r.n.map(ordinal)) + ' ' + OFF_DAY_NAMES[r.wd]); });
      return joinAnd(parts);
    }

    /** Adds the days off to repeating tasks (and their breaks); moves a next date that is now off. Returns the tasks changed. */
    function applyOffRule(tasks, rule) {
      var changed = [];
      tasks.forEach(function (task) {
        if (!task.repeat) return;
        [task].concat(store.childrenOf(task.id)).forEach(function (x) {
          var od = (x.offDays || []).slice();
          (rule.days || []).forEach(function (d) { if (od.indexOf(d) < 0) od.push(d); });
          var y = store.update(x.id, { offDays: od.sort(), offNth: (x.offNth || []).concat(rule.nth || []) }, now());
          if (y.due && isSkipped(y, y.due)) {
            var n = nextDate(y, y.due, new Date(y.due));
            if (n) store.update(y.id, { due: n.toISOString(), dueEnd: y.dueEnd ? shiftEnd(y, n.toISOString()) : null }, now());
          }
        });
        changed.push(store.get(task.id));
      });
      return changed;
    }

    function finishOffRule(targets, rule) {
      var changed = applyOffRule(targets, rule);
      if (!changed.length) return reply(M('holidayOneOff', { title: targets[0].title }));
      if (changed.length === 1) state.lastTaskId = changed[0].id;
      resetView();
      return reply(M('offRuleSet', { list: titlesOf(changed), when: offText(rule) }), { kind: 'success', highlightIds: changed.map(function (t) { return t.id; }) });
    }

    function doOffRule(cmd) {
      var rule = { days: cmd.days, nth: cmd.nth };
      if (cmd.target) return runOnTarget('offRule', cmd.target, { rule: rule });
      var last = state.lastTaskId && store.get(state.lastTaskId);
      var targets = last && last.repeat ? [last]
        : store.all().filter(function (t) { return t.repeat && !t.parentId && !t.completed && WORK_TASK.test(' ' + t.title + ' '); });
      if (!targets.length && last) targets = [last];
      if (!targets.length) {
        state.pending = { type: 'askTarget', intent: 'offRule', payload: { rule: rule } };
        return reply(M('holidayWhich'), { kind: 'clarify' });
      }
      return finishOffRule(targets, rule);
    }

    /** Next date of a repeating task after `after`, jumping over its holidays. */
    function nextDate(task, fromIso, after) {
      var opts2 = { nth: task.repeatNth, monthDay: task.monthDay };
      var next = nlu.nextOccurrence(fromIso, task.repeat, after, task.repeatDays, opts2);
      var guard = 0;
      while (next && isSkipped(task, next) && ++guard < 60) next = nlu.nextOccurrence(next.toISOString(), task.repeat, next, task.repeatDays, opts2);
      return next;
    }

    var WORK_TASK = /(?:^|\s)(?:job|work|office|duty|shift|naukri|college|school|class|classes|study|tuition|coaching|ऑफिस|नौकरी|ड्यूटी|जॉब|कॉलेज|स्कूल|ઓફિસ|નોકરી|ડ્યુટી|જોબ|કોલેજ|સ્કૂલ)(?=\s|$)/i;

    /** "no Job on December 25": a repeating task (and its breaks) skips that day. */
    /** One holiday, or several days at once ("25 to 31 December"): one answer for all of them. */
    function holidays(tasks, payload) {
      var days = (payload.days || []).map(function (k) { var p = k.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); });
      if (days.length < 2) return applyHoliday(tasks, new Date(payload.day));
      var res = null;
      days.forEach(function (d) { res = applyHoliday(tasks, d); });
      var names = tasks.filter(function (t) { return t.repeat; }).map(function (t) { return '"' + t.title + '"'; });
      if (!names.length) return res;
      var f = function (d) { return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };
      var consecutive = days.every(function (d, i) { return !i || Math.round((d - days[i - 1]) / 864e5) === 1; });
      var span = consecutive ? 'from ' + f(days[0]) + ' to ' + f(days[days.length - 1]) : 'on ' + days.map(f).join(', ');
      return reply('Done, no ' + names.join(' and ') + ' ' + span + ' (' + days.length + ' days). No reminders on those days. Enjoy!', { kind: 'success', changedId: tasks[0].id });
    }

    function applyHoliday(tasks, day) {
      var off = [], once = [];
      tasks.forEach(function (task) {
        var family = [task].concat(store.all().filter(function (t) { return t.parentId === task.id; }));
        family.forEach(function (t) {
          if (!t.repeat) { if (t === task) once.push(t); return; }
          var skips = (t.skipDates || []).slice();
          if (skips.indexOf(dayKey(day)) < 0) skips.push(dayKey(day));
          var patch = { skipDates: skips };
          if (t.due && dayKey(t.due) === dayKey(day)) {
            t.skipDates = skips;
            var next = nextDate(t, t.due, day);
            if (next) { patch.due = next.toISOString(); if (t.dueEnd) patch.dueEnd = shiftEnd(t, patch.due); }
          }
          store.update(t.id, patch, now());
        });
        if (task.repeat) off.push(task);
      });
      if (tasks.length === 1) state.lastTaskId = tasks[0].id;
      resetView();
      var date = i18n.formatDue(nlu.startOfDay(day).toISOString(), false, now(), 'en');
      if (!off.length) return reply(M('holidayOneOff', { title: once[0] ? once[0].title : '' }));
      var hasBreaks = off.some(function (t) { return store.all().some(function (c) { return c.parentId === t.id; }); });
      return reply(M('holidaySet', { list: titlesOf(off) + (hasBreaks ? ' (and its breaks)' : ''), date: date }),
        { kind: 'success', highlightIds: off.map(function (t) { return t.id; }) });
    }

    function doHoliday(cmd) {
      var p = cmd.parsed;
      if (!p || !p.found || !p.date) {
        state.pending = { type: 'holidayDay', cmd: cmd, tries: 0 };
        return reply(M('askHolidayDay'), { kind: 'clarify' });
      }
      var day = new Date(p.date.y, p.date.m, p.date.d);
      var payload = { day: day.toISOString(), days: cmd.days || null };
      if (cmd.target) return runOnTarget('holiday', cmd.target, payload);
      if (cmd.pronoun) {
        var last = state.lastTaskId && store.get(state.lastTaskId);
        if (last) return holidays([last], payload);
      }
      // "tomorrow is a holiday": the repeating work tasks (job, office, class…), else whatever repeats that day
      var repeating = store.all().filter(function (t) { return t.repeat && !t.parentId && !t.completed; });
      var work = repeating.filter(function (t) { return WORK_TASK.test(' ' + t.title + ' '); });
      var thatDay = repeating.filter(function (t) { return t.due && dayKey(t.due) === dayKey(day); });
      var chosen = work.length ? work : thatDay;
      // right after adding or changing a repeating task, "holiday on 25 Dec" means that one
      var lastT = state.lastTaskId && store.get(state.lastTaskId);
      if (lastT && lastT.repeat && !lastT.completed && !lastT.parentId && state.lastTouchTurn === state.turn - 1) chosen = [lastT];
      if (!chosen.length) {
        state.pending = { type: 'askTarget', intent: 'holiday', payload: payload };
        return reply(M('holidayWhich'), { kind: 'clarify' });
      }
      return holidays(chosen, payload);
    }

    function completeOne(task) {
      // a routine done today, when its next one is already tomorrow (today's time has passed): today's counts
      if (task.repeat && task.due && nlu.startOfDay(new Date(task.due)) > nlu.startOfDay(now()) && onPattern(task, now()) && !isSkipped(task, now()) &&
          !(task.lastDoneAt && nlu.startOfDay(new Date(task.lastDoneAt)).getTime() === nlu.startOfDay(now()).getTime())) {
        var missedNow = (task.missedDates || []).filter(function (k) { return k !== dayKey(now()); });
        store.update(task.id, { lastDoneAt: now().toISOString(), missedDates: missedNow }, now());
        return new Date(task.due);
      }
      if (task.repeat && task.due) {
        var next = nextDate(task, task.due, now());
        if (next && (!task.repeatUntil || nlu.startOfDay(next) <= nlu.startOfDay(new Date(task.repeatUntil)))) {
          var rollPatch = { due: next.toISOString(), lastDoneAt: now().toISOString() };
          if (task.dueEnd) rollPatch.dueEnd = shiftEnd(task, rollPatch.due);
          store.update(task.id, rollPatch, now());
          return next;
        }
      }
      // done after its time: "done late"
      store.update(task.id, { completed: true, missed: false, completedLate: !!(task.due && askAt(task) < now()) }, now());
      return null;
    }

    /* ---------------- time's up: done, or missed? ---------------- */

    /** When to ask "Did you do it?": at the end of a time range, at the time, or once a date-only day is over. */
    function askAt(task) {
      if (task.dueEnd && task.dueHasTime) return new Date(task.dueEnd);
      if (task.dueHasTime) return new Date(new Date(task.due).getTime() + DEFAULT_LEN);   // 30 minutes after it starts
      var d = nlu.startOfDay(new Date(task.due)); d.setDate(d.getDate() + 1); return d;
    }
    function untilOk(task, next) { return next && (!task.repeatUntil || nlu.startOfDay(next) <= nlu.startOfDay(new Date(task.repeatUntil))); }

    /** Marks this time as missed. A routine notes the missed day and moves on to its next one. Returns the next date or null. */
    function missOne(task) {
      if (task.repeat && task.due) {
        var missed = (task.missedDates || []).slice(), k = dayKey(task.due);
        if (missed.indexOf(k) < 0) missed.push(k);
        var next = nextDate(task, task.due, now());
        var patch = { missedDates: missed, checkedDue: null };
        if (untilOk(task, next)) { patch.due = next.toISOString(); if (task.dueEnd) patch.dueEnd = shiftEnd(task, patch.due); }
        else patch.completed = true;            // that was the last one
        store.update(task.id, patch, now());
        return untilOk(task, next) ? next : null;
      }
      store.update(task.id, { missed: true, missedAt: now().toISOString() }, now());
      return null;
    }

    /** Routines left alone for days (app closed): every day already over counts as missed, so only the latest is asked about. */
    function catchUp(task) {
      var guard = 0;
      while (task.repeat && task.due && ++guard < 400) {
        var next = nextDate(task, task.due, new Date(task.due));
        if (!untilOk(task, next)) break;
        var nextTask = { due: next.toISOString(), dueHasTime: task.dueHasTime, dueEnd: task.dueEnd ? shiftEnd(task, next.toISOString()) : null };
        if (askAt(nextTask) > now()) break;
        var missed = (task.missedDates || []).slice(), k = dayKey(task.due);
        if (missed.indexOf(k) < 0) missed.push(k);
        task = store.update(task.id, { missedDates: missed, due: nextTask.due, dueEnd: nextTask.dueEnd }, now());
      }
      return task;
    }

    /** A goal with an end ("gym every day for 90 days"): missed days not yet added back to its end. */
    function makeUpDays(task) {
      var done = task.madeUpDates || [];
      return (task.missedDates || []).filter(function (k) { return done.indexOf(k) < 0; });
    }
    /** Adds the missed days to the end, so the goal still gets all its days (working days stay working days). */
    function doMakeUp(task) {
      state.lastTaskId = task.id;
      var todo = makeUpDays(task);
      if (!task.repeat || !task.repeatUntil || task.repeat === 'dates' || !todo.length) return reply('No missed days to add to "' + task.title + '".', { highlightIds: [task.id] });
      var t0 = task.due ? new Date(task.due) : new Date(task.repeatUntil);
      var from = new Date(task.repeatUntil); from.setHours(t0.getHours(), t0.getMinutes(), 0, 0);
      var first = null, added = 0;
      for (var i = 0; i < todo.length; i++) {
        var n = nextDate(task, from.toISOString(), from);
        if (!n) break;
        if (!first) first = n;
        from = n; added++;
      }
      if (!added) return reply('No more days fit after the end of "' + task.title + '".', { highlightIds: [task.id] });
      var patch = { repeatUntil: dayIso(nlu.startOfDay(from)), madeUpDates: (task.madeUpDates || []).concat(todo.slice(0, added)) };
      if (task.completed) {                                  // the goal had finished: it comes back for the added days
        patch.completed = false; patch.due = first.toISOString();
        if (task.dueEnd) patch.dueEnd = shiftEnd(task, patch.due);
      }
      task = store.update(task.id, patch, now());
      resetView();
      return reply('Added ' + added + (added === 1 ? ' missed day' : ' missed days') + ' to the end of "' + task.title + '": it now ends on ' + untilText(task) + '.',
        { kind: 'success', changedId: task.id });
    }

    /** Days missed since it was last done ("3 days in a row"). */
    function missedRun(task) {
      var since = task.lastDoneAt ? nlu.startOfDay(new Date(task.lastDoneAt)) : null;
      return (task.missedDates || []).filter(function (k) {
        var p = k.split('-'); return !since || new Date(+p[0], +p[1] - 1, +p[2]) >= since;
      }).length;
    }

    /**
     * Called by the app every so often: the first task whose time is over and that nobody said is done.
     * Asks "Did you do it?" once per occurrence. Returns a reply or null.
     */
    function checkDue() {
      if (state.pending) return null;
      finishShifts();
      var ends = (state.endNotes || []).filter(function (e) { return e.recent; }); state.endNotes = [];
      if (ends.length) {                                         // the end time: "It's 7 PM: "Work" is complete."
        var e0 = ends[0];
        var endNote = reply("It's " + e0.at + ': "' + e0.title + '" is complete' + (e0.late ? ', marked late (it started late)' : '. Well done!') +
          (ends.length > 1 ? ' ' + (ends.length - 1) + ' more ended too.' : ''), { kind: 'success' });
        endNote.view = getView(); endNote.lang = state.lang; endNote.replyLang = rl(); endNote.awaiting = null; endNote.reminder = true;
        return endNote;
      }
      var note = reminderNotice() || holidayNotice();
      if (note) { note.view = getView(); note.lang = state.lang; note.replyLang = rl(); note.awaiting = null; note.reminder = true; remember(); return note; }
      var list = store.ordered(now()).filter(function (t) { return !t.completed && !t.missed && t.due; });
      if (!askCheckIn) { autoMiss(list); return null; }
      for (var i = 0; i < list.length; i++) {
        var task = list[i];
        if (task.repeat) task = catchUp(task);
        if (askAt(task) > now() || task.checkedDue === task.due) continue;
        task = store.update(task.id, { checkedDue: task.due }, now());
        state.pending = { type: 'checkIn', taskId: task.id };
        state.lastTaskId = task.id;
        var whenTxt = task.repeat ? (nlu.startOfDay(new Date(task.due)).getTime() === nlu.startOfDay(now()).getTime() ? 'today' : i18n.formatDue(task.due, false, now(), 'en')) +
          (task.dueHasTime ? ' ' + clockText(task) : '') : 'due ' + i18n.formatDue(task.due, task.dueHasTime, now(), 'en');
        var r = reply(M('checkIn', { title: task.title, when: whenTxt }), { kind: 'confirm', highlightIds: [task.id], changedId: task.id });
        state.pending.ask = questionOf(r.say);
        r.awaiting = 'checkIn'; r.view = getView(); r.lang = state.lang; r.replyLang = rl();
        remember();
        return r;
      }
      return null;
    }

    /** No question: a one-day task not done 18 hours after its time (or end time, or the end of its day) is marked missed. */
    function autoMiss(list) {
      var n = now();
      list.forEach(function (t) {
        if (t.repeat) { catchUp(t); return; }                         // a routine: its past days count as missed
        if (t.parentId || t.loginAt) return;                            // a break, or a shift with a login
        var d = new Date(t.due), end;
        // 18 hours after its time ("gym at 7"), after its end time ("10 to 7"), or after the end of its day (a date only)
        var wait = 18 * 3600e3;
        if (t.dueHasTime && !t.dueEnd) end = d;
        else if (t.dueHasTime) end = new Date(d.getTime() + (((new Date(t.dueEnd).getHours() * 60 + new Date(t.dueEnd).getMinutes()) - (d.getHours() * 60 + d.getMinutes()) + 1440) % 1440) * 60e3);
        else end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
        if (n - end >= wait) store.update(t.id, { missed: true, missedAt: n.toISOString() }, n);
      });
    }

    var LATER = /^(?:later|not yet|wait|abhi nahi|baad mein|baad me|thodi der|pachi|hamna nahi|remind me later|still doing|doing it|in progress|working on it)$/i;
    var MISSED_WORDS = /(?:^|\s)(?:missed|miss|skipped|skip|forgot|forget|didn'?t|did not|couldn'?t|could not|not done|nahi kiya|nahi gaya|nahi gayi|bhool gaya|bhul gaya|bhuli gayo|nathi karyu|chhut gaya|रह गया|नहीं किया|भूल गया|ભૂલી ગયો|નથી કર્યું)(?=\s|$)/i;

    function checkInAnswer(p, text) {
      var task = store.get(p.taskId);
      state.pending = null;
      if (!task) return null;
      var t = nlu.tidy(nlu.stripPolite(nlu.clean(text)));
      if (nlu.isYes(t) || /^(?:done|did it|i did|i did it|completed|finished|ho gaya|kar liya|kari lidhu|thai gayu)$/i.test(t)) return doComplete(task, true);
      var cmd = parse(t);
      // another command ("show missed tasks", "delete milk"): run it; the question can wait
      if (cmd.intent !== 'unknown' && cmd.intent !== 'empty' && cmd.intent !== 'miss' && cmd.intent !== 'complete' && !nlu.isNo(t)) {
        suspend(p);
        return execute(cmd);
      }
      if (MISSED_WORDS.test(' ' + t + ' ') || nlu.isNo(t)) return doMiss(task);
      if (cmd.intent === 'complete') return doComplete(task, true);
      if (LATER.test(t)) return reply(M('checkLater', { title: task.title }));
      state.pending = p;
      return reply(M('checkAgain', { title: task.title }), { kind: 'confirm', highlightIds: [task.id] });
    }

    /** "Did I pay the bill?": done, still to do, late, or missed. */
    function doStatus(task) {
      state.lastTaskId = task.id;
      var hi = { highlightIds: [task.id] };
      if (task.completed) return reply(M('statusDone', { title: task.title, at: i18n.formatDue(task.completedAt, true, now(), rl()), late: !!task.completedLate }), hi);
      if (task.missed) {
        return reply(M('statusMissed', { title: task.title, when: whenShort(task) }), { kind: 'info', highlightIds: [task.id] });
      }
      if (task.repeat) {
        var doneToday = task.lastDoneAt && nlu.startOfDay(new Date(task.lastDoneAt)).getTime() === nlu.startOfDay(now()).getTime();
        var missedToday = (task.missedDates || []).indexOf(dayKey(now())) >= 0;
        var run = missedRun(task);
        return reply(M('statusRoutine', { title: task.title, done: doneToday, missedToday: missedToday, run: run,
          next: i18n.formatDue(task.due, task.dueHasTime, now(), rl()) }), hi);
      }
      var late = task.due && askAt(task) <= now();
      return reply(M('statusTodo', { title: task.title, when: when(task), late: late }), hi);
    }

    /** "3 extra days": a missed (or late) task gets more time and goes back to the to-do list. */
    function doExtend(task, days) {
      days = Math.max(1, Math.min(60, days || 1));
      var base = nlu.startOfDay(now()), old = task.due ? new Date(task.due) : null;
      if (old && nlu.startOfDay(old) > base) base = nlu.startOfDay(old);   // missed in advance: from its own day ("+1" on tomorrow's = the day after)
      base.setDate(base.getDate() + days);
      if (old && task.dueHasTime) base.setHours(old.getHours(), old.getMinutes(), 0, 0);
      var patch = { due: base.toISOString(), dueHasTime: !!(old && task.dueHasTime), missed: false, checkedDue: null, deadline: null,
        extraDays: (task.extraDays || 0) + days, missCount: (task.missCount || 0) + (task.missed ? 1 : 0) };
      if (old && task.dueEnd) patch.dueEnd = shiftEnd(task, patch.due);
      if (!task.originalDue && task.due) patch.originalDue = task.due;
      task = store.update(task.id, patch, now());
      state.lastTaskId = task.id;
      resetView();
      return reply(M('extended', { title: task.title, n: days, when: whenShort(task) }), { kind: 'success', changedId: task.id });
    }

    function extendAnswer(p, text) {
      var task = store.get(p.taskId);
      state.pending = null;
      if (!task) return null;
      var t = nlu.tidy(nlu.stripPolite(nlu.clean(text)));
      var m = t.match(/(?:^|\s)(\d{1,2}|a|an|one|two|three|four|five|six|seven|ten|ek|do|teen|char|paanch)\s*(?:more\s+|extra\s+)?(?:days?|din|divas|દિવસ|दिन)(?=\s|$)/i);
      if (m) return doExtend(task, nlu.dayCount(m[1]));
      if (/^(?:tomorrow|kal|aavtikale)$/i.test(t)) return doExtend(task, 1);
      if (nlu.isYes(t)) { state.pending = { type: 'extend', taskId: task.id, tries: 1 }; return reply(M('howManyDays'), { kind: 'clarify' }); }
      if (nlu.isNo(t) || DONE_MORE.test(t)) return reply(M('staysMissed', { title: task.title }));
      var cmd = parse(t);
      if (cmd.intent !== 'unknown' && cmd.intent !== 'empty') { suspend(p); return execute(cmd); }
      if (!p.tries) { state.pending = { type: 'extend', taskId: task.id, tries: 1 }; return reply(M('howManyDays'), { kind: 'clarify' }); }
      return reply(M('staysMissed', { title: task.title }));
    }

    function doMiss(task) {
      state.lastTaskId = task.id;
      var next = missOne(task);
      task = store.get(task.id);
      resetView();
      if (task.repeat) {
        var run = missedRun(task);
        return reply(M('missedRoutine', { title: task.title, next: next ? i18n.formatDue(next.toISOString(), task.dueHasTime, now(), rl()) : '', run: run }),
          { kind: 'success', changedId: task.id });
      }
      // no "Want a few extra days?" here: more time is given from the list or Edit (+1 day, +2 days, +1 week)
      return reply(M('missedOnce', { title: task.title }), { kind: 'success', changedId: task.id });
    }

    /** A shift (10 AM - 7 PM): log in from its start (late after 15 min), log out from its end = done. */
    function shiftClock(d) { return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(':00 ', ' '); }
    function shiftEnd0(task) {
      var st = new Date(task.due), e = new Date(task.dueEnd);
      return new Date(st.getTime() + (((e.getHours() * 60 + e.getMinutes()) - (st.getHours() * 60 + st.getMinutes()) + 1440) % 1440) * 60e3);
    }
    function doLogin(task) {
      state.lastTaskId = task.id;
      var at = now(), late = !!(task.due && at - new Date(task.due) > 15 * 60e3);
      store.update(task.id, { loginAt: at.toISOString(), loginLate: late }, at);
      resetView();
      var ends = shiftClock(shiftEnd0(task));
      return reply(late
        ? 'Started "' + task.title + '" at ' + shiftClock(at) + ', a bit late (it was set for ' + shiftClock(new Date(task.due)) + '). It ends at ' + ends + ' and completes by itself.'
        : 'Started "' + task.title + '" at ' + shiftClock(at) + '. It ends at ' + ends + ' and completes by itself.',
        { kind: 'success', changedId: task.id });
    }
    function doLogout(task) {
      var lateIn = !!task.loginLate, inAt = task.loginAt ? shiftClock(new Date(task.loginAt)) : '';
      var early = !!(task.due && task.dueEnd && now() < shiftEnd0(task)), outAt = shiftClock(now());
      var late = lateIn || early;                       // yellow: a late login, or less time (logged out before the end)
      var res = doComplete(task, true);
      var t2 = store.get(task.id);
      var lateWhy = early ? 'short' : lateIn ? 'late' : '';
      if (t2) store.update(task.id, task.repeat ? { loginAt: null, loginLate: false, lastDoneLate: late, lastDoneWhy: lateWhy } : { loginAt: null, loginLate: false, lateDone: late, lateWhy: lateWhy }, now());
      var endsAt = task.due && task.dueEnd ? shiftClock(shiftEnd0(task)) : '';
      var next = /Next: .*$/.exec(res.say);                    // an every-day task: when the next one is
      var say;
      if (early && lateIn) say = 'Ended "' + task.title + '" early at ' + outAt + ' (it runs until ' + endsAt + '), after a late start at ' + inAt + '. Marked complete, with short time.';
      else if (early) say = 'Ended "' + task.title + '" early at ' + outAt + ' (it runs until ' + endsAt + '). Marked complete, with short time.';
      else if (lateIn) say = 'Ended "' + task.title + '". Marked complete, but late: it started at ' + inAt + '.';
      else say = 'Ended "' + task.title + '" at ' + outAt + '. Complete, well done!';
      res.say = say + (next ? ' ' + next[0] : '');
      return res;
    }

    /** A routine ticked today, ticked again: not done today after all (today's one comes back). */
    function undoToday(task) {
      state.lastTaskId = task.id;
      if (!task.repeat || !task.lastDoneAt || nlu.startOfDay(new Date(task.lastDoneAt)).getTime() !== nlu.startOfDay(now()).getTime()) return reply(M('already', { title: task.title, done: false }));
      var patch = { lastDoneAt: null, lastDoneLate: false };
      if (onPattern(task, now()) && !isSkipped(task, now()) && task.due && nlu.startOfDay(new Date(task.due)) > nlu.startOfDay(now())) {
        var st = new Date(task.due), d = new Date(now());
        d.setHours(st.getHours(), st.getMinutes(), 0, 0);
        patch.due = d.toISOString();
        if (task.dueEnd) patch.dueEnd = shiftEnd(task, patch.due);
      }
      store.update(task.id, patch, now());
      resetView();
      return reply(M('reopened', { title: task.title }), { kind: 'success', changedId: task.id });
    }

    function doComplete(task, done) {
      state.lastTaskId = task.id;
      if (!!task.completed === done) return reply(M('already', { title: task.title, done: done }), { highlightIds: [task.id] });
      resetView();
      if (!done) {
        store.update(task.id, { completed: false, lateDone: false, onTime: false }, now());
        return reply(M('reopened', { title: task.title }), { kind: 'success', changedId: task.id });
      }
      var next = completeOne(task);
      if (next) return reply(M('nextOccurrence', { title: task.title, when: whenShort(store.get(task.id)) }), { kind: 'success', changedId: task.id });
      return reply(M(task.repeat ? 'seriesDone' : 'completed', { title: task.title }), { kind: 'success', changedId: task.id });
    }

    function askUpdateValue(task, field) {
      state.lastTaskId = task.id;
      state.pending = { type: 'askUpdateValue', taskId: task.id, field: field || 'auto' };
      var key = field === 'title' ? 'askNewName' : field === 'description' ? 'askDescription' : field === 'due' ? 'askDue' : 'askChange';
      return reply(M(key, { title: task.title }), { kind: 'clarify', highlightIds: [task.id] });
    }

    function doUpdate(task, change) {
      var field = change.field || 'auto';
      var value = nlu.tidy(change.value || '').replace(/^(?:say|says|read|reads|be)\s+/i, '');
      var patch = {}, said = [];
      state.lastTaskId = task.id;

      if (field === 'clearDue') {
        if (!task.due) return reply(M('noDue', { title: task.title }));
        patch.due = null; patch.dueHasTime = false; said.push(M('partRemovedDue'));
      } else if (field === 'clearDescription') {
        if (!task.description) return reply(M('noDesc', { title: task.title }));
        patch.description = ''; said.push(M('partRemovedDesc'));
      } else if (!value && !change.parsed) {
        return askUpdateValue(task, field);
      } else if (field === 'title') {
        patch.title = nlu.capitalize(value); said.push(M('partRenamed', { title: patch.title }));
      } else if (field === 'description') {
        patch.description = nlu.capitalize(value); said.push(M('partDesc', { desc: patch.description }));
      } else {
        if (field === 'auto') {
          if (/^(?:completed?|done|finished)$/i.test(value)) return doComplete(task, true);
          if (/^(?:pending|not done|incomplete|not completed|undone|open|to ?do)$/i.test(value)) return doComplete(task, false);
          if (/^(?:no|without(?: a)?|remove(?: the)?|clear(?: the)?)\s+(?:due date|deadline|date|time|due)$/i.test(value)) return doUpdate(task, { field: 'clearDue' });
        }
        if (/^\d{1,2}$/.test(value)) value = 'at ' + value;
        var p = change.parsed || nlu.extractDateTime(value, now());
        var leftover = nlu.tidy(String(p.rest || '').replace(/^(?:be|due|it'?s?|is|now)\b/i, ''));
        if (field === 'due' && !p.found) {
          state.pending = { type: 'askUpdateValue', taskId: task.id, field: 'due' };
          return reply(M('badDue', { value: value }), { kind: 'clarify', highlightIds: [task.id] });
        }
        if (field === 'auto' && leftover) { patch.title = nlu.capitalize(leftover); said.push(M('partRenamed', { title: patch.title })); }
        if (p.found) {
          var d = nlu.resolveDue(p, now(), task);
          if (d && isPast(d) && !task.repeat) return askPastFix(task, d, null);
          if (d) { patch.due = d.due; patch.dueHasTime = d.dueHasTime; patch.dueEnd = d.dueEnd || null; said.push(M('partDue', { when: whenOf(d) })); }
        }
        if (!said.length) return askUpdateValue(task, field);
      }
      var oldTitle = task.title;
      store.update(task.id, patch, now());
      resetView();
      return reply(M('updated', { title: oldTitle, parts: said.join(M('and')) }), { kind: 'success', changedId: task.id });
    }

    function more(n) { return n > 0 ? M('more', { n: n }) : ''; }

    function doSearch(query) {
      query = nlu.cleanTarget(query);
      if (!query) {
        state.pending = { type: 'askSearch' };
        return reply(M('askSearch'), { kind: 'clarify' });
      }
      var found = matcher.rank(query, store.all(), { includeDescription: true, threshold: 0.5 }).map(function (r) { return r.task; });
      if (!found.length) return reply(M('searchNone', { query: query }), { kind: 'error' });
      state.view = { filter: 'all', query: query, resultIds: found.map(function (t) { return t.id; }) };
      state.lastShownIds = state.view.resultIds.slice();
      if (found.length === 1) state.lastTaskId = found[0].id;
      var list = found.slice(0, SPOKEN_LIMIT).map(function (t) { return describe(t); }).join('; ') + more(found.length - SPOKEN_LIMIT);
      return reply(M('searchFound', { n: found.length, query: query, list: list }), { kind: 'success', highlightIds: found.map(function (t) { return t.id; }) });
    }

    /**
     * "find tasks for tomorrow", "find completed tasks", "find late tasks", "find routine tasks",
     * "find tasks at 6 pm", "show tasks for this week", "find completed milk".
     */
    function doFind(f) {
      var day0 = nlu.startOfDay(now());
      var pool = store.ordered(now());
      var days = null;
      if (f.date) days = [new Date(f.date.y, f.date.m, f.date.d)];
      if (f.week) {
        var start = new Date(day0), end;
        if (f.week === 'next') { start.setDate(start.getDate() + (8 - (start.getDay() || 7))); }
        end = new Date(start); end.setDate(end.getDate() + (f.week === 'this' ? 7 - (start.getDay() || 7) : 6));
        days = [];
        for (var d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) days.push(new Date(d));
      }
      var found = pool.filter(function (t) {
        if (f.status === 'done' && !t.completed) return false;
        if (f.status === 'pending' && (t.completed || t.missed)) return false;
        if (f.status === 'missed' && !(t.missed || (t.missedDates && t.missedDates.length))) return false;
        if (f.status === 'late' && (t.completed || t.missed || !t.due || t.repeat || askAt(t) > now())) return false;
        if (f.kind === 'repeat' && !t.repeat) return false;
        if (f.kind === 'goal' && !t.goal) return false;
        if (f.kind === 'deadline' && !t.deadline) return false;
        if (f.kind === 'note' && !t.description) return false;
        if (days) {
          // a routine counts on each day it happens; done tasks count on the day they were due
          var on = days.some(function (dd) {
            if (t.completed) return t.due && nlu.startOfDay(new Date(t.due)).getTime() === nlu.startOfDay(dd).getTime();
            return !!occurrenceOn(t, dd);
          });
          if (!on) return false;
        }
        if (f.time) {
          var at = days ? days.map(function (dd) { return occurrenceOn(t, dd); }).filter(Boolean)[0] : (t.repeat ? nextOccurrenceDate(t) : t.due && new Date(t.due));
          if (!at || !t.dueHasTime) return false;
          var s = new Date(at), e = t.dueEnd ? new Date(s.getTime() + (new Date(t.dueEnd) - new Date(t.due))) : new Date(s.getTime() + 59 * 60000);
          var mins = f.time.h * 60 + (f.time.min || 0), sm = s.getHours() * 60 + s.getMinutes(), em = e.getHours() * 60 + e.getMinutes();
          if (mins < sm || mins > (em <= sm ? sm + 59 : em)) return false;
        }
        return true;
      });
      if (f.text) {
        var byText = matcher.rank(nlu.cleanTarget(f.text), found, { includeDescription: true, threshold: 0.5 }).map(function (r) { return r.task; });
        found = byText;
      }
      var label = findLabel(f);
      if (!found.length) {
        state.view = { filter: 'all', query: label, resultIds: [] };
        return reply(M('findNone', { label: label }), { kind: 'error' });
      }
      state.view = { filter: 'all', query: label, resultIds: found.map(function (t) { return t.id; }) };
      state.lastShownIds = state.view.resultIds.slice();
      if (found.length === 1) state.lastTaskId = found[0].id;
      var list = found.slice(0, SPOKEN_LIMIT).map(function (t, i) { return (found.length > 1 ? (i + 1) + ', ' : '') + describe(t); }).join('; ') + more(found.length - SPOKEN_LIMIT);
      return reply(M('findFound', { n: found.length, label: label, list: list }), { kind: 'success', highlightIds: state.view.resultIds });
    }
    // "late tasks", "routine tasks for tomorrow", "goals", "tasks with notes", "completed tasks about "milk""
    function findLabel(f) {
      var words = [];
      if (f.status) words.push({ done: 'completed', pending: 'pending', missed: 'missed', late: 'late' }[f.status]);
      if (f.kind === 'repeat') words.push('routine');
      words.push(f.kind === 'goal' ? 'goals' : f.kind === 'deadline' ? 'deadlines' : 'tasks');
      if (f.kind === 'note') words.push('with notes');
      if (f.week) words.push(f.week + ' week');
      if (f.date) words.push('for ' + i18n.formatDue(new Date(f.date.y, f.date.m, f.date.d).toISOString(), false, now(), 'en'));
      if (f.time) words.push('at ' + nlu.formatTime(new Date(2026, 0, 1, f.time.h, f.time.min || 0)));
      if (f.text) words.push('about "' + f.text + '"');
      return words.join(' ');
    }
    function nextOccurrenceDate(t) { return t.due ? new Date(t.due) : null; }

    /** "What's my next task?": the next thing coming up (routines included, holidays skipped). */
    function doNextTask() {
      var cands = store.ordered(now()).filter(function (t) { return !t.completed && !t.missed && t.due; }).map(function (t) {
        var at = new Date(t.due), guard = 0;
        // a routine's or task's time still ahead (or today's date-only task)
        while (t.repeat && (t.dueHasTime ? at < now() : nlu.startOfDay(at) < nlu.startOfDay(now())) && ++guard < 400) {
          var n = nextDate(t, at.toISOString(), at); if (!n) break; at = n;
        }
        return { t: t, at: at };
      }).filter(function (c) { return c.t.dueHasTime ? c.at >= now() : nlu.startOfDay(c.at) >= nlu.startOfDay(now()); })
        .sort(function (a, b) { return a.at - b.at; });
      var late = store.ordered(now()).filter(function (t) { return !t.completed && !t.missed && !t.repeat && t.due && askAt(t) <= now(); });
      if (!cands.length && !late.length) {
        var undated = store.ordered(now()).filter(function (t) { return !t.completed && !t.due; });
        return reply(undated.length ? M('nextUndated', { title: undated[0].title }) : M('nothingNext'));
      }
      var say = '';
      if (cands.length) {
        var c = cands[0];
        state.lastTaskId = c.t.id;
        say = M('nextIs', { title: c.t.title, when: i18n.formatDue(c.at.toISOString(), c.t.dueHasTime, now(), 'en') + (c.t.dueEnd && c.t.dueHasTime ? ' to ' + nlu.formatTime(new Date(c.at.getTime() + (new Date(c.t.dueEnd) - new Date(c.t.due)))) : '') });
        if (cands[1]) say += ' ' + M('afterThat', { title: cands[1].t.title, when: i18n.formatDue(cands[1].at.toISOString(), cands[1].t.dueHasTime, now(), 'en') });
      }
      if (late.length) say = M('lateFirst', { n: late.length, title: late[0].title }) + (say ? ' ' + say : '');
      return reply(say, { highlightIds: cands.slice(0, 1).map(function (c) { return c.t.id; }).concat(late.map(function (t) { return t.id; })) });
    }

    /* ---------------- the assistant's own answers: plan, best time, free time, fix my day, progress, tips ---------------- */

    var DAY_START = 7, DAY_END = 22;   // the part of the day suggestions use (7 AM - 10 PM)
    function hm(ms) { return nlu.formatTime(new Date(ms)); }
    function dayWord(d) { return i18n.formatDue(nlu.startOfDay(d).toISOString(), false, now(), 'en'); }
    function sameDay(a, b) { return nlu.startOfDay(a).getTime() === nlu.startOfDay(b).getTime(); }

    /** What happens on a day: [{ task, start, end, timed }] (routines and breaks included, holidays skipped). */
    function dayItems(day) {
      var out = [];
      store.all().forEach(function (t) {
        if (t.completed || t.missed) return;
        var at = occurrenceOn(t, day);
        if (!at) return;
        var len = t.dueEnd && t.dueHasTime ? new Date(t.dueEnd) - new Date(t.due) : 0;
        out.push({ task: t, start: at.getTime(), end: at.getTime() + (len || (t.dueHasTime ? DEFAULT_LEN : 0)), timed: !!t.dueHasTime });
      });
      // by time; things with only a date come after the timed ones
      return out.sort(function (a, b) { return (a.timed ? a.start : a.start + 86399000) - (b.timed ? b.start : b.start + 86399000); });
    }
    /** Free gaps of at least `minMinutes` on a day, between 7 AM and 10 PM (from now on, for today). */
    function freeGaps(day, minMinutes) {
      var d0 = nlu.startOfDay(day), from = new Date(d0).setHours(DAY_START, 0, 0, 0), to = new Date(d0).setHours(DAY_END, 0, 0, 0);
      if (sameDay(day, now())) { var n = now().getTime(); n = Math.ceil(n / 900000) * 900000; from = Math.max(from, n); }
      var busy = dayItems(day).filter(function (x) { return x.timed && !x.task.parentId; }).map(function (x) { return [x.start, x.end]; });
      // a break inside a job is free time inside it
      store.all().forEach(function (k) {
        if (!k.parentId || k.completed) return;
        var at = occurrenceOn(k, day); if (!at) return;
        var ks = at.getTime(), ke = ks + (k.dueEnd ? new Date(k.dueEnd) - new Date(k.due) : 15 * 60000);
        busy = busy.reduce(function (acc, b) { if (ks >= b[0] && ke <= b[1]) { acc.push([b[0], ks]); acc.push([ke, b[1]]); } else acc.push(b); return acc; }, []);
      });
      busy.sort(function (a, b) { return a[0] - b[0]; });
      var gaps = [], cur = from;
      busy.forEach(function (b) { if (b[0] > cur) gaps.push([cur, Math.min(b[0], to)]); cur = Math.max(cur, b[1]); });
      if (cur < to) gaps.push([cur, to]);
      return gaps.filter(function (g) { return g[1] - g[0] >= (minMinutes || 30) * 60000; });
    }
    function gapsText(gaps) {
      return joinAnd(gaps.slice(0, 3).map(function (g) { return hm(g[0]) + ' to ' + hm(g[1]); }));
    }

    // how long things usually take, and the part of the day they suit
    var KINDS = [
      { re: /gym|workout|exercise|run|jog|walk|yoga|swim|cycle|cycling|sport|football|cricket|badminton|tennis|training/i, len: 60, pref: [[6, 9], [17, 20]], why: 'a good time to work out' },
      { re: /study|read|learn|revise|homework|practice|course|lecture|exam|book/i, len: 60, pref: [[18, 21], [9, 12]], why: 'a quiet time to focus' },
      { re: /call|phone|ring|meet|meeting|catch up|talk/i, len: 30, pref: [[11, 13], [16, 19]], why: 'when people are usually free' },
      { re: /shop|grocer|buy|market|mall|pick up|store|bank|post office/i, len: 60, pref: [[17, 20], [10, 12]], why: 'shops are open then' },
      { re: /clean|laundry|wash|cook|tidy|dishes|iron/i, len: 45, pref: [[8, 11], [17, 20]], why: '' },
      { re: /pay|bill|email|mail|reply|form|book|ticket|renew|apply/i, len: 15, pref: [[10, 13], [14, 17]], why: 'a quick one for a short gap' },
      { re: /sleep|nap|rest|relax|break|meditat/i, len: 30, pref: [[13, 16], [20, 22]], why: '' }
    ];
    function kindOf(title) { return KINDS.filter(function (k) { return k.re.test(title); })[0] || null; }

    /** The best slot of `minutes` on a day for something like `title`. */
    function bestSlot(day, minutes, title) {
      var gaps = freeGaps(day, minutes), kind = kindOf(title || ''), len = minutes * 60000;
      if (!gaps.length) return null;
      var d0 = nlu.startOfDay(day);
      var prefs = kind ? kind.pref : [[9, 12], [14, 18]];
      for (var i = 0; i < prefs.length; i++) {
        var ps = new Date(d0).setHours(prefs[i][0], 0, 0, 0), pe = new Date(d0).setHours(prefs[i][1], 0, 0, 0);
        for (var j = 0; j < gaps.length; j++) {
          var s = Math.max(gaps[j][0], ps), e = Math.min(gaps[j][1], pe);
          if (e - s >= len) return { start: s, end: s + len, why: kind && kind.why };
        }
      }
      return { start: gaps[0][0], end: gaps[0][0] + len, why: '' };
    }

    /** "Which time is good for gym?", "when should I call mom?", "find a slot for 1 hour tomorrow" */
    function doSuggestTime(cmd) {
      var task = null, title = cmd.target || '';
      if (title === 'it') task = state.lastTaskId && store.get(state.lastTaskId);
      else if (title) {
        var m = matcher.rank(nlu.cleanTarget(title), store.ordered(now()).filter(function (t) { return !t.completed; })).filter(function (r) { return r.score >= 1; });
        if (m.length) task = m[0].task;
      }
      if (task) title = task.title;
      var kind = kindOf(title);
      var minutes = cmd.minutes || (task && task.dueEnd && task.dueHasTime ? (new Date(task.dueEnd) - new Date(task.due)) / 60000 : 0) || (kind ? kind.len : 60);
      var days = cmd.day ? [new Date(cmd.day.y, cmd.day.m, cmd.day.d)] : [now(), new Date(nlu.startOfDay(now()).getTime() + 86400000)];
      var slot = null, day = null;
      for (var i = 0; i < days.length && !slot; i++) { slot = bestSlot(days[i], minutes, title); day = days[i]; }
      if (!slot) return reply(M('noFreeSlot', { day: dayWord(days[0]) }));
      state.pending = { type: 'setSuggest', taskId: task ? task.id : null, title: nlu.capitalize(title || 'Free time'), slot: slot };
      var what = title ? '"' + nlu.capitalize(title) + '"' : minutes >= 60 && minutes % 30 === 0 ? (minutes / 60) + (minutes === 60 ? ' hour' : ' hours') : minutes + ' minutes';
      return reply(M('bestTime', { what: what, when: dayWord(day) + ' from ' + hm(slot.start) + ' to ' + hm(slot.end), why: slot.why, existing: !!task }),
        { kind: 'confirm', highlightIds: task ? [task.id] : [] });
    }
    function applySuggestion(p, slot) {
      var due = new Date(slot.start).toISOString(), end = new Date(slot.end).toISOString();
      var task = p.taskId && store.get(p.taskId);
      if (task) {
        if (task.repeat) task = setClock(task, { found: true, time: { h: new Date(slot.start).getHours(), min: new Date(slot.start).getMinutes() }, end: { h: new Date(slot.end).getHours(), min: new Date(slot.end).getMinutes() } });
        else task = store.update(task.id, { due: due, dueEnd: end, dueHasTime: true, missed: false }, now());
      } else task = store.add({ title: p.title, due: due, dueEnd: end, dueHasTime: true }, now());
      state.lastTaskId = task.id;
      resetView();
      return reply(M('setForYou', { title: task.title, when: task.repeat ? when(task) : whenShort(task) }), { kind: 'success', changedId: task.id });
    }

    /** "When am I free tomorrow?" */
    function doFreeTime(d) {
      var day = d ? new Date(d.y, d.m, d.d) : now();
      var gaps = freeGaps(day, 30);
      if (!gaps.length) return reply(M('noFreeTime', { day: dayWord(day) }));
      var total = gaps.reduce(function (a, g) { return a + (g[1] - g[0]); }, 0) / 3600000;
      return reply(M('freeGaps', { day: dayWord(day), list: gapsText(gaps), hours: Math.round(total * 2) / 2, more: gaps.length > 3 }));
    }

    /** "What should I do today?" / "plan my day": late first, then the day in order, free time with a suggestion, deadlines. */
    function doPlanDay(d) {
      var day = d ? new Date(d.y, d.m, d.d) : now(), today = sameDay(day, now());
      var pending = store.ordered(now()).filter(function (t) { return !t.completed && !t.missed; });
      var late = today ? pending.filter(function (t) { return !t.repeat && t.due && askAt(t) <= now(); }) : [];
      var items = dayItems(day).filter(function (x) { return !x.task.parentId && (!today || x.end > now().getTime() || !x.timed); });
      var lateIds = late.map(function (t) { return t.id; });
      items = items.filter(function (x) { return lateIds.indexOf(x.task.id) < 0; });
      var soon = pending.filter(function (t) { return t.deadline && t.due && !sameDay(new Date(t.due), day) && new Date(t.due) - nlu.startOfDay(day) < 4 * 86400000 && new Date(t.due) > nlu.startOfDay(day); });
      var undated = pending.filter(function (t) { return !t.due; });
      var parts = [];
      if (late.length) parts.push(M('planLate', { list: joinAnd(late.slice(0, 2).map(function (t) { return '"' + t.title + '"'; })), n: late.length }));
      if (items.length) {
        parts.push(M('planDay', { day: dayWord(day), list: joinAnd(items.slice(0, 4).map(function (x) {
          return '"' + x.task.title + '"' + (x.timed ? ' at ' + hm(x.start) + (x.task.dueEnd ? ' to ' + hm(x.end) : '') : '');
        })), more: items.length > 4 ? items.length - 4 : 0 }));
      } else parts.push(M('planEmpty', { day: dayWord(day) }));
      var gaps = freeGaps(day, 45);
      if (gaps.length) {
        var pick = undated[0] || null;
        parts.push(M('planFree', { list: gapsText(gaps.slice(0, 2)), pick: pick ? pick.title : '' }));
      }
      if (soon.length) parts.push(M('planSoon', { title: soon[0].title, when: whenShort(soon[0]) }));
      if (!late.length && !items.length && !undated.length) parts.push(M('planNothing'));
      state.view = { filter: 'all', query: 'plan for ' + dayWord(day), resultIds: late.concat(items.map(function (x) { return x.task; })).map(function (t) { return t.id; }).filter(function (id, i, a) { return a.indexOf(id) === i; }) };
      if (!state.view.resultIds.length) resetView();
      if (pick) { state.pending = null; }
      return reply(parts.join(' '), { highlightIds: state.view.resultIds || [] });
    }

    /** "How can I fix my day?", "any clashes?", "I'm too busy" */
    function doFixDay(d) {
      var days = d ? [new Date(d.y, d.m, d.d)] : [now(), new Date(nlu.startOfDay(now()).getTime() + 86400000)];
      for (var i = 0; i < days.length; i++) {
        var items = dayItems(days[i]).filter(function (x) { return x.timed && (!sameDay(days[i], now()) || x.end > now().getTime()); });
        for (var a = 0; a < items.length; a++) for (var b = a + 1; b < items.length; b++) {
          var A = items[a], B = items[b];
          if (related(A.task, B.task) || B.start >= A.end) continue;
          var sa = [A.start, A.end], sb = [B.start, B.end];
          if (inside(sa, sb) || inside(sb, sa)) continue;
          // move the shorter / one-time one to the next free slot
          var mv = (B.task.repeat && !A.task.repeat) || (B.end - B.start > A.end - A.start) ? A : B, keep = mv === A ? B : A;
          var slot = bestSlot(days[i], (mv.end - mv.start) / 60000, mv.task.title);
          if (slot && !(slot.start < keep.end && slot.end > keep.start)) {
            state.pending = { type: 'setSuggest', taskId: mv.task.id, title: mv.task.title, slot: slot };
            return reply(M('clashFound', { a: keep.task.title, b: mv.task.title, at: hm(Math.max(A.start, B.start)), day: dayWord(days[i]), to: hm(slot.start) }),
              { kind: 'confirm', highlightIds: [A.task.id, B.task.id] });
          }
          return reply(M('clashNoFix', { a: keep.task.title, b: mv.task.title, day: dayWord(days[i]) }), { highlightIds: [A.task.id, B.task.id] });
        }
      }
      // too full? offer to move a task without a set time to tomorrow
      var today = dayItems(now()).filter(function (x) { return !x.task.parentId && !x.task.repeat; });
      var late = store.ordered(now()).filter(function (t) { return !t.completed && !t.missed && !t.repeat && t.due && askAt(t) <= now(); });
      if (late.length) {
        var lt = late[0], slot2 = bestSlot(now(), 30, lt.title) || bestSlot(new Date(nlu.startOfDay(now()).getTime() + 86400000), 30, lt.title);
        if (slot2) {
          state.pending = { type: 'setSuggest', taskId: lt.id, title: lt.title, slot: slot2 };
          return reply(M('lateFix', { title: lt.title, when: dayWord(new Date(slot2.start)) + ' at ' + hm(slot2.start) }), { kind: 'confirm', highlightIds: [lt.id] });
        }
      }
      if (today.length > 6) return reply(M('tooFull', { n: today.length }));
      var gaps = freeGaps(now(), 30);
      return reply(M('dayFine', { free: gaps.length ? gapsText(gaps.slice(0, 2)) : '' }));
    }

    /** "How am I doing?", "what did I finish today?" */
    function doProgress() {
      var all = store.all().filter(function (t) { return !t.parentId; });
      var day0 = nlu.startOfDay(now()).getTime(), week0 = day0 - ((now().getDay() + 6) % 7) * 86400000;
      var doneOn = function (from) {
        return all.filter(function (t) {
          var at = t.completed && t.completedAt ? new Date(t.completedAt).getTime() : t.lastDoneAt ? new Date(t.lastDoneAt).getTime() : 0;
          return at >= from;
        });
      };
      var today = doneOn(day0), week = doneOn(week0);
      var missed = all.filter(function (t) { return !t.completed && (t.missed || (t.missedDates && t.missedDates.length)); });
      var late = all.filter(function (t) { return !t.completed && !t.missed && !t.repeat && t.due && askAt(t) <= now(); });
      var left = all.filter(function (t) { return !t.completed && !t.missed; });
      return reply(M('progressSay', { today: today.length, todayList: joinAnd(today.slice(0, 3).map(function (t) { return '"' + t.title + '"'; })),
        week: week.length, left: left.length, late: late.length, missed: missed.length }));
    }

    /**
     * Things said to the assistant itself, which work even in the middle of a question:
     * "wait" (pause), "say that again", "oops, I made a mistake" (offer undo), "I was talking to someone else" (ignore).
     */
    function forgetLastMemoryUse() {
      if (state.fromMemory && learned.known[state.fromMemory]) { delete learned.known[state.fromMemory]; saveLearned(); }
      state.fromMemory = null;
    }

    function asides(text) {
      var c = nlu.chatCommand(nlu.stripPolite(text));
      if (c && (c.key === 'notYou' || c.key === 'wrong' || c.key === 'mistake')) forgetLastMemoryUse();
      if (/^(?:undo|undo that|undo it|go back|revert)$/i.test(nlu.tidy(text))) forgetLastMemoryUse();
      if (c && c.key === 'history') return doHistory(c);
      if (!c) return null;
      if (c.key === 'wait') {
        var ask = state.pending && state.pending.ask;
        return reply(M('takeYourTime', { ask: ask || '' }), { kind: state.pending ? 'clarify' : 'info' });
      }
      if (c.key === 'repeat' && state.pending) return reply(state.lastSay || state.pending.ask || M('nothingToRepeat'), { repeated: true, kind: 'clarify' });
      if (c.key === 'notYou') {
        // whatever the last sentence changed is taken back, and a question it raised is dropped
        var lastCh = state.history && state.history[state.history.length - 1];
        state.lastUnknown = null; state.guessedTaskId = null;
        if (state.pending && /^(?:confirmCreateGuess|more|setup|actOn|disambiguate|askTitle|askTarget|confirmDelete|setSuggest)$/.test(state.pending.type)) {
          var pt = state.pending.taskId && store.get(state.pending.taskId);
          if (pt && pt.draft) store.discard(pt.id);
          state.pending = null;
        }
        if (lastCh && lastCh.turn === state.turn - 1) {
          state.history.pop();
          store.restore(lastCh.before);
          state.justUndid = true;
          resetView();
          return reply(M('ignoredAndUndone', { what: lastCh.said }), { kind: 'success' });
        }
        return reply(M('ignored'));
      }
      if (c.key === 'mistake') {
        var last = state.history && state.history[state.history.length - 1];
        if (!last) return reply(M('noProblemAgain'));
        state.pending = { type: 'confirmUndo', what: last.said };
        return reply(M('offerUndo', { what: last.said }), { kind: 'confirm' });
      }
      return null;
    }

    /** "What did I ask before?", "what did we talk about?" */
    function doHistory() {
      // what you asked or told it (not short answers like "yes" / "no", and not this question itself)
      var mine = learned.history.filter(function (h) {
        return h.said && !/^what (?:did i|was my)/i.test(h.said) && !nlu.isYes(h.said) && !nlu.isNo(h.said) && !DONE_MORE.test(nlu.tidy(h.said.toLowerCase()));
      });
      if (!mine.length) return reply(M('historyNone'), { memoryQuery: true });
      var last = mine.slice(-4).reverse().map(function (h) {
        var at = new Date(h.at), when = nlu.startOfDay(at).getTime() === nlu.startOfDay(now()).getTime() ? nlu.formatTime(at) : i18n.formatDue(at.toISOString(), true, now(), 'en');
        return '"' + h.said + '" (' + when + ')';
      });
      return reply(M('historyList', { list: joinAnd(last), n: learned.history.length }), { memoryQuery: true });
    }

    var JOKES = [
      'Why did the to-do list go to therapy? It had too many unresolved issues.',
      'I told my tasks a joke. They did not laugh, they just kept piling up.',
      'My favourite exercise is a cross between a lunge and a crunch. I call it lunch.',
      'Why do calendars never get lonely? Their days are always booked.'
    ];
    /** Talking with the assistant: "say that again", "that's wrong", "who are you", "speak slower", jokes, the time. */
    function doChat(key) {
      var n = now();
      switch (key) {
        case 'repeat': return state.lastSay ? reply(state.lastSay, { repeated: true }) : reply(M('nothingToRepeat'));
        case 'wrong': return reply(M('sorryWrong', { canUndo: !!(state.history && state.history.length) }));
        case 'who': return reply(M('whoAmI'));
        case 'there': return reply(M('imHere'));
        case 'ack': return reply(M('ackChat'));
        case 'slower': return reply(M('voiceSlower'), { voice: { rate: -0.15 } });
        case 'faster': return reply(M('voiceFaster'), { voice: { rate: 0.15 } });
        case 'louder': return reply(M('voiceLouder'), { voice: { volume: 0.15 } });
        case 'quieter': return reply(M('voiceQuieter'), { voice: { volume: -0.2 } });
        case 'mute': return reply(M('voiceMuted'), { voice: { mute: true } });
        case 'unmute': return reply(M('voiceOn'), { voice: { mute: false } });
        case 'joke': return reply(JOKES[vary ? Math.floor(Math.random() * JOKES.length) : 0]);
        case 'time': return reply(M('timeNow', { time: nlu.formatTime(n) }));
        case 'date': return reply(M('dateNow', { date: n.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) }));
        case 'bye': return reply(M('byeSay'));
      }
      return reply(M('ackChat'));
    }

    var TIPS = [
      'Start with the smallest task. A quick win makes the next one easier.',
      'Try 25 minutes of focus, then a 5-minute break. Say "find a slot for 25 minutes" and I will find the time.',
      'Pick just one important task for today and do it first.',
      'Put your phone in another room for the next half hour.',
      'If a task takes less than two minutes, do it now.',
      'Break a big task into small steps and add the first step as its own task.',
      'Plan tomorrow tonight: say "plan tomorrow".'
    ];
    function doTip() {
      var late = store.ordered(now()).filter(function (t) { return !t.completed && !t.missed && !t.repeat && t.due && askAt(t) <= now(); });
      var tip = TIPS[vary ? Math.floor(Math.random() * TIPS.length) : 0];
      if (late.length) tip = M('tipLate', { title: late[0].title }) + ' ' + tip;
      return reply(M('tipSay', { tip: tip }));
    }

    /** "I bought milk", "I went to the gym", "check milk": done, if it really is one of the tasks. */
    function doDoneClaim(cmd) {
      var pool = store.ordered(now()).filter(function (t) { return !t.completed; });
      for (var i = 0; i < cmd.targets.length; i++) {
        var ct = nlu.cleanTarget(cmd.targets[i]);
        if (!ct) continue;
        var ranked = matcher.rank(ct, pool).filter(function (r) { return r.score >= 1; });
        if (ranked.length === 1 || (ranked.length > 1 && ranked[0].score > ranked[1].score + 0.3)) return doComplete(ranked[0].task, true);
        if (ranked.length > 1) return askWhich('complete', null, ranked.map(function (r) { return r.task; }), ct);
      }
      return execute(cmd.fallback);
    }

    /* ---------------- undo ---------------- */

    /** "undo": puts the tasks back the way they were before the last change. */
    function doUndo() {
      var last = state.history && state.history.pop();
      if (!last) return reply(M('nothingToUndo'));
      store.restore(last.before);
      state.justUndid = true;
      state.pending = null;
      state.suspended = [];
      resetView();
      return reply(M('undone', { what: last.said }), { kind: 'success' });
    }

    function doList(filter) {
      state.view = { filter: filter || 'all', query: '', resultIds: null };
      var ordered = store.ordered(now());
      var pending = ordered.filter(function (t) { return !t.completed; });
      var done = ordered.filter(function (t) { return t.completed; });
      if (!ordered.length) return reply(M('listEmpty'));
      function read(list) {
        return list.slice(0, SPOKEN_LIMIT).map(function (t) {
          return M('listItem', { n: ordered.indexOf(t) + 1, title: t.title, when: when(t) });
        }).join('; ') + more(list.length - SPOKEN_LIMIT);
      }
      if (filter === 'completed') return reply(done.length ? M('listCompleted', { n: done.length, list: read(done) }) : M('noneCompleted'));
      if (filter === 'missed') {
        var missedList = ordered.filter(function (t) { return t.missed || (t.missedDates && t.missedDates.length); });
        return reply(missedList.length ? M('listMissed', { n: missedList.length, list: missedList.slice(0, SPOKEN_LIMIT).map(function (t) {
          return '"' + t.title + '"' + (t.missedDates && t.missedDates.length ? ', missed ' + t.missedDates.length + (t.missedDates.length === 1 ? ' day' : ' days') : '');
        }).join('; ') }) : M('noneMissed'));
      }
      if (filter === 'pending') return reply(pending.length ? M('listPending', { n: pending.length, list: read(pending) }) : M('nonePending'));
      return reply(M('listAll', { p: pending.length, c: done.length, list: pending.length ? read(pending) : '' }));
    }

    /* ---------------- several tasks at once ---------------- */

    var MANY_ALL = /^(?:all|everything|sab|sabhi|saare|sare|badha|badhu|सब|सभी|सारे|બધા|બધું|બધાં)$/i;
    var MANY_BOTH = /^(?:both|dono|donon|दोनों|दोनो|બંને|બન્ને|banne|bane)$/i;
    var ORD_WORDS = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, last: -1 };
    var MANY_FILL = /^(?:the|one|ones|task|tasks|item|items|wala|wale|wali|वाला|वाले|वाली|टास्क|ટાસ્ક|વાળું|વાળા|and|aur|और|ane|અને|n|end|an|in|ten|plus|of|them|number|no|#|tasks?|please|delete|remove)$/i;
    var PENDING_WORD = /(?:^|\s)(?:pending|open|remaining|बाकी|पेंडिंग|બાકી|પેન્ડિંગ)(?=\s|$)/i;
    var DONE_WORD = /(?:^|\s)(?:completed?|done|finished|पूरे|पूरा|કમ્પ્લીટ|પૂરા)(?=\s|$)/i;

    /**
     * "first and second", "first 10 second Bhoot" (misheard "first and second both"),
     * "1 and 2", "both", "all pending" -> { indices } | { both } | { all, status } | null
     */
    function manyRefs(text) {
      var raw = nlu.tidy(String(text || '').toLowerCase().replace(/[,&.!?]/g, ' '))
        .replace(/(^|\s)(?:bhoot|bhut|booth|boat|bot|bowth|boath|बोथ|भूत)(?=\s|$)/g, '$1both');
      var words = raw.split(' ').filter(Boolean).map(nlu.fixOrdinal); // "fast and sekand" -> first, second
      if (!words.length) return null;
      var ords = [], digits = [], other = [], both = false, all = false;
      words.forEach(function (w) {
        if (MANY_BOTH.test(w)) both = true;
        else if (MANY_ALL.test(w)) all = true;
        else if (ORD_WORDS[w]) ords.push(ORD_WORDS[w]);
        else if (/^\d+$/.test(w)) digits.push(parseInt(w, 10));
        else if (nlu.parseIndex(w)) ords.push(nlu.parseIndex(w));
        else if (!MANY_FILL.test(w) && !PENDING_WORD.test(w) && !DONE_WORD.test(w)) other.push(w);
      });
      if (other.length) return null;
      if (ords.length >= 2) return { indices: unique(ords) };          // "10" between ordinals was a misheard "and"
      if (!ords.length && digits.length >= 2) {
        if (digits.length >= 3 && digits.indexOf(10) > 0 && digits.indexOf(10) < digits.length - 1) digits.splice(digits.indexOf(10), 1);
        return { indices: unique(digits) };
      }
      if (ords.length === 1 && digits.length === 1 && digits[0] !== 10) return { indices: unique(ords.concat(digits)) };
      if (both && !ords.length && !digits.length) return { both: true };
      if (all && !ords.length && !digits.length) return { all: true, status: PENDING_WORD.test(raw) ? 'pending' : DONE_WORD.test(raw) ? 'done' : null };
      return null;
    }
    function unique(a) { return a.filter(function (x, i) { return a.indexOf(x) === i; }); }

    function pickMany(many, list) {
      if (many.both || many.all) return list.slice();
      return unique(many.indices.map(function (i) { return i === -1 ? list[list.length - 1] : list[i - 1]; }).filter(Boolean));
    }

    function titlesOf(tasks) {
      var q = tasks.map(function (t) { return '"' + t.title + '"'; });
      return q.length <= 1 ? q.join('') : q.slice(0, -1).join(', ') + ' and ' + q[q.length - 1];
    }

    function dispatchMany(intent, tasks, payload) {
      if (tasks.length === 1) return dispatch(intent, tasks[0], payload);
      var ids = tasks.map(function (t) { return t.id; });
      if (intent === 'delete') {
        state.pending = { type: 'confirmDeleteMany', ids: ids };
        return reply(M('confirmDeleteMany', { n: tasks.length, list: titlesOf(tasks) }), { kind: 'confirm', highlightIds: ids });
      }
      if (intent === 'complete' || intent === 'uncomplete') {
        var done = intent === 'complete';
        var changed = tasks.filter(function (t) { return !!t.completed !== done; });
        changed.forEach(function (t) { if (done) completeOne(t); else store.update(t.id, { completed: false }, now()); });
        resetView();
        if (!changed.length) return reply(M('alreadyMany', { done: done }));
        return reply(M(done ? 'completedMany' : 'reopenedMany', { n: changed.length, list: titlesOf(changed) }), { kind: 'success', highlightIds: ids });
      }
      return askWhich(intent, payload, tasks, M('oneAtATime'));
    }

    /* ---------------- resolving which task is meant ---------------- */

    function resolve(intent, target, payload) {
      var many = manyRefs(target);
      if (many) {
        var listForMany;
        if (many.both) {
          var shown = (state.lastShownIds || []).map(store.get).filter(Boolean);
          listForMany = shown.length === 2 ? shown : store.ordered(now()).length === 2 ? store.ordered(now()) : null;
          if (!listForMany) return { response: reply(M('whichTwo'), { kind: 'clarify' }) };
        } else if (many.all) {
          listForMany = store.ordered(now()).filter(function (x) {
            return many.status === 'pending' ? !x.completed : many.status === 'done' ? x.completed : true;
          });
          if (!listForMany.length) return { response: reply(M('noStatus', { done: many.status === 'done' }), { kind: 'error' }) };
        } else listForMany = pickMany(many, store.ordered(now()));
        if (!listForMany.length) return { response: reply(M('noNumber', { n: many.indices.join(', '), total: store.ordered(now()).length }), { kind: 'error' }) };
        if (listForMany.length === 1) return { task: listForMany[0] };
        return { tasks: listForMany };
      }
      var t = nlu.cleanTarget(target || '');
      if (!t && target && nlu.isPronoun(target)) t = 'it';
      if (/^(?:the\s+|a\s+|my\s+)?(?:task|tasks|todo|item|one|टास्क|ટાસ્ક|kaam|काम|કામ)$/i.test(nlu.tidy(t))) t = '';   // "delete task"
      if (!t) {
        var choices = store.ordered(now()).filter(function (x) {
          return intent === 'complete' ? !x.completed : intent === 'uncomplete' ? x.completed : true;
        });
        // "delete task": the task we were just working on ("Should I delete …?" confirms it)
        var recent = state.lastTaskId && store.get(state.lastTaskId);
        if (recent && recent.draft) recent = null;
        if (!recent && intent === 'delete') recent = store.ordered(now()).slice().sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; })[0];
        if (recent && (intent === 'delete' || choices.length === 1)) return { task: recent };
        if (choices.length >= 2 && choices.length <= SPOKEN_LIMIT) {
          state.pending = { type: 'disambiguate', intent: intent, payload: payload, candidateIds: choices.map(function (c) { return c.id; }) };
          state.lastShownIds = state.pending.candidateIds.slice();
          return { response: reply(M('whichOfAll', { intent: intent, list: choices.map(function (c, i) { return (i + 1) + ', "' + c.title + '"'; }).join('; ') }),
            { kind: 'clarify', highlightIds: state.pending.candidateIds }) };
        }
        state.pending = { type: 'askTarget', intent: intent, payload: payload };
        return { response: reply(M('whichTask', { intent: intent }), { kind: 'clarify' }) };
      }
      if (nlu.isPronoun(t)) {
        var last = state.lastTaskId && store.get(state.lastTaskId);
        if (last) return { task: last };
        state.pending = { type: 'askTarget', intent: intent, payload: payload };
        return { response: reply(M('whichMean'), { kind: 'clarify' }) };
      }
      // "mark today's tasks done", "delete tomorrow's tasks": the tasks of that day
      var dayRef = t.match(/^(?:all\s+(?:of\s+)?)?(?:my\s+)?(today|tomorrow|yesterday)(?:'s|s)?(?:\s+(?:tasks?|todos?|ones|list))?$/i);
      if (dayRef) {
        var dd = nlu.extractAnyDate(dayRef[1], now()).date;
        var onDay = dd ? store.ordered(now()).filter(function (x) {
          if (intent === 'uncomplete') return x.completed && x.due && nlu.startOfDay(new Date(x.due)).getTime() === new Date(dd.y, dd.m, dd.d).getTime();
          return !x.completed && !!occurrenceOn(x, new Date(dd.y, dd.m, dd.d));
        }) : [];
        if (!onDay.length) return { response: reply(M('noneThatDay', { day: dayRef[1].toLowerCase() }), { kind: 'error' }) };
        return onDay.length === 1 ? { task: onDay[0] } : { tasks: onDay };
      }
      // "remove pending", "पेंडिंग वाला हटाओ", "પૂરું થયેલું કાઢો"
      var sm = t.match(STATUS_REF);
      if (sm) {
        var wantDone = !!sm[2];
        var byStatus = store.ordered(now()).filter(function (x) { return !!x.completed === wantDone; });
        if (!byStatus.length) return { response: reply(M('noStatus', { done: wantDone }), { kind: 'error' }) };
        if (byStatus.length === 1) return { task: byStatus[0] };
        return { response: askWhich(intent, payload, byStatus, M('statusLabel', { done: wantDone })) };
      }
      var idx = nlu.parseIndex(t);
      if (idx) {
        var ordered = store.ordered(now());
        var byIdx = idx === -1 ? ordered[ordered.length - 1] : ordered[idx - 1];
        if (byIdx) return { task: byIdx };
        return { response: reply(M('noNumber', { n: idx, total: ordered.length }), { kind: 'error' }) };
      }
      // "pending ad", "पेंडिंग एड", "completed meeting": a status word plus a name
      var pool = store.all();
      var qm = t.match(STATUS_PREFIX);
      if (qm) {
        var onlyDone = !!qm[2];
        pool = pool.filter(function (x) { return !!x.completed === onlyDone; });
        t = qm[3];
      }
      var matches = matcher.findBest(t, pool);
      if (intent === 'complete' && matches.some(function (m) { return !m.completed; })) matches = matches.filter(function (m) { return !m.completed; });
      if (intent === 'uncomplete' && matches.some(function (m) { return m.completed; })) matches = matches.filter(function (m) { return m.completed; });
      if (!matches.length) {
        state.pending = { type: 'offerList' };              // "Want me to read your list?" -> yes
        return { response: reply(M('notFound', { t: t }), { kind: 'error' }) };
      }
      if (matches.length === 1) return { task: matches[0] };
      return { response: askWhich(intent, payload, matches, t) };
    }

    function askWhich(intent, payload, candidates, label) {
      state.pending = { type: 'disambiguate', intent: intent, payload: payload, candidateIds: candidates.map(function (c) { return c.id; }) };
      state.lastShownIds = state.pending.candidateIds.slice();
      var sameTitles = candidates.every(function (c) { return matcher.normTitle(c.title) === matcher.normTitle(candidates[0].title); });
      var list = candidates.map(function (c, i) { return (i + 1) + ', ' + describe(c, sameTitles); }).join('; ');
      return reply(M('askWhich', { n: candidates.length, label: label, list: list }),
        { kind: 'clarify', highlightIds: candidates.map(function (c) { return c.id; }) });
    }

    function dispatch(intent, task, payload) {
      if (intent === 'delete') return askDelete(task);
      if (intent === 'complete') return doComplete(task, true);
      if (intent === 'miss') return doMiss(task);
      if (intent === 'status') return doStatus(task);
      if (intent === 'extend') return doExtend(task, payload && payload.days);
      if (intent === 'uncomplete') return doComplete(task, false);
      if (intent === 'update') return payload && payload.change ? doUpdate(task, payload.change) : askUpdateValue(task);
      if (intent === 'holiday') return holidays([task], payload);
      if (intent === 'offRule') return finishOffRule([task], payload.rule);
      return reply('Okay.');
    }

    function runOnTarget(intent, target, payload) {
      var r = resolve(intent, target, payload);
      if (r.response) return r.response;
      return r.tasks ? dispatchMany(intent, r.tasks, payload) : dispatch(intent, r.task, payload);
    }

    function execUpdate(cmd) {
      var best = null;
      cmd.splits.forEach(function (s) {
        var target = s.target, field = s.field || null;
        var fm = target.match(/^(.*?)(?:'s)?\s+(due date|due time|deadline|date|time|title|name|description|details|notes?)$/i);
        if (fm && !field) { target = fm[1]; field = nlu.fieldOf(fm[2]); }
        var ct = nlu.isPronoun(target) ? 'it' : nlu.cleanTarget(target);
        if (!ct) return;
        var score = nlu.isPronoun(ct) || nlu.parseIndex(ct) ? 2 : 0;
        if (!score) { var r = matcher.rank(ct, store.all()); score = r.length ? r[0].score : 0; }
        if (!best || score > best.score) best = { target: ct, change: { field: field, value: s.value, parsed: s.parsed }, score: score };
      });
      if (!best) {
        state.pending = { type: 'askTarget', intent: 'update', payload: null };
        return reply(M('whichTask', { intent: 'update' }), { kind: 'clarify' });
      }
      var ch = best.change;
      var hasValue = !!(ch.value || ch.parsed || /^clear/.test(ch.field || ''));
      var payload = hasValue || ch.field ? { change: ch } : null;
      return runOnTarget('update', best.target, payload);
    }

    function execute(cmd) {
      switch (cmd.intent) {
        case 'empty': return reply(M('emptyHeard'), { kind: 'error' });
        case 'help': return reply(M('help'));
        case 'stop': return reply(M('stop'), { stopListening: true });
        case 'cancel': return reply(M('nothingToCancel'));
        case 'thanks': return reply(M('thanks'));
        case 'greet': return reply(M('greet', { tod: cmd.tod, how: cmd.how }));
        case 'language':
          state.lang = cmd.lang;
          state.replyLang = cmd.lang === 'mix' ? state.replyLang : cmd.lang;
          return reply(M(cmd.lang === 'mix' ? 'langSwitchedMix' : 'langSwitched'), { kind: 'success', switchLang: cmd.lang });
        case 'clearSearch': resetView(); return reply(M('clearSearch'));
        case 'list': return doList(cmd.filter);
        case 'search': return cmd.filters ? doFind(cmd.filters) : doSearch(cmd.query);
        case 'nextTask': return doNextTask();
        case 'planDay': return doPlanDay(cmd.day);
        case 'suggestTime': return doSuggestTime(cmd);
        case 'freeTime': return doFreeTime(cmd.day);
        case 'fixDay': return doFixDay(cmd.day);
        case 'progress': return doProgress(cmd.day);
        case 'tip': return doTip();
        case 'chat': return doChat(cmd.key);
        case 'reminders': return doReminders(cmd);
        case 'undo': return doUndo();
        case 'doneClaim': return doDoneClaim(cmd);
        case 'create': {
          // "add time 10 to 7" right after "Work": a detail for Work, not a new task called "Time"
          var lt = state.lastTaskId && store.get(state.lastTaskId);
          if (lt && !lt.completed && aboutThisTask(lt, cmd)) {
            var fx = detailsFor(lt, cmd.said || '', true);
            if (fx && fx.response) return fx.response;
            if (fx) return reply(M('correctedTask', { title: fx.task.title, parts: fx.parts.join(', ') }), { kind: 'success', changedId: fx.task.id });
          }
          return doCreate(cmd.draft);
        }
        case 'delete': {
          var sure = clearDeleteTarget(cmd.target);
          if (sure) return deleteNow(sure);                                   // "delete gym": no yes/no
          if (/^(?:the\s+)?(?:last|latest|newest)(?:\s+(?:one|task|item))?$/i.test(nlu.tidy(cmd.target || ''))) {
            var lastT = store.ordered(now()).filter(function (t) { return !t.completed; }).slice(-1)[0];
            if (lastT) return askDelete(lastT, 'last');
          }
          return runOnTarget('delete', cmd.target, null);
        }
        case 'complete': case 'uncomplete': case 'miss': case 'status': return runOnTarget(cmd.intent, cmd.target, null);
        case 'extend': return runOnTarget('extend', cmd.target, { days: cmd.days });
        case 'update': return execUpdate(cmd);
        case 'holiday': return doHoliday(cmd);
        case 'agenda': return doAgenda(cmd);
        case 'nextHoliday': return doNextHoliday();
        case 'offRule': return doOffRule(cmd);
        default: return fallback(cmd.text || '');
      }
    }

    function fallback(text) {
      var t = nlu.tidy(text);
      if (t.replace(/[^\p{L}\p{N}]/gu, '').length < 2) return reply(M('didntCatch'), { kind: 'error' });
      state.lastUnknown = null;
      // "no", "bas", "that's it" with nothing to answer: just acknowledge
      if (DONE_MORE.test(t) || nlu.isNo(t)) return reply(M('neverMind'));
      // talk to someone ("are you coming to dinner"), to the assistant ("you didn't…") or about yourself ("I don't…") is not a task
      if (/(?:^|\s)(?:you|your|yourself|u)(?=\s|$)/i.test(t) || /^(?:i|we)\s+(?:don'?t|do not|didn'?t|did not|can'?t|cannot|am not|'?m not|wasn'?t|was not|think|guess|feel|mean|said|say|wonder)\b/i.test(t) ||
          /^(?:it|that|this|there|he|she|they)\s+(?:is|was|isn'?t|wasn'?t|'s|are|were)\b/i.test(t)) {
        noteUnknown(t);
        return reply(M('notATask'), { kind: 'error' });
      }
      // "actually 8 am", "10 am to 7 pm", "every weekday" right after a task: change the task we were talking about
      var lastTask = state.lastTaskId && store.get(state.lastTaskId);
      if (lastTask && !lastTask.completed) {
        var fixed = tryCorrection(lastTask, t) || detailsFor(lastTask, t, true);
        if (fixed && fixed.response) return fixed.response;
        if (fixed) return reply(M('correctedTask', { title: fixed.task.title, parts: fixed.parts.join(', ') }), { kind: 'success', changedId: fixed.task.id });
      }
      var named = mentionedTasks(t);
      if (named.length) {
        var ids = named.map(function (x) { return x.id; });
        state.pending = { type: 'actOn', ids: ids };
        state.lastShownIds = ids.slice();
        if (named.length === 1) state.lastTaskId = named[0].id;
        return reply(named.length === 1 ? M('whatToDo', { title: named[0].title }) : M('whatToDoMany', { list: titlesOf(named) }),
          { kind: 'clarify', highlightIds: ids });
      }
      // Said like a person would: "gym at 7 am", "7 pm meeting", "kal 7 baje gym" -> a new task, no "add" needed.
      // (It is only a draft until the user is done, and "cancel" drops it.)
      var draft = nlu.draftFromPhrase(t, now());
      var words = t.split(/\s+/).length;
      // a question, or something about the past ("I added milk", "we talked") is not a new task
      // talk to the assistant ("you didn't…") or about yourself ("I don't…", "it is…") is not a task
      if (/(?:^|\s)(?:you|your|yourself|u)(?=\s|$)/i.test(t) || /^(?:i|we)\s+(?:don'?t|do not|didn'?t|did not|can'?t|cannot|am not|'?m not|wasn'?t|was not|think|guess|feel|mean|said|say|wonder)\b/i.test(t) ||
          /^(?:it|that|this|there|he|she|they)\s+(?:is|was|isn'?t|wasn'?t|'s|are|were)\b/i.test(t) || /\?$/.test(text)) {
        noteUnknown(t);
        return reply(M('notATask'), { kind: 'error' });
      }
      var question = /^(?:what|whats|what's|why|how|hows|when|where|wheres|who|which|is|are|can|could|do|does|did|will|would|should|kya|kyu|kaise|kab|kahan|कब|क्या|क्यों|कैसे|શું|કેમ|ક્યારે)\b/i.test(t) ||
        /^(?:i|i'?ve|we|we'?ve)\s+(?:have\s+|already\s+|just\s+)?[a-z]+ed\b/i.test(t);
      var sure = draft.parsed && draft.parsed.found || draft.goal || draft.deadline;   // "gym at 7 am", "pay bill before monday"
      if (draft.title && !question && !sure && words <= 8) {
        // asked before? use the answer given then
        var knownAs = learned.known[phraseKey(t)];
        if (knownAs === 'task') {
          state.fromMemory = phraseKey(t);
          var again = doCreate(draft);
          again.say = M('likeLastTime', { title: draft.title }) + ' ' + again.say.replace(/^Okay, "[^"]*"\.\s*/, '');
          return again;
        }
        if (knownAs === 'notTask') { state.fromMemory = phraseKey(t); return reply(M('notATaskKnown'), { kind: 'error' }); }
        noteUnknown(t);
        state.pending = { type: 'confirmCreateGuess', draft: draft, phrase: t };
        return reply(M('maybeTask', { t: draft.title }), { kind: 'clarify' });
      }
      if (draft.title && !question && (words <= 8 || draft.goal)) {
        // a guess: remember it, so "that means …" can take it back and learn the phrase instead
        var made = doCreate(draft);
        state.lastUnknown = t;
        state.guessedTaskId = state.lastTaskId;
        if (!draft.parsed || !draft.parsed.found) {          // no date or time: maybe not a task at all; keep it for "what didn't you understand?"
          var k0 = phraseKey(t);
          learned.unknown = learned.unknown.filter(function (u) { return u !== k0; }).concat([k0]).slice(-30);
          saveLearned();
        }
        return made;
      }
      noteUnknown(t);                                   // not understood: remember it, so it can be taught ("that means …")
      if (question) return reply(M('notATask'), { kind: 'error' });   // a question is never a task
      if (!draft.title) draft.title = nlu.capitalize(t);
      if (learned.known[phraseKey(t)] === 'task') { state.fromMemory = phraseKey(t); return doCreate(draft); }
      if (learned.known[phraseKey(t)] === 'notTask') { state.fromMemory = phraseKey(t); return reply(M('notATaskKnown'), { kind: 'error' }); }
      state.pending = { type: 'confirmCreateGuess', draft: draft, phrase: t };
      return reply(M('guessCreate', { t: t }), { kind: 'clarify' });
    }

    /** "Yes time and work", "work", "milk and gym": every part is the name of a task we already have. */
    function mentionedTasks(t) {
      var body = nlu.tidy(t.replace(/^(?:yes|yeah|no|ok|okay|haan|ha|na|and|aur|ane)\s+/i, ''));
      if (!body) return [];
      var found = [];
      var parts = body.split(/\s*(?:,|&|\band\b|\baur\b|और|અને|\bane\b)\s*/i).filter(Boolean);
      for (var i = 0; i < parts.length; i++) {
        var ct = nlu.cleanTarget(parts[i]);
        if (!ct) continue;
        var strong = matcher.rank(ct, store.all()).filter(function (r) { return r.score >= 1.25; });
        if (!strong.length) return [];            // something that isn't a task name
        strong.forEach(function (r) { if (found.indexOf(r.task) < 0) found.push(r.task); });
      }
      return found;
    }

    /* ---------------- follow-up answers ---------------- */

    /* ---------------- answering something else first, then coming back to the question ---------------- */

    /** Puts a question aside while another command runs. Each question comes back once at most. Returns true if kept. */
    function suspend(p) {
      if (!p || (p.resumed || 0) >= 1 || !p.ask) return false;
      state.suspended = (state.suspended || []).filter(function (x) { return x !== p; });
      state.suspended.push(p);
      return true;
    }
    function stillValid(p) {
      if (p.taskId && !store.get(p.taskId)) return false;
      if (p.itemId && !store.get(p.itemId)) return false;
      if (p.ids && !p.ids.map(store.get).filter(Boolean).length) return false;
      if (p.candidateIds && !p.candidateIds.map(store.get).filter(Boolean).length) return false;
      if (p.type === 'more' || p.type === 'setup') { var tk = store.get(p.taskId); if (!tk || tk.completed) return false; }
      return true;
    }
    /** The question part of a reply: from its last "…?" sentence to the end ("Should I delete "Milk"?"). */
    function questionOf(say) {
      var parts = String(say || '').split(/(?<=[.?!])\s+/);
      for (var i = parts.length - 1; i >= 0; i--) if (/\?$/.test(parts[i])) return parts.slice(i).join(' ');
      return '';
    }
    function resumeQuestion(res) {
      if (state.pending || !state.suspended || !state.suspended.length || res.stopListening) return;
      var old = null;
      while (state.suspended.length && !old) { var c = state.suspended.pop(); if (stillValid(c)) old = c; }
      if (!old) return;
      old.resumed = (old.resumed || 0) + 1;
      state.pending = old;
      var t = old.taskId && store.get(old.taskId);
      res.say += ' ' + M('backTo', { title: t ? t.title : '', q: old.ask });
      res.kind = old.type.indexOf('confirm') === 0 || old.type === 'checkIn' ? 'confirm' : 'clarify';
    }

    function interrupt(text, reprompt, note) {
      var cmd = parse(text);
      if (cmd.intent !== 'unknown' && cmd.intent !== 'empty') {
        var old = state.pending;
        state.pending = null;
        // something else first ("show my tasks" while asked "Should I delete milk?"); the question comes back after
        var willResume = suspend(old);
        var r = execute(cmd);
        if (note && !willResume) r.say = note + ' ' + r.say;
        return r;
      }
      return reply(reprompt, { kind: 'clarify' });
    }

    function pickCandidate(text, candidates) {
      var t = nlu.cleanTarget(text);
      var idx = nlu.parseIndex(t) || nlu.parseIndex(text);
      if (!idx) {
        var m = t.toLowerCase().match(/\b(first|second|third|fourth|fifth|last|one|two|three|four|five|\d+)\b/);
        if (m && nlu.tidy(t).split(' ').length <= 4) idx = nlu.parseIndex(m[1]) || nlu.parseIndex('number ' + m[1]);
      }
      if (idx) return idx === -1 ? candidates[candidates.length - 1] : candidates[idx - 1] || null;
      var sm = t.match(STATUS_REF);
      if (sm) {
        var byStatus = candidates.filter(function (x) { return !!x.completed === !!sm[2]; });
        if (byStatus.length === 1) return byStatus[0];
      }
      var best = matcher.findBest(t, candidates);
      return best.length === 1 ? best[0] : null;
    }

    function handlePending(text) {
      var p = state.pending, yes = nlu.isYes(text), no = nlu.isNo(text), task, cmd;
      switch (p.type) {
        case 'confirmDelete':
          task = store.get(p.taskId);
          if (!task) { state.pending = null; return reply(M('gone')); }
          if (yes) {
            state.pending = null;
            store.remove(task.id);
            if (state.lastTaskId === task.id) state.lastTaskId = null;
            resetView();
            return reply(M('deleted', { title: task.title }), { kind: 'success', deletedId: task.id });
          }
          if (no) { state.pending = null; return reply(M('kept', { title: task.title })); }
          return interrupt(text, M('repromptDelete', { title: task.title }), M('notDeleted'));

        case 'confirmDuplicate':
        case 'confirmCreateGuess':
          if (p.type === 'confirmCreateGuess' && p.phrase && (yes || no)) { learned.known[phraseKey(p.phrase)] = yes ? 'task' : 'notTask'; saveLearned(); }
          if (yes) { state.pending = null; return doCreate(p.draft, p.type === 'confirmDuplicate'); }
          if (no) { state.pending = null; return reply(M('notAdded') + (p.type === 'confirmCreateGuess' ? ' ' + M('teachHint') : '')); }
          // not a yes / no: something new ("dentist on Dec 12 at 4 pm", "learn guitar"). Handle that; this question comes back after.
          if (p.type === 'confirmCreateGuess' && nlu.tidy(text).split(' ').length >= 2) {
            state.pending = null; suspend(p);
            return handleInner(text);
          }
          return interrupt(text, M('repromptAdd', { title: p.draft.title || '' }));

        case 'askTitle':
          if (no) { state.pending = null; return reply(M('wontAdd')); }
          cmd = parse(text);
          if (STRONG_INTENTS[cmd.intent] && !(cmd.intent === 'create' && !cmd.draft.title)) { state.pending = null; suspend(p); return execute(cmd); }
          state.pending = null;
          var draft = nlu.buildDraft(nlu.stripPolite(nlu.clean(text)), now());
          if (!draft.parsed.found && p.draft.parsed && p.draft.parsed.found) draft.parsed = p.draft.parsed;
          if (!draft.description && p.draft.description) draft.description = p.draft.description;
          return doCreate(draft);

        case 'askTarget':
          if (no) { state.pending = null; return reply(M('neverMind')); }
          var ct = nlu.cleanTarget(nlu.stripPolite(nlu.clean(text)));
          var strong = matcher.rank(ct, store.all()).filter(function (r) { return r.score >= 1.25; });
          cmd = parse(text);
          if (!strong.length && !nlu.isPronoun(ct) && !nlu.parseIndex(ct) && cmd.intent !== 'unknown' && cmd.intent !== 'empty') {
            state.pending = null; suspend(p); return execute(cmd);
          }
          state.pending = null;
          if (p.intent === 'delete') { var named = clearDeleteTarget(ct || text); if (named) return deleteNow(named); }
          return runOnTarget(p.intent, ct || text, p.payload);

        case 'confirmDeleteMany':
          var doomed = p.ids.map(store.get).filter(Boolean);
          if (!doomed.length) { state.pending = null; return reply(M('gone')); }
          if (yes) {
            state.pending = null;
            doomed.forEach(function (t) { store.remove(t.id); });
            resetView();
            return reply(M('deletedMany', { n: doomed.length, list: titlesOf(doomed) }), { kind: 'success' });
          }
          if (no) { state.pending = null; return reply(M('keptMany', { n: doomed.length })); }
          return interrupt(text, M('repromptDeleteMany', { n: doomed.length }), M('notDeleted'));

        case 'disambiguate':
          var candidates = p.candidateIds.map(store.get).filter(Boolean);
          if (no) { state.pending = null; return reply(M('neverMind')); }
          // "first and second", "both", "all of them"
          var many = manyRefs(text);
          if (many) {
            var chosen = pickMany(many, candidates);
            if (chosen.length) { state.pending = null; return dispatchMany(p.intent, chosen, p.payload); }
          }
          var choice = pickCandidate(text, candidates);
          if (choice && p.intent === 'delete') { state.pending = null; return deleteNow(choice); }   // picked it: no second yes/no
          if (choice) { state.pending = null; return dispatch(p.intent, choice, p.payload); }
          return interrupt(text, M('repromptWhich'));

        case 'askUpdateValue':
          task = store.get(p.taskId);
          state.pending = null;
          if (!task) return reply(M('gone'));
          if (no) return reply(M('unchanged', { title: task.title }));
          cmd = parse(text);
          if (STRONG_INTENTS[cmd.intent]) { suspend(p); return execute(cmd); }
          return doUpdate(task, { field: p.field, value: nlu.stripPolite(nlu.clean(text)) });

        case 'actOn': {
          // "What would you like to do with "Time" and "Work"?" -> "delete", "delete both", "mark it done", "change it"
          var acts = p.ids.map(store.get).filter(Boolean);
          state.pending = null;
          if (!acts.length) return null;
          if (no) return reply(M('neverMind'));
          cmd = parse(text);
          if (cmd.intent === 'delete' || cmd.intent === 'complete' || cmd.intent === 'uncomplete') {
            var tg = nlu.tidy(cmd.target || '');
            if (!nlu.cleanTarget(tg) || nlu.isPronoun(tg) || /^(?:them|both|all|all of them|both of them|these|those|dono|banne|sab)$/i.test(tg)) {
              return dispatchMany(cmd.intent, acts, null);
            }
            return execute(cmd);
          }
          if (cmd.intent === 'update' && acts.length === 1) { state.lastTaskId = acts[0].id; return execute(cmd); }
          if (acts.length === 1 && /^(?:change|edit|update|change it|edit it|badlo|badal do|બદલો)$/i.test(nlu.tidy(text))) return askUpdateValue(acts[0]);
          if (cmd.intent !== 'unknown' && cmd.intent !== 'empty') { suspend(p); return execute(cmd); }
          if (!p.tries) {
            state.pending = { type: 'actOn', ids: p.ids, tries: 1 };
            return reply(acts.length === 1 ? M('whatToDo', { title: acts[0].title }) : M('whatToDoMany', { list: titlesOf(acts) }), { kind: 'clarify', highlightIds: p.ids });
          }
          return reply(M('neverMind'));
        }

        case 'checkIn':
          return checkInAnswer(p, text);

        case 'askAmPm': {
          // "morning" / "evening" / "7 pm"
          state.pending = null;
          var which = ampmAnswer(nlu.clean(text));
          if (!which) {
            cmd = parse(text);
            if (cmd.intent !== 'unknown' && cmd.intent !== 'empty') { suspend(p); return execute(cmd); }
            if (!p.tries) { state.pending = Object.assign({}, p, { tries: 1 }); return reply(M('askAmPmAgain'), { kind: 'clarify' }); }
            which = 'am';
          }
          if (p.draft) { setAmPm(p.draft.parsed, which); return doCreate(p.draft, true); }
          task = store.get(p.taskId);
          if (!task) return reply(M('gone'));
          if (p.mode === 'when') {
            setAmPm(p.pd, which);
            var dW = nlu.resolveDue(p.pd, now(), null);
            if (isPast(dW)) dW = futureVersion(dW);
            task = store.update(task.id, { due: dW.due, dueHasTime: dW.dueHasTime, dueEnd: dW.dueEnd, ampmGuess: false,
              dayGuess: !!(dW.dueHasTime && !p.pd.date && !(p.rep && (p.rep.repeat || p.rep.days))) }, now());
            if (p.rep && (p.rep.repeat || p.rep.days)) { task = applyRepeat(task, p.rep); p.asked.repeat = true; }
            state.lastTaskId = task.id;
            return startSetup(task, M('scheduled', { title: task.title, when: when(task) }), p.asked || {});
          }
          // 'retime': the day changed ("tomorrow"), now the hour is morning or evening
          var dd0 = new Date(task.due), base0 = dd0.getHours() % 12, len0 = task.dueEnd ? new Date(task.dueEnd) - dd0 : 0;
          dd0.setHours(which === 'pm' ? base0 + 12 : base0, dd0.getMinutes(), 0, 0);
          task = store.update(task.id, { due: dd0.toISOString(), dueEnd: len0 ? new Date(dd0.getTime() + len0).toISOString() : null, ampmGuess: false }, now());
          state.lastTaskId = task.id;
          resetView();
          if (task.draft) return startSetup(task, M('moreAdded', { parts: 'set for ' + whenShort(task) }), p.asked || {});
          return reply(M('correctedTask', { title: task.title, parts: 'set for ' + whenShort(task) }), { kind: 'success', changedId: task.id });
        }

        case 'confirmUndo':
          state.pending = null;
          if (yes) return doUndo();
          if (no) return reply(M('noProblemAgain'));
          return null;

        case 'setSuggest': {
          // "Should I set it for 5 PM?" -> yes / another time / no
          state.pending = null;
          if (yes) return applySuggestion(p, p.slot);
          if (no) return reply(M('neverMind'));
          var alt = nlu.extractAnyDate(nlu.stripPolite(nlu.clean(text)), now());
          if (justTime(alt) && alt.time) {
            var base = new Date(p.slot.start); var at = alt.date ? new Date(alt.date.y, alt.date.m, alt.date.d) : nlu.startOfDay(base);
            at.setHours(alt.time.h, alt.time.min || 0, 0, 0);
            if (alt.time.amb && at.getHours() < 7) at.setHours(at.getHours() + 12);
            return applySuggestion(p, { start: at.getTime(), end: at.getTime() + (p.slot.end - p.slot.start) });
          }
          return null;
        }

        case 'offerList':
          state.pending = null;
          if (yes) return doList('all');
          if (no) return reply(M('neverMind'));
          return null;

        case 'extend':
          return extendAnswer(p, text);

        case 'clash':
          return clashAnswer(p, text);

        case 'pastFix':
          return pastFixAnswer(p, text);

        case 'more':
          return moreAnswer(p, text);

        case 'holidayDay': {
          // "Which day is the holiday?" -> "25 December", "kal", "Friday"
          state.pending = null;
          if (no) return reply(M('neverMind'));
          var hd = nlu.extractAnyDate(nlu.stripPolite(nlu.clean(text)), now());
          if (hd.found && hd.date) { p.cmd.parsed = hd; return doHoliday(p.cmd); }
          cmd = parse(text);
          if (cmd.intent !== 'unknown' && cmd.intent !== 'empty') { suspend(p); return execute(cmd); }
          if (!p.tries) { state.pending = { type: 'holidayDay', cmd: p.cmd, tries: 1, ask: p.ask }; return reply(M('askHolidayDay'), { kind: 'clarify' }); }
          return reply(M('neverMind'));
        }

        case 'setup':
          return setupAnswer(p, text);

        case 'askSearch':
          state.pending = null;
          if (no) return reply(M('neverMind'));
          cmd = parse(text);
          if (STRONG_INTENTS[cmd.intent] && cmd.intent !== 'search') { suspend(p); return execute(cmd); }
          return doSearch(cmd.intent === 'search' && cmd.query ? cmd.query : nlu.stripPolite(nlu.clean(text)));
      }
      state.pending = null;
      return null;
    }

    /**
     * Changes made by hand on the dashboard (click the circle, Edit, Delete). They work like the voice commands,
     * so "undo" takes them back too. a = { type: 'toggle' | 'delete' | 'edit', id, patch }
     */
    function manual(a) {
      state.turn = (state.turn || 0) + 1;
      var before = store.snapshot();
      var task = a && store.get(a.id), res;
      if (a && a.type === 'add') {
        // the "+ Add task" form
        var t0 = nlu.tidy((a.patch && a.patch.title) || '');
        if (!t0) res = reply(M('needName'), { kind: 'error' });
        else {
          var made = store.add({ title: nlu.capitalize(t0) }, now());
          res = editTask(made, Object.assign({}, a.patch, { title: nlu.capitalize(t0) }));
          res.say = M('addedByHand', { title: made.title, when: when(store.get(made.id)) });
        }
      } else if (!task) res = reply(M('gone'));
      else if (a.type === 'toggle') res = doComplete(task, !task.completed);
      else if (a.type === 'done') {
        res = doComplete(task, true);
        if ((a.onTime || a.late) && store.get(task.id)) {
          store.update(task.id, task.repeat ? { lastDoneLate: !!a.late, lastDoneWhy: a.late ? 'late' : '' }
            : { onTime: !!a.onTime, lateDone: !!a.late, lateWhy: a.late ? 'late' : '' }, now());
        }
      }
      else if (a.type === 'undoToday') res = undoToday(task);
      else if (a.type === 'login') res = doLogin(task);
      else if (a.type === 'makeUp') res = doMakeUp(task);
      else if (a.type === 'logout') res = doLogout(task);
      else if (a.type === 'miss') { res = doMiss(task); if (state.pending && state.pending.type === 'extend') state.pending = null; res.kind = 'success'; res.say = res.say.replace(/\s*(?:Want|Do you want|Should I give)[^?]*\?\s*$/, ''); }
      else if (a.type === 'delete') { res = deleteNow(task); res.undoable = true; }
      else if (a.type === 'edit') res = editTask(task, a.patch || {});
      else if (a.type === 'extend') res = doExtend(task, a.days || 2);
      else if (a.type === 'addBreak') res = addBreakByHand(task, a);
      else if (a.type === 'removeBreak') { store.remove(task.id); res = reply(M('breakRemoved', { title: task.title }), { kind: 'success' }); }
      else if (a.type === 'offRule') {
        // "Regular days off" in the form: exactly these days (replaces the old ones), for the task and its breaks
        var rule = { days: (a.days || []).map(Number), nth: (a.nth || []).map(function (r) { return { n: r.n.map(Number), wd: Number(r.wd) }; }) };
        [task].concat(store.childrenOf(task.id)).forEach(function (x) {
          var y = store.update(x.id, { offDays: rule.days.slice().sort(), offNth: rule.nth }, now());
          if (y.repeat && y.due && isSkipped(y, y.due)) {
            var nd = nextDate(y, y.due, new Date(y.due));
            if (nd) store.update(y.id, { due: nd.toISOString(), dueEnd: y.dueEnd ? shiftEnd(y, nd.toISOString()) : null }, now());
          }
        });
        res = reply(rule.days.length || rule.nth.length ? M('offRuleSet', { list: '"' + task.title + '"', when: offText(rule) }) : M('noDaysOff', { title: task.title }), { kind: 'success', changedId: task.id });
      }
      else if (a.type === 'offDays') {
        // "Days off" ticks for a routine (and its breaks)
        var days = (a.days || []).map(Number).filter(function (d) { return d >= 0 && d <= 6; });
        [task].concat(store.childrenOf(task.id)).forEach(function (x) { store.update(x.id, { offDays: days }, now()); });
        res = reply(days.length ? M('offRuleNoted', { when: joinAnd(days.map(function (d) { return 'every ' + OFF_DAY_NAMES[d]; })) }) : M('noDaysOff', { title: task.title }), { kind: 'success', changedId: task.id });
      }
      else if (a.type === 'addHoliday' || a.type === 'removeHoliday') {
        var dp = String(a.date || '').split('-').map(Number), key = dp.length === 3 ? dp[0] + '-' + dp[1] + '-' + dp[2] : String(a.date);
        [task].concat(store.childrenOf(task.id)).forEach(function (x) {
          var skips = (x.skipDates || []).filter(function (k) { return k !== key; });
          if (a.type === 'addHoliday') skips.push(key);
          store.update(x.id, { skipDates: skips }, now());
        });
        if (a.type === 'addHoliday') {
          task = store.get(task.id);
          if (task.repeat && isSkipped(task, new Date(task.due))) {   // the next one was that day: move on
            var nx = nextDate(task, task.due, new Date(task.due));
            if (nx) store.update(task.id, { due: nx.toISOString(), dueEnd: task.dueEnd ? shiftEnd(task, nx.toISOString()) : null }, now());
          }
        }
        var dayTxt = dp.length === 3 ? new Date(dp[0], dp[1] - 1, dp[2]).toLocaleDateString('en-US', { month: 'long', day: 'numeric' }) : a.date;
        res = reply(M(a.type === 'addHoliday' ? 'holidayAddedByHand' : 'holidayRemovedByHand', { title: task.title, day: dayTxt }), { kind: 'success', changedId: task.id });
      }
      else if (a.type === 'rename') {
        var nt = nlu.tidy(a.title || '');
        if (!nt) res = reply(M('needName'), { kind: 'error' });
        else { task = store.update(task.id, { title: nlu.capitalize(nt) }, now()); state.lastTaskId = task.id; res = reply(M('renamedTask', { title: task.title }), { kind: 'success', changedId: task.id }); }
      }
      else res = reply(M('gone'));
      var after = store.snapshot();
      if (after !== before) state.history = (state.history || []).concat([{ before: before, said: describeChange(before, after), turn: state.turn }]).slice(-10);
      res.manual = true;
      res.view = getView(); res.lang = state.lang; res.replyLang = rl(); res.awaiting = state.pending ? state.pending.type : null;
      if (!res.repeated) state.lastSay = res.say;
      remember();
      return res;
    }

    /** "Add break" in the Edit form: a name, a start and an end (or the usual length for lunch / tea). */
    function addBreakByHand(task, a) {
      if (!task.due) return reply(M('breakNeedsTime', { title: task.title }), { kind: 'error' });
      var title = nlu.capitalize(nlu.tidy(a.title || 'Break'));
      var kind = BREAK_KINDS.filter(function (k) { return k.re.test(title); })[0];
      var s = String(a.start || '').split(':').map(Number);
      if (s.length < 2 || isNaN(s[0])) return reply(M('breakNeedsTime', { title: task.title }), { kind: 'error' });
      var at = nlu.startOfDay(new Date(task.due)); at.setHours(s[0], s[1] || 0, 0, 0);
      var end = null;
      if (a.end) { var e = String(a.end).split(':').map(Number); end = new Date(at); end.setHours(e[0], e[1] || 0, 0, 0); if (end <= at) end = null; }
      if (!end) end = new Date(at.getTime() + (kind ? kind.len : 15) * 60000);
      var made = addBreaks(task, [{ title: title, due: at.toISOString(), dueEnd: end.toISOString() }])[0];
      state.lastTaskId = task.id;
      return reply(M('breakAddedByHand', { title: made.title, parent: task.title, from: nlu.formatTime(at), to: nlu.formatTime(end) }), { kind: 'success', changedId: task.id });
    }

    /** The Edit form: name, date, start time, end time, note. */
    function editTask(task, p) {
      var title = nlu.tidy(p.title || '');
      if (!title) return reply(M('needName'), { kind: 'error' });
      var patch = { title: title, description: nlu.tidy(p.description || '') };
      var date = p.date ? p.date.split('-').map(Number) : null, time = p.time ? p.time.split(':').map(Number) : null;
      if (date || time) {
        var d = date ? new Date(date[0], date[1] - 1, date[2]) : nlu.startOfDay(now());
        if (time) d.setHours(time[0], time[1] || 0, 0, 0);
        patch.due = d.toISOString();
        patch.dueHasTime = !!time;
        patch.dueEnd = null;
        if (time && p.end) {
          var e = p.end.split(':').map(Number), end = new Date(d); end.setHours(e[0], e[1] || 0, 0, 0);
          if (end <= d) end.setDate(end.getDate() + 1);
          patch.dueEnd = end.toISOString();
        }
      } else { patch.due = null; patch.dueHasTime = false; patch.dueEnd = null; }
      if (patch.due !== task.due) { patch.missed = false; patch.checkedDue = null; patch.ampmGuess = false; patch.dayGuess = false; patch.deadline = task.deadline && patch.due ? task.deadline : null; }
      // reminder: minutes before (0 = at the time), 'off' = none, 'default' = the general setting; alarm sound on / off
      if (p.remind !== undefined) {
        patch.noRemind = p.remind === 'off';
        patch.remindBefore = /^\d+$/.test(String(p.remind)) ? Number(p.remind) : null;
      }
      if (p.alarm !== undefined) patch.alarm = !!p.alarm;
      task = store.update(task.id, patch, now());
      // repeat: none / every day / weekdays / every week (that weekday) / every month (that date)
      if (p.repeat !== undefined) {
        if (p.repeat === 'none' || !p.repeat) {
          if (task.repeat) task = store.update(task.id, { repeat: null, repeatDays: null, repeatNth: null, monthDay: null, repeatUntil: null }, now());
        } else if (task.due) {
          var dueD = new Date(task.due), kind = p.repeat, until = null;
          // "This week" / "This month": every day from the task's date to Sunday / the month's last day
          if (kind === 'thisweek' || kind === 'thismonth') {
            var s0 = nlu.startOfDay(dueD);
            until = kind === 'thisweek' ? new Date(s0.getFullYear(), s0.getMonth(), s0.getDate() + (7 - s0.getDay()) % 7) : new Date(s0.getFullYear(), s0.getMonth() + 1, 0);
            kind = 'daily';
          }
          task = store.update(task.id, { repeatDays: null, repeatNth: null, monthDay: null, repeatUntil: until ? dayIso(until) : null }, now());
          if (kind === 'range' && p.until) {
            // "1st to 10th": every day from the date to the last day
            task = store.update(task.id, { repeatUntil: p.until > isoKey(dueD) ? dayIso(new Date(p.until.split('-')[0], p.until.split('-')[1] - 1, p.until.split('-')[2])) : null }, now());
            task = applyRepeat(task, { repeat: 'daily' });
          } else if (kind === 'dates' && p.dates && p.dates.length > 1) {
            // only on the chosen dates
            var list = p.dates.slice().sort();
            var last = list[list.length - 1].split('-');
            task = store.update(task.id, { repeat: 'dates', repeatDays: list, repeatUntil: dayIso(new Date(+last[0], +last[1] - 1, +last[2])) }, now());
          } else if (kind === 'monthdays' && p.monthDays && p.monthDays.length) {
            task = setMonthDays(task, p.monthDays);
          } else if (kind === 'days' && p.days && p.days.length) {
            // chosen weekdays (Mon, Wed, Fri…); one day is simply "every Monday"
            var wds = p.days.map(Number).filter(function (d, i, a) { return d >= 0 && d <= 6 && a.indexOf(d) === i; }).sort();
            task = wds.length === 1 ? applyRepeat(task, { repeat: 'weekly', weekday: wds[0] }) : applyRepeat(task, { repeat: 'days', weekdays: wds });
          } else task = applyRepeat(task, { repeat: kind, weekday: kind === 'weekly' ? dueD.getDay() : null, monthDay: kind === 'monthly' ? dueD.getDate() : null });
          // Until (end of this week / month / a day) for every day, working days, chosen weekdays
          if (/^(?:daily|weekdays|days|monthdays)$/.test(p.repeat) && p.until !== undefined) {
            var up = p.until ? p.until.split('-') : null;
            task = store.update(task.id, { repeatUntil: up ? dayIso(new Date(+up[0], +up[1] - 1, +up[2])) : null }, now());
          }
        }
      }
      state.lastTaskId = task.id;
      resetView();
      return reply(M('savedTask', { title: task.title, when: when(task) }), { kind: 'success', changedId: task.id });
    }

    function handle(text) {
      state.turn = (state.turn || 0) + 1;
      var before = store.snapshot ? store.snapshot() : null;
      var lastBefore = state.lastTaskId, snapBefore = store.get(state.lastTaskId || '') ? JSON.stringify(store.get(state.lastTaskId)) : '';
      var res0 = handleInner(text);
      // which turn last added or changed a task ("holiday on 25 Dec" right after means that task)
      if (state.lastTaskId && (state.lastTaskId !== lastBefore || JSON.stringify(store.get(state.lastTaskId) || '') !== snapBefore)) state.lastTouchTurn = state.turn;
      if (before !== null && res0) {
        var after = store.snapshot();
        if (after !== before && !state.justUndid) {
          state.history = (state.history || []).concat([{ before: before, said: describeChange(before, after) || res0.understood || text, turn: state.turn }]).slice(-10);
        }
      }
      state.justUndid = false;
      return res0;
    }

    /** What a change did, in words: 'adding "Milk"', 'deleting "Gym"', 'marking "Bill" done', 'changing "Work"'. */
    function describeChange(beforeJson, afterJson) {
      try {
        var b = JSON.parse(beforeJson), a = JSON.parse(afterJson), byId = function (list) { var m = {}; list.forEach(function (t) { m[t.id] = t; }); return m; };
        var B = byId(b), A = byId(a), parts = [];
        a.forEach(function (t) { if (!B[t.id] && !t.parentId) parts.push('adding "' + t.title + '"'); });
        b.forEach(function (t) { if (!A[t.id] && !t.parentId) parts.push('deleting "' + t.title + '"'); });
        a.forEach(function (t) {
          var o = B[t.id];
          if (!o || t.parentId) return;
          if (!o.completed && t.completed) parts.push('marking "' + t.title + '" done');
          else if (o.completed && !t.completed) parts.push('reopening "' + t.title + '"');
          else if (o.lastDoneAt !== t.lastDoneAt) parts.push('marking "' + t.title + '" done');
          else if (o.draft && !t.draft) parts.push('adding "' + t.title + '"');
          else if (JSON.stringify(o) !== JSON.stringify(t)) parts.push('changing "' + t.title + '"');
        });
        return parts.length ? parts.slice(0, 2).join(' and ') + (parts.length > 2 ? ' and more' : '') : '';
      } catch (e) { return ''; }
    }

    function handleInner(text) {
      var keep = undoDeleteIfAsked(nlu.clean(text));
      if (keep) return finishReply(keep, text);
      var taught = learning(nlu.clean(text));
      if (taught) return finishReply(taught, text);
      var aside = asides(nlu.clean(text));
      if (aside) return finishReply(aside, text);
      var known = learned.phrases[phraseKey(nlu.clean(text))];
      if (known) text = known;
      var cleaned = nlu.clean(text);
      var res;
      var draftId = state.pending && /^(?:setup|more|pastFix|clash)$/.test(state.pending.type) ? (state.pending.rootId || state.pending.taskId) : null;
      state.replyLang = state.lang === 'mix' ? nlu.spokenLang(cleaned) : state.lang;
      var asking = state.pending;
      if (state.pending && cleaned) res = handlePending(cleaned);
      // the words were another command, not an answer: run it, and ask the question again afterwards
      if (!res && asking && !state.pending && asking.ask && /^(?:setSuggest|offerList|confirmUndo|clash|actOn|extend|checkIn)$/.test(asking.type)) suspend(asking);
      // a plain "yes" / "ok" when nothing was asked
      if (!res && !state.pending && /^(?:yes|yeah|yep|yup|ok|okay|haan|han|ha|ji|haan ji|ha ji|हाँ|हां|જી|હા)$/i.test(nlu.tidy(cleaned))) res = reply(M('yesNothing'));
      if (!res) {
        var cmd = parse(cleaned);
        if (state.lang === 'mix' && cmd.spokenLang) state.replyLang = cmd.spokenLang;
        res = execute(cmd);
      }
      // another command in the middle of setting up a task: the task was added first ("Done! … is on your list.")
      if (state.addedFirst) { res.say = state.addedFirst + ' ' + res.say; state.addedFirst = null; }
      // a question put aside for another command comes back now ("Now, back to "Work": …")
      resumeQuestion(res);
      // remember the question asked, so it can come back after an interruption
      if (state.pending && !state.pending.ask) state.pending.ask = questionOf(res.say);
      if (draftId) {
        var draft = store.get(draftId);
        var stillAsking = state.pending && (state.pending.rootId || state.pending.taskId) === draftId;
        if (draft && draft.draft && !stillAsking) { // safety net: never leave a draft behind
          draft = store.finalize(draftId, now());
          res.say = addedText(draft) + ' ' + res.say;
        }
      }
      return finishReply(res, text, cleaned);
    }
    function finishReply(res, text, cleaned) {
      if (!res.repeated) state.lastSay = res.say;
      if (!res.repeated && !res.memoryQuery) {
        learned.history = learned.history.concat([{ at: now().toISOString(), said: nlu.understoodText(text) || text, reply: res.say }]).slice(-100);
        saveLearned();
      }
      res.heard = cleaned || nlu.clean(text);
      // what we understood, with mishearings fixed ("ad task work" -> "add task work"), to show the user
      res.understood = nlu.understoodText(text);
      res.awaiting = state.pending ? state.pending.type : null;
      res.view = getView();
      res.lang = state.lang;
      res.replyLang = rl();
      remember();
      return res;
    }

    return {
      handle: handle,
      getView: getView,
      getLang: function () { return state.lang; },
      setLang: function (l) { state.lang = l; state.replyLang = null; },
      parse: parse,
      hasPending: function () { return !!state.pending; },
      /** Can the app handle these words itself? (a question is waiting, a known command or phrase) If not, the AI may. */
      understands: function (text) {
        var c = nlu.clean(text || '');
        if (!c || state.pending) return true;
        if (learned.phrases[phraseKey(c)]) return true;
        if (/^(?:that|it|this)\s+means\b|^(?:i meant|what i meant)\b/i.test(c)) return true;
        var cmd = parse(c);
        return cmd.intent !== 'unknown' && cmd.intent !== 'empty';
      },
      /**
       * How well a recogniser guess fits the conversation right now (higher = better).
       * Used to choose among the recogniser's alternative transcripts, which helps
       * most with quiet or unclear speech.
       */
      scoreAlternative: function (text) {
        var t = nlu.clean(text);
        if (!t) return -1;
        if (state.pending) {
          if (nlu.isYes(t) || nlu.isNo(t)) return 3;
          if (state.pending.type === 'disambiguate' && (manyRefs(t) || nlu.parseIndex(nlu.cleanTarget(t)))) return 3;
          if (state.pending.type === 'setup') {
            var rp = nlu.extractRepeat(t, false);
            if (rp.repeat || rp.days || nlu.extractAnyDate(t, now()).found || nlu.isOnce(t) || nlu.isNoEnd(t)) return 3;
          }
        }
        var cmd = parse(t);
        if (cmd.intent === 'unknown' || cmd.intent === 'empty') return 0;
        var target = cmd.target || cmd.query || (cmd.splits && cmd.splits[0] && cmd.splits[0].target);
        if (target && manyRefs(target)) return 2;
        var ranked = target ? matcher.rank(nlu.cleanTarget(target), store.all()) : [];
        // a closer match to an existing task wins (stays below 3, the score of a direct answer)
        return ranked.length ? 1 + Math.min(1.9, ranked[0].score) : 1;
      },
      cancelPending: function () { state.pending = null; },
      /** the remembered conversation (newest last) */
      history: function () { return learned.history.slice(); },
      /** next days off for a routine, for the dashboard: [{ date, reason, label }] */
      upcomingOff: function (task, count) { return upcomingOff(task, count || 1, 31); },
      /** when a task (or a break) happens on a day, holidays skipped; null if not that day */
      occurrenceOn: function (task, day) { return occurrenceOn(task, day); },
      repairRoutines: repairRoutines,
      checkDue: checkDue,
      /** reminder settings, for the header bell */
      prefs: function () { return Object.assign({}, prefs); },
      /** the Reminders menu: setPref('breakReminders', false) etc. Returns the spoken reply. */
      setPref: function (key, value) { return finishReply(setPref(key, value), key); },
      manual: manual
    };
  }

  return { createAssistant: createAssistant };
});
