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
    function remember() {
      if (!memory) return;
      // keep only this week's holiday notices
      var keep = {};
      Object.keys(state.notices || {}).slice(-20).forEach(function (k) { keep[k] = true; });
      try { memory.setItem(MEMORY_KEY, JSON.stringify({ lastTaskId: state.lastTaskId, notices: keep })); } catch (e) { /* ignore */ }
    }

    // Replies are in English by default, whatever language is spoken.
    // With opts.replies === 'spoken' they follow the spoken language instead (en / hi / gu).
    var repliesFollowSpeech = opts.replies === 'spoken';
    // after adding a task without a time, ask when to schedule it (on by default)
    var askForSchedule = opts.askSchedule !== false;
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
      if (task.repeat) return [i18n.repeatText(task, 'en', false), clockText(task), task.repeatUntil ? 'until ' + untilText(task) : ''].filter(Boolean).join(' ');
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
    function whenOf(d) { return i18n.formatDue(d.due, d.dueHasTime, now(), rl()) + endText(d); }
    // date/time only (no repeat details) — for lists and "which one?", to keep replies short
    function whenShort(task) {
      if (!task.due) return '';
      return (task.deadline && !task.repeat ? task.deadline + ' ' : '') + i18n.formatDue(task.due, task.dueHasTime, now(), rl()) + endText(task);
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
      // "every day", "weekdays", "every Monday", "for 30 days", "roz", "દરરોજ" inside the sentence
      var rep = draft.repeat || nlu.extractRepeat(draft.title, true);
      var title = draft.title;
      if (!draft.repeat && (rep.repeat || rep.days)) title = nlu.capitalize(rep.rest) || draft.title;
      var d = nlu.resolveDue(draft.parsed, now(), null);
      // a date or time that has already gone ("yesterday", "today at 9 am" at 10:30)
      var past = d && isPast(d) && !(rep.repeat || rep.days);
      if (past && !askForSchedule) d = futureVersion(d);
      var task = store.add({
        title: title, description: draft.description || (draft.goal && d ? goalNote(draft.goal, d.due) : ''),
        due: d && !past ? d.due : null, dueHasTime: d && !past ? d.dueHasTime : false, dueEnd: d && !past ? d.dueEnd : null,
        deadline: d && !past && draft.deadline ? draft.deadline : null,   // pay bill before Monday
        goal: draft.goal || null,                                         // "learn guitar in 2 months"
        draft: askForSchedule   // not on the list until the user is done adding details
      }, now());
      if (past && askForSchedule) { state.lastTaskId = task.id; return askPastFix(task, d, { when: true }); }
      if (rep.repeat || rep.days) task = applyRepeat(task, rep);
      state.lastTaskId = task.id;
      resetView();
      if (!task.draft) return reply(addedText(task), { kind: 'success', changedId: task.id });
      return startSetup(task, M('drafted', { title: task.title, when: when(task) }));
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
      if (!task.due && !asked.when) return 'when';
      // "every day" / "every Sunday" with no time: ask once what time ("10 AM to 7 PM", or "any time")
      if (task.repeat && !task.dueHasTime && !asked.time) return 'time';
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
      return reply(said + ' ' + question(step, task), { kind: 'clarify', changedId: task.id });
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
          var d = nlu.resolveDue(pd, now(), null);
          if (isPast(d) && !rep.repeat) return askPastFix(task, d, asked);
          task = store.update(task.id, { due: d.due, dueHasTime: d.dueHasTime, dueEnd: d.dueEnd }, now());
        }
        if (rep.repeat || rep.days) { task = applyRepeat(task, rep); asked.repeat = true; }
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
      }
      return false;
    }
    /** Why a day is off: "holiday", "Sunday", "2nd Saturday". */
    function offReason(task, d) {
      if ((task.skipDates || []).indexOf(dayKey(d)) >= 0) return 'holiday';
      if ((task.offDays || []).indexOf(d.getDay()) >= 0) return OFF_DAY_NAMES[d.getDay()];
      var nth = Math.ceil(d.getDate() / 7);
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

    /** Once a day: "No Work today, it's your Sunday off." and, in the evening, "Tomorrow is a holiday from Work." */
    function holidayNotice() {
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

    var DONE_MORE = /^(?:no|nope|nah|nothing|nothing else|that'?s it|that is it|that'?s all|that is all|it'?s done|done|all done|all set|enough|finish|finished|bas|bus|bas itna|itna hi|bas itna hi|ho gaya|bas ho gaya|nahi|nahin|kuch nahi|ok|okay|thanks|thank you|no thanks|na|बस|नहीं|कुछ नहीं|हो गया|ना|ના|નહીં|બસ|કંઈ નહીં|થઈ ગયું)(?:\s+(?:thanks|thank you|bas|ji))?$/i;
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
      var breaks = !note && BREAK_KINDS.some(function (k) { return k.re.test(t); }) && (cmd.intent === 'unknown' || cmd.intent === 'create') ? parseBreaks(t, task) : [];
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
        task = store.update(task.id, patch, now());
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
      return i18n.repeatText(task, 'en', false) + (task.repeatUntil ? ' until ' + untilText(task) : '');
    }

    function askDelete(task) {
      state.lastTaskId = task.id;
      state.pending = { type: 'confirmDelete', taskId: task.id };
      return reply(M('confirmDelete', { title: task.title }), { kind: 'confirm', highlightIds: [task.id] });
    }

    /**
     * Marks a task done. A repeating task moves on to its next date instead
     * (until its last day, when it is completed for good). Returns the next date or null.
     */
    /* ---------------- holidays ---------------- */

    function dayKey(d) { d = new Date(d); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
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
      if (cmd.target) return runOnTarget('holiday', cmd.target, { day: day.toISOString() });
      if (cmd.pronoun) {
        var last = state.lastTaskId && store.get(state.lastTaskId);
        if (last) return applyHoliday([last], day);
      }
      // "tomorrow is a holiday": the repeating work tasks (job, office, class…), else whatever repeats that day
      var repeating = store.all().filter(function (t) { return t.repeat && !t.parentId && !t.completed; });
      var work = repeating.filter(function (t) { return WORK_TASK.test(' ' + t.title + ' '); });
      var thatDay = repeating.filter(function (t) { return t.due && dayKey(t.due) === dayKey(day); });
      var chosen = work.length ? work : thatDay;
      if (!chosen.length) {
        state.pending = { type: 'askTarget', intent: 'holiday', payload: { day: day.toISOString() } };
        return reply(M('holidayWhich'), { kind: 'clarify' });
      }
      return applyHoliday(chosen, day);
    }

    function completeOne(task) {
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
      if (task.dueHasTime) return new Date(task.due);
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
      var hol = holidayNotice();
      if (hol) { hol.view = getView(); hol.lang = state.lang; hol.replyLang = rl(); hol.awaiting = null; return hol; }
      var list = store.ordered(now()).filter(function (t) { return !t.completed && !t.missed && t.due; });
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
        state.pending = { type: 'extend', taskId: task.id };
        return reply(M('statusMissed', { title: task.title, when: whenShort(task) }) + ' ' + M('askExtra'), { kind: 'confirm', highlightIds: [task.id] });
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
      state.pending = { type: 'extend', taskId: task.id };   // "Want a few extra days?"
      return reply(M('missedOnce', { title: task.title }) + ' ' + M('askExtra'), { kind: 'confirm', changedId: task.id });
    }

    function doComplete(task, done) {
      state.lastTaskId = task.id;
      if (!!task.completed === done) return reply(M('already', { title: task.title, done: done }), { highlightIds: [task.id] });
      resetView();
      if (!done) {
        store.update(task.id, { completed: false }, now());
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
      if (intent === 'holiday') return applyHoliday([task], new Date(payload.day));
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
        case 'search': return doSearch(cmd.query);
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
        case 'delete': case 'complete': case 'uncomplete': case 'miss': case 'status': return runOnTarget(cmd.intent, cmd.target, null);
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
      // "no", "bas", "that's it" with nothing to answer: just acknowledge
      if (DONE_MORE.test(t) || nlu.isNo(t)) return reply(M('neverMind'));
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
      var question = /^(?:what|why|how|when|where|who|which|is|are|can|could|do|does|did|will|would|should|kya|kyu|kaise|kab|kahan|कब|क्या|क्यों|कैसे|શું|કેમ|ક્યારે)\b/i.test(t);
      if (draft.title && !question && (words <= 8 || draft.goal)) return doCreate(draft);
      if (!draft.title) draft.title = nlu.capitalize(t);
      state.pending = { type: 'confirmCreateGuess', draft: draft };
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
          if (yes) { state.pending = null; return doCreate(p.draft, p.type === 'confirmDuplicate'); }
          if (no) { state.pending = null; return reply(M('notAdded')); }
          return interrupt(text, M('repromptAdd', { title: p.draft.title || '' }));

        case 'askTitle':
          if (no) { state.pending = null; return reply(M('wontAdd')); }
          cmd = parse(text);
          if (STRONG_INTENTS[cmd.intent] && !(cmd.intent === 'create' && !cmd.draft.title)) { state.pending = null; return execute(cmd); }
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
            state.pending = null; return execute(cmd);
          }
          state.pending = null;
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
          if (choice) { state.pending = null; return dispatch(p.intent, choice, p.payload); }
          return interrupt(text, M('repromptWhich'));

        case 'askUpdateValue':
          task = store.get(p.taskId);
          state.pending = null;
          if (!task) return reply(M('gone'));
          if (no) return reply(M('unchanged', { title: task.title }));
          cmd = parse(text);
          if (STRONG_INTENTS[cmd.intent]) return execute(cmd);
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
          if (cmd.intent !== 'unknown' && cmd.intent !== 'empty') return execute(cmd);
          if (!p.tries) { state.pending = { type: 'holidayDay', cmd: p.cmd, tries: 1 }; return reply(M('askHolidayDay'), { kind: 'clarify' }); }
          return reply(M('neverMind'));
        }

        case 'setup':
          return setupAnswer(p, text);

        case 'askSearch':
          state.pending = null;
          if (no) return reply(M('neverMind'));
          cmd = parse(text);
          if (STRONG_INTENTS[cmd.intent] && cmd.intent !== 'search') return execute(cmd);
          return doSearch(cmd.intent === 'search' && cmd.query ? cmd.query : nlu.stripPolite(nlu.clean(text)));
      }
      state.pending = null;
      return null;
    }

    function handle(text) {
      var cleaned = nlu.clean(text);
      var res;
      var draftId = state.pending && /^(?:setup|more|pastFix|clash)$/.test(state.pending.type) ? (state.pending.rootId || state.pending.taskId) : null;
      state.replyLang = state.lang === 'mix' ? nlu.spokenLang(cleaned) : state.lang;
      if (state.pending && cleaned) res = handlePending(cleaned);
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
      res.heard = cleaned;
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
      /** next days off for a routine, for the dashboard: [{ date, reason, label }] */
      upcomingOff: function (task, count) { return upcomingOff(task, count || 1, 31); },
      checkDue: checkDue
    };
  }

  return { createAssistant: createAssistant };
});
