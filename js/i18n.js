/*
 * i18n.js — assistant replies, screen labels and date formatting in
 * English (en), Hindi (hi) and Gujarati (gu).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./nlu.js'));
  else (root.VT = root.VT || {}).i18n = factory(root.VT.nlu);
})(typeof self !== 'undefined' ? self : this, function (nlu) {
  'use strict';

  var LANGS = {
    // Mix uses the English (India) recogniser: English stays English, Hindi/Gujarati come out in English letters
    mix: { name: 'Mix', speech: 'en-IN', short: 'Mix' },
    en: { name: 'English', speech: 'en-IN', short: 'EN' },
    hi: { name: 'हिंदी', speech: 'hi-IN', short: 'हिं' },
    gu: { name: 'ગુજરાતી', speech: 'gu-IN', short: 'ગુ' }
  };

  function q(s) { return '"' + s + '"'; }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }

  /* ---------------- dates ---------------- */

  var HI_DAYS = ['रविवार', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'];
  var GU_DAYS = ['રવિવાર', 'સોમવાર', 'મંગળવાર', 'બુધવાર', 'ગુરુવાર', 'શુક્રવાર', 'શનિવાર'];
  var HI_MONTHS = ['जनवरी', 'फरवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'];
  var GU_MONTHS = ['જાન્યુઆરી', 'ફેબ્રુઆરી', 'માર્ચ', 'એપ્રિલ', 'મે', 'જૂન', 'જુલાઈ', 'ઓગસ્ટ', 'સપ્ટેમ્બર', 'ઓક્ટોબર', 'નવેમ્બર', 'ડિસેમ્બર'];

  function formatDue(iso, hasTime, now, lang) {
    if (!iso) return '';
    if (lang !== 'hi' && lang !== 'gu') return nlu.formatDue(iso, hasTime, now);
    now = now || new Date();
    var d = new Date(iso);
    var diff = Math.round((nlu.startOfDay(d) - nlu.startOfDay(now)) / 86400000);
    var day, hi = lang === 'hi';
    if (diff === 0) day = hi ? 'आज' : 'આજે';
    else if (diff === 1) day = hi ? 'कल' : 'આવતીકાલે';
    else if (diff === 2) day = hi ? 'परसों' : 'પરમ દિવસે';
    else if (diff === -1) day = hi ? 'बीते कल' : 'ગઈકાલે';
    else if (diff > 2 && diff < 7) day = hi ? HI_DAYS[d.getDay()] + ' को' : GU_DAYS[d.getDay()] + 'ે';
    else {
      day = d.getDate() + ' ' + (hi ? HI_MONTHS : GU_MONTHS)[d.getMonth()];
      if (d.getFullYear() !== now.getFullYear()) day += ' ' + d.getFullYear();
    }
    if (!hasTime) return day;
    var h = d.getHours(), m = d.getMinutes();
    var period = h < 4 ? (hi ? 'रात' : 'રાત્રે') : h < 12 ? (hi ? 'सुबह' : 'સવારે') : h < 16 ? (hi ? 'दोपहर' : 'બપોરે')
      : h < 20 ? (hi ? 'शाम' : 'સાંજે') : (hi ? 'रात' : 'રાત્રે');
    var h12 = h % 12 === 0 ? 12 : h % 12;
    return day + ' ' + period + ' ' + h12 + (m ? ':' + (m < 10 ? '0' : '') + m : '') + (hi ? ' बजे' : ' વાગ્યે');
  }

  /* ---------------- assistant replies ---------------- */

  var M = {
    en: {
      // Friendly, natural and short — like talking to a helpful person.
      // A list means "pick one" (the first one when replies don't vary, e.g. in tests).
      askTitle: function () { return ["Sure! What's the task?", "Sure! What should I call it?", "Sure thing. What's the task?"]; },
      drafted: function (p) { return (p.verb || 'Adding') + ' task ' + q(p.title) + (p.when ? ', ' + p.when : '') + '.'; },
      duplicate: function (p) { return 'You already have ' + q(p.title) + (p.done ? ' (it\'s done)' : '') + '. Want me to add it again?'; },
      added: function (p) {
        // "for tomorrow at 5 PM", but ", every day from 10 AM to 7 PM" / ", before Monday"
        var w = p.when ? (/^(?:every|weekdays|before|by|on)(?= |$)/i.test(p.when) ? ', ' : ' for ') + p.when : '';
        return ['Done! ' + q(p.title) + ' is on your list' + w + '.', 'All set! I added ' + q(p.title) + w + '.', 'Great, ' + q(p.title) + ' is added' + w + '.'];
      },
      addedByHand: function (p) { return 'Added ' + q(p.title) + (p.when ? ', ' + p.when : '') + '.'; },
      renamedTask: function (p) { return 'Renamed to ' + q(p.title) + '.'; },
      breakAddedByHand: function (p) { return 'Added ' + q(p.title) + ' to ' + q(p.parent) + ', ' + p.from + ' to ' + p.to + '.'; },
      breakRemoved: function (p) { return 'Removed ' + q(p.title) + '.'; },
      breakNeedsTime: function (p) { return 'Give ' + q(p.title) + ' a time first, then add a break.'; },
      noDaysOff: function (p) { return 'Got it, ' + q(p.title) + ' has no regular days off now.'; },
      holidayAddedByHand: function (p) { return 'Got it, no ' + q(p.title) + ' on ' + p.day + '.'; },
      holidayRemovedByHand: function (p) { return 'Removed the holiday on ' + p.day + ' for ' + q(p.title) + '.'; },
      savedTask: function (p) { return 'Saved ' + q(p.title) + (p.when ? ', ' + p.when : '') + '.'; },
      needName: function () { return 'Please give the task a name.'; },
      deletedNow: function (p) { return ['Deleted ' + q(p.title) + '. Say "undo" if you didn\'t mean that.', 'Removed ' + q(p.title) + '. Say "undo" to bring it back.']; },
      restoredIt: function (p) { return 'No problem, ' + q(p.title) + ' is back on your list.'; },
      confirmDeleteLast: function (p) { return 'Do you want to delete the last task, ' + q(p.title) + '?'; },
      confirmDelete: function (p) { return ['Should I delete ' + q(p.title) + '?', 'Do you want me to delete ' + q(p.title) + '?']; },
      already: function (p) { return q(p.title) + ' is already ' + (p.done ? 'done' : 'pending') + '.'; },
      completed: function (p) { return ['Nice work! ' + q(p.title) + ' is done.', 'Great job! I marked ' + q(p.title) + ' as done.', 'Well done! ' + q(p.title) + ' is complete.']; },
      reopened: function (p) { return 'No problem, ' + q(p.title) + ' is back on your list.'; },
      askChange: function () { return 'Sure. What would you like to change: the name, the time, or a note?'; },
      askNewName: function () { return "What's the new name?"; },
      askDescription: function () { return 'What should the note say?'; },
      askDue: function () { return 'What time should I set?'; },
      badDue: function () { return "Sorry, I didn't get the time. You can say something like \"tomorrow at 3 PM\"."; },
      noDue: function (p) { return q(p.title) + " doesn't have a time yet."; },
      noDesc: function (p) { return q(p.title) + " doesn't have a note."; },
      partRemovedDue: function () { return 'time removed'; },
      partRemovedDesc: function () { return 'note removed'; },
      partRenamed: function (p) { return 'it\'s now ' + q(p.title); },
      partDesc: function (p) { return 'note: ' + q(p.desc); },
      partDue: function (p) { return p.when; },
      and: function () { return ', '; },
      updated: function (p) { return ['Got it! ' + q(p.title) + ': ' + p.parts + '.', 'Done, ' + q(p.title) + ': ' + p.parts + '.']; },
      askSearch: function () { return 'Sure, what should I look for?'; },
      searchNone: function (p) { return "Hmm, I couldn't find anything for " + q(p.query) + '.'; },
      findNone: function (p) { return 'No ' + p.label + '.'; },
      findFound: function (p) { return (p.n === 1 ? 'I found one: ' : 'I found ' + p.n + ' ' + p.label + ': ') + p.list + '.'; },
      nextIs: function (p) { return 'Next up: ' + q(p.title) + ', ' + p.when + '.'; },
      afterThat: function (p) { return 'After that, ' + q(p.title) + ', ' + p.when + '.'; },
      lateFirst: function (p) { return (p.n === 1 ? q(p.title) + ' is late.' : p.n + ' tasks are late, starting with ' + q(p.title) + '.'); },
      nextUndated: function (p) { return 'Nothing is scheduled. You could do ' + q(p.title) + ', it has no date.'; },
      nothingNext: function () { return "Nothing's coming up. Your list is clear!"; },
      nothingToUndo: function () { return "There's nothing to undo."; },
      remindersOff: function () { return 'Done, reminders are off. Say "turn on reminders" whenever you want them back.'; },
      remindersOn: function (p) { return 'Reminders are on. I\'ll remind you ' + p.n + ' minutes before, and again when it\'s time.'; },
      remindTaskOff: function (p) { return 'Got it, no more reminders for ' + q(p.title) + '.'; },
      remindTaskOn: function (p) { return 'Sure, I\'ll remind you about ' + q(p.title) + ' again.'; },
      remindLeadSet: function (p) { return 'Sure, I\'ll remind you ' + p.n + ' minutes before.'; },
      askAmPm: function (p) { return q(p.title) + ' at ' + p.h + ': in the morning or the evening?'; },
      askAmPmAgain: function () { return 'Morning or evening?'; },
      askDay: function (p) { return [q(p.title) + ' ' + p.clock + ': ' + p.guess + ', ' + p.other + ', or every day?', 'Which day for ' + q(p.title) + ' ' + p.clock + '? ' + p.guess.charAt(0).toUpperCase() + p.guess.slice(1) + ', ' + p.other + ', or every day?']; },
      askAmPmDay: function (p) { return q(p.title) + ' ' + p.day + ' at ' + p.h + ': in the morning or the evening?'; },
      likeLastTime: function (p) { return 'Adding ' + q(p.title) + ', like last time.'; },
      notATaskKnown: function () { return 'You told me before that this is not a task, so I left it. If you meant a command, say "that means" and the command.'; },
      historyNone: function () { return "We haven't talked yet. Try \"what should I do today?\""; },
      historyList: function (p) { return 'Recently you said ' + p.list + '. I remember the last ' + Math.min(p.n, 100) + ' things we talked about.'; },
      breakNow: function (p) { return "It's " + p.at + ', ' + p.title.toLowerCase() + ' until ' + p.end + '. Enjoy!'; },
      breakOver: function (p) { return 'Break\'s over: back to ' + q(p.parent) + (p.until ? ' (until ' + p.until + ')' : '') + '.'; },
      prefSet: function (p) { return p.what + (p.what === 'The morning summary' ? ' is ' : ' are ') + (p.on ? 'on.' : 'off.'); },
      morningBrief: function (p) { return 'Good morning! Today you have ' + p.list + (p.more ? ', and ' + p.more + ' more' : '') + '.'; },
      remindSoon: function (p) { return 'Reminder: ' + q(p.title) + ' at ' + p.at + ', in ' + p.mins + (p.mins === 1 ? ' minute.' : ' minutes.'); },
      remindNow: function (p) { return "It's " + p.at + ', time for ' + q(p.title) + (p.end ? ' (until ' + p.end + ')' : '') + '.'; },
      takeYourTime: function (p) { return 'Sure, take your time.' + (p.ask ? ' ' + p.ask : ''); },
      ignored: function () { return "Sure, I'll ignore that."; },
      ignoredAndUndone: function (p) { return "No problem, I ignored that and took back " + p.what + '.'; },
      offerUndo: function (p) { return 'No problem. Should I undo ' + (/^(?:adding|deleting|marking|reopening|changing) /.test(p.what) ? p.what : '"' + p.what + '"') + '?'; },
      noProblemAgain: function () { return 'No problem, tell me again.'; },
      maybeTask: function (p) { return ['Should I add ' + q(p.t) + ' as a task, or did you mean something else?', 'Do you want ' + q(p.t) + ' as a new task?']; },
      nothingToRepeat: function () { return "I haven't said anything yet. Try \"what should I do today?\""; },
      sorryWrong: function (p) { return 'Sorry about that!' + (p.canUndo ? ' Say "undo" to take it back, or' : '') + ' tell me again, a little slower. If I keep getting a phrase wrong, say it, then "that means" and the command.'; },
      whoAmI: function () { return "I'm your voice to-do assistant. I keep your tasks, plan your day, find free time, and remind you what's next. Say \"what can you do\" to hear more."; },
      imHere: function () { return "Yes, I'm here and listening. What would you like to do?"; },
      ackChat: function () { return ['😊 Anything else I can do?', 'Glad to help! What next?']; },
      voiceSlower: function () { return 'Sure, I\'ll speak more slowly.'; },
      voiceFaster: function () { return 'Sure, I\'ll speak a little faster.'; },
      voiceLouder: function () { return 'Sure, a bit louder.'; },
      voiceQuieter: function () { return 'Sure, a bit softer.'; },
      voiceMuted: function () { return 'Sure, I\'ll reply on screen only. Say "talk again" to hear me.'; },
      voiceOn: function () { return "I'm talking again."; },
      timeNow: function (p) { return "It's " + p.time + '.'; },
      dateNow: function (p) { return 'Today is ' + p.date + '.'; },
      byeSay: function () { return 'Bye! Your tasks are saved. Press Space when you need me.'; },
      notATask: function () { return 'Sorry, I didn\'t get that. Try "add milk tomorrow", "find milk" or "what should I do today". If you meant a command, say "that means" and the command.'; },
      learnedIt: function (p) { return 'Got it! From now on, "' + p.phrase + '" means "' + p.meaning + '".'; },
      learnedNone: function () { return 'You haven\'t taught me anything yet. When I don\'t understand something, say "that means" and what you meant.'; },
      learnedList: function (p) { return 'I learned: ' + p.list + '.'; },
      unknownNone: function () { return 'I understood everything you said so far.'; },
      unknownList: function (p) { return 'Lately I didn\'t understand ' + p.list + '. Say one of them, then "that means" and what you meant, and I\'ll remember it.'; },
      forgotPhrase: function (p) { return 'Done, I forgot what "' + p.phrase + '" means.'; },
      teachHint: function () { return 'If you meant something else, say "that means" and the command, and I\'ll remember it.'; },
      bestTime: function (p) {
        return 'A good time for ' + p.what + ' is ' + p.when + (p.why ? ', ' + p.why : '') + '. ' +
          (p.existing ? 'Should I move it there?' : 'Should I add it then?');
      },
      setForYou: function (p) { return ['Done! ' + q(p.title) + ' is set for ' + p.when + '.', 'All set, ' + q(p.title) + ' is ' + p.when + '.']; },
      noFreeSlot: function (p) { return 'You are fully booked ' + p.day + '. Want me to look at another day? Say "find a slot tomorrow".'; },
      freeGaps: function (p) { return 'You are free ' + p.day + ' from ' + p.list + (p.more ? ', and a bit more later' : '') + '. That is about ' + p.hours + ' hours.'; },
      noFreeTime: function (p) { return 'No free time left ' + p.day + ' between 7 AM and 10 PM.'; },
      planLate: function (p) { return 'First, catch up on ' + p.list + (p.n > 2 ? ' and ' + (p.n - 2) + ' more' : '') + ', ' + (p.n === 1 ? "it's" : "they're") + ' late.'; },
      planDay: function (p) { return (p.day === 'today' ? 'Today' : p.day.charAt(0).toUpperCase() + p.day.slice(1)) + ' you have ' + p.list + (p.more ? ', plus ' + p.more + ' more' : '') + '.'; },
      planEmpty: function (p) { return 'Nothing is scheduled ' + p.day + '.'; },
      planFree: function (p) { return "You're free " + p.list + (p.pick ? ', a good time for ' + q(p.pick) : '') + '.'; },
      planSoon: function (p) { return 'Coming up: ' + q(p.title) + ', ' + p.when + '.'; },
      planNothing: function () { return 'Your list is clear. Enjoy the day!'; },
      clashFound: function (p) { return q(p.a) + ' and ' + q(p.b) + ' overlap ' + p.day + ' at ' + p.at + '. Should I move ' + q(p.b) + ' to ' + p.to + '?'; },
      clashNoFix: function (p) { return q(p.a) + ' and ' + q(p.b) + ' overlap ' + p.day + ', and there is no free slot after them. You could move one to another day, like "move ' + p.b.toLowerCase() + ' to tomorrow".'; },
      lateFix: function (p) { return 'No clashes. But ' + q(p.title) + ' is late. Should I move it to ' + p.when + '?'; },
      tooFull: function (p) { return 'You have ' + p.n + ' things today. Pick the 3 most important and move the rest, like "move groceries to tomorrow".'; },
      dayFine: function (p) { return 'Your day looks fine: no clashes and nothing late.' + (p.free ? " You're free " + p.free + '.' : ''); },
      progressSay: function (p) {
        var s = p.today ? 'Today you finished ' + p.today + (p.todayList ? ': ' + p.todayList : '') + '.' : 'Nothing finished yet today.';
        s += ' This week: ' + p.week + ' done. ' + p.left + ' to do';
        if (p.late) s += ', ' + p.late + ' late';
        if (p.missed) s += ', ' + p.missed + ' with missed days';
        s += '.';
        s += p.today >= 3 ? ' Great work, keep going!' : p.today ? ' Nice progress!' : ' Start with something small. Say "what should I do today".';
        return s;
      },
      tipLate: function (p) { return 'Start with ' + q(p.title) + ', it is late.'; },
      tipSay: function (p) { return p.tip; },
      undone: function (p) {
        // say what is true now: '"Work" is no longer marked done', not 'I undid marking "Work" done'
        var w = p.what || '', m;
        var say = function (part) {
          if ((m = /^marking (".*") done$/.exec(part))) return m[1] + ' is no longer marked done';
          if ((m = /^adding (".*")$/.exec(part))) return m[1] + ' is removed';
          if ((m = /^deleting (".*")$/.exec(part))) return m[1] + ' is back on your list';
          if ((m = /^reopening (".*")$/.exec(part))) return m[1] + ' is marked done again';
          if ((m = /^changing (".*")$/.exec(part))) return m[1] + ' is back to how it was';
          return null;
        };
        var parts = w.split(/ and (?=adding |deleting |marking |reopening |changing )/).map(say);
        if (w && parts.every(Boolean)) return 'Undone. ' + parts.join(', and ').replace(/^"/, '"') + '.';
        return 'Okay, I took that back: "' + w + '".';
      },
      noneThatDay: function (p) { return 'No tasks for ' + p.day + '.'; },
      searchFound: function (p) { return (p.n === 1 ? 'I found one: ' : 'I found ' + p.n + ': ') + p.list + '.'; },
      more: function (p) { return '; and ' + p.n + ' more'; },
      listEmpty: function () { return 'Your list is empty right now. Want to add something?'; },
      listCompleted: function (p) { return "You've finished " + p.n + ': ' + p.list + '.'; },
      noneCompleted: function () { return "Nothing's done yet, but you've got this!"; },
      listMissed: function (p) { return 'You missed ' + p.n + ': ' + p.list + '.'; },
      noneMissed: function () { return 'Nothing missed. Great going!'; },
      checkIn: function (p) { return ['Time check: did you finish ' + q(p.title) + ' (' + p.when + ')?', 'Did you do ' + q(p.title) + ' (' + p.when + ')?']; },
      checkAgain: function (p) { return 'Did you do ' + q(p.title) + '? You can also say missed, or later.'; },
      checkLater: function (p) { return 'Sure, ' + q(p.title) + ' is still on your list. It shows as late until you finish it.'; },
      missedOnce: function (p) { return 'Noted, I marked ' + q(p.title) + ' as missed.'; },
      nextOffItem: function (p) {
        return 'Your next holiday from ' + q(p.title) + ' is ' + p.list[0] + '.' + (p.list[1] ? ' After that, ' + p.list[1] + '.' : '');
      },
      yesNothing: function () { return 'Sure! What would you like to do? You can add, find, finish or delete a task.'; },
      noUpcomingOff: function () { return 'No holidays coming up in the next two months. Say "Sunday off" or "holiday on 25 December" to add one.'; },
      offToday: function (p) { return 'Reminder: no ' + q(p.title) + ' today, it\'s your ' + (p.reason === 'holiday' ? 'holiday' : p.reason + ' off') + '. Enjoy!'; },
      offTomorrow: function (p) { return 'Reminder: tomorrow is a holiday from ' + q(p.title) + (p.reason === 'holiday' ? '' : ' (' + p.reason + ')') + '.'; },
      askExtra: function () { return 'Want a few extra days to finish it, like 3 days?'; },
      howManyDays: function () { return 'How many extra days? For example, 2 days or 3 days.'; },
      staysMissed: function (p) { return 'Alright, ' + q(p.title) + ' stays in Overdue.'; },
      extended: function (p) { return 'Done! ' + q(p.title) + ' has ' + p.n + ' extra ' + (p.n === 1 ? 'day' : 'days') + '. It is now due ' + p.when + '.'; },
      statusDone: function (p) { return 'Yes! You finished ' + q(p.title) + ' ' + p.at + (p.late ? ', a little late' : '') + '.'; },
      statusMissed: function (p) { return 'No, ' + q(p.title) + ' was missed' + (p.when ? ' (it was due ' + p.when + ')' : '') + '.'; },
      statusTodo: function (p) { return p.late ? 'Not yet, and it\'s late. ' + q(p.title) + ' was due ' + p.when + '.' : 'Not yet. ' + q(p.title) + ' is still to do' + (p.when ? (/^(?:every|before|by) /i.test(p.when) ? ', ' : ', due ') + p.when : '') + '.'; },
      statusRoutine: function (p) {
        var s = p.done ? 'Yes, you did ' + q(p.title) + ' today.' : p.missedToday ? 'No, ' + q(p.title) + ' was missed today.' : 'Not yet today.';
        if (p.run > 1) s += ' You have missed it ' + p.run + ' days in a row.';
        return s + ' The next one is ' + p.next + '.';
      },
      missedRoutine: function (p) {
        return 'Noted, ' + q(p.title) + ' is marked as missed' + (p.run > 1 ? ', that\'s ' + p.run + ' days in a row' : '') + '.' + (p.next ? ' The next one is ' + p.next + '.' : '');
      },
      listPending: function (p) { return 'You have ' + p.n + ' to do: ' + p.list + '.'; },
      nonePending: function () { return "You're all caught up. Nothing pending!"; },
      listAll: function (p) {
        if (!p.list) return "You're all caught up" + (p.c ? ', ' + p.c + ' done' : '') + '!';
        return 'You have ' + p.p + ' to do' + (p.c ? ' and ' + p.c + ' done' : '') + ': ' + p.list + '.';
      },
      listItem: function (p) { return p.n + ', ' + p.title + (p.when ? ', ' + p.when : ''); },
      whichTask: function () { return 'Which task, please?'; },
      whichMean: function () { return 'Which task do you mean?'; },
      noStatus: function (p) { return "You don't have any " + (p.done ? 'done' : 'pending') + ' tasks.'; },
      statusLabel: function (p) { return p.done ? 'done' : 'pending'; },
      noNumber: function (p) { return "There's no task " + p.n + '. You have ' + p.total + '.'; },
      notFound: function (p) { return "Hmm, I couldn't find " + q(p.t) + '. Want me to read your list?'; },
      askWhich: function (p) { return 'Which one do you mean? ' + p.list + '.'; },
      askHolidayDay: function () { return 'Sure! Which day is the holiday?'; },
      holidayWhich: function () { return 'Which task is the holiday for?'; },
      holidaySet: function (p) {
        var on = /^(?:today|tomorrow|yesterday)$/.test(p.date) ? p.date : 'on ' + p.date;
        return ['Done, no ' + p.list + ' ' + on + '. Enjoy your day off!', 'Got it, ' + p.list + ' is off ' + on + '. Enjoy the holiday!'];
      },
      holidayOneOff: function (p) { return q(p.title) + " doesn't repeat, so there's nothing to skip. Want me to move it to another day?"; },
      descDue: function (p) { return p.when; },
      descAdded: function (p) { return 'added ' + p.when; },
      descDone: function () { return 'done'; },
      emptyHeard: function () { return "Sorry, I didn't hear you."; },
      help: function () { return 'Just talk to me! Like "add gym tomorrow at 6", "what\'s on my list?", "mark gym done", or "delete gym".'; },
      stop: function () { return ["Sure, I'll stop listening. Call me when you need me!", 'Sure, talk to you later!']; },
      nothingToCancel: function () { return "There's nothing to cancel."; },
      thanks: function () { return ["You're welcome! Happy to help.", 'Anytime!', 'My pleasure!']; },
      greet: function (p) {
        var hello = p.tod ? 'Good ' + p.tod + '!' : 'Hi there!';
        return hello + (p.how ? " I'm doing well, thanks for asking." : '') + ' What can I do for you?';
      },
      langSwitchedMix: function () { return 'Mix mode is on. Talk to me in Hindi, English or Gujarati.'; },
      anythingElse: function () { return ["Anything else you'd like to add?", 'Want to add anything else?', 'Anything more for it?']; },
      moreAdded: function (p) { return ['Got it, ' + p.parts + '.', 'Sure, ' + p.parts + '.', 'Done, ' + p.parts + '.']; },
      corrected: function (p) { return ['No problem, ' + p.parts + '.', 'Sure, ' + p.parts + '.']; },
      correctedTask: function (p) { return ['No problem, ' + q(p.title) + ': ' + p.parts + '.', 'Sure, ' + q(p.title) + ': ' + p.parts + '.']; },
      pastTime: function (p) {
        var w = p.when.charAt(0).toUpperCase() + p.when.slice(1);
        return w + ' has already passed. Should I set it for ' + p.suggest + ' instead?';
      },
      pastAskAgain: function () { return 'Sure, when should I set it for?'; },
      clash: function (p) { return 'You already have ' + q(p.other) + ' ' + p.otherWhen + '. Should I move ' + q(p.title) + ' to ' + p.suggest + '?'; },
      keptClash: function () { return 'Sure, I kept both.'; },
      agendaList: function (p) {
        var w = p.when.charAt(0).toUpperCase() + p.when.slice(1);
        return [w + ' you have ' + (p.n === 1 ? 'one thing: ' : p.n + ' things: ') + p.list + '.', w + ": " + p.list + '.'];
      },
      agendaNone: function (p) { return ["You're free " + p.when + '. Nothing on your list!', 'Nothing planned ' + p.when + '. Enjoy!']; },
      agendaFreeYes: function (p) { return ["Yes, you're free " + p.when + '.', "You're free " + p.when + '!']; },
      agendaBusy: function (p) { return 'Not quite, you have ' + p.list + ' ' + p.when.replace(/^at \S+ \S+ /, '') + '.'; },
      madeTime: function (p) { return 'Done! I made time for ' + q(p.title) + ' in ' + q(p.parent) + ', ' + p.when + '.'; },
      allSet: function () { return 'All set!'; },
      whatElse: function () { return 'Sure! What should I add? A time, a repeat, or a note?'; },
      askSchedule: function () { return 'When should I set it for? Today, tomorrow, every day, or every Sunday?'; },
      askRepeat: function () { return 'Should it repeat?'; },
      askRepeatAgain: function () { return 'Every day, weekdays, or every week?'; },
      askRepeatEnd: function () { return 'For how many days?'; },
      askBreaks: function () { return ["That's a long one! Would you like me to add a lunch or tea break?", 'Would you like a lunch or tea break in there?']; },
      askLeave: function () { return ['Any days off coming up, like a holiday or leave?', 'Any holidays or leave I should know about?']; },
      leaveNoted: function (p) { return 'I noted your days off: ' + p.days + '.'; },
      breaksNoted: function (p) { return 'Added ' + p.list + '.'; },
      offRuleSet: function (p) { return ['Got it, ' + p.list + ' is off ' + p.when + '.', 'Okay, no ' + p.list + ' ' + p.when + '.']; },
      offRuleNoted: function (p) { return ['Got it, off ' + p.when + '.', 'Done, off ' + p.when + '.']; },
      retrySetup: function () { return "Sorry, I didn't catch that."; },
      setupSkipped: function () { return 'Sure, no time set.'; },
      repeatSet: function (p) { return 'It repeats ' + p.label + '.'; },
      onceOk: function () { return 'Sure, just once.'; },
      endSet: function (p) { return 'Until ' + p.date + '.'; },
      noEndOk: function () { return 'Sure, no end date.'; },
      breaksAdded: function (p) { return "I've also added " + p.list + '.'; },
      noBreaks: function () { return 'Sure, no breaks.'; },
      backTo: function (p) {
        var ques = /^[A-Z][a-z]/.test(p.q) && !/^I/.test(p.q) ? p.q.charAt(0).toLowerCase() + p.q.slice(1) : p.q;
        return 'Now, back to ' + (p.title ? q(p.title) : 'my question') + ': ' + ques;
      },
      askBreakTime: function (p) { return 'Sure! When should the ' + p.title.toLowerCase() + ' be? The middle of ' + q(p.work) + ' is ' + p.suggest + '. Say ok, or another time like 1 to 1:30.'; },
      breaksLater: function (p) { return 'Sure, no breaks for now. You can add one any time, like "add lunch break to ' + p.title.toLowerCase() + ' at 1".'; },
      nextOccurrence: function (p) { return ['Done for today! Next: ' + p.when + '.', 'Nice work, done for today. Next: ' + p.when + '.']; },
      seriesDone: function (p) { return 'Well done! That was the last ' + q(p.title) + '.'; },
      rescheduleAsk: function () { return 'Sorry, when should I set it for?'; },
      scheduled: function (p) { return ['Got it, ' + p.when + '.', 'Perfect, ' + p.when + '.', 'Okay, ' + p.when + '.']; },
      noSchedule: function () { return 'Sure, no time for now.'; },
      confirmDeleteMany: function (p) { return 'Should I delete ' + p.list + '?'; },
      deletedMany: function (p) { return 'Done, I deleted ' + p.n + ' tasks.'; },
      keptMany: function () { return 'Sure, I\'ll keep them.'; },
      repromptDeleteMany: function () { return 'Should I delete them?'; },
      completedMany: function (p) { return 'Nice work! Done: ' + p.list + '.'; },
      reopenedMany: function (p) { return 'Done, these are back on your list: ' + p.list + '.'; },
      alreadyMany: function (p) { return "They're already " + (p.done ? 'done' : 'pending') + '.'; },
      oneAtATime: function () { return 'one at a time'; },
      whichTwo: function () { return 'Which two? You can say "first and second".'; },
      clearSearch: function () { return "Sure, here's everything."; },
      didntCatch: function () { return ["Sorry, I didn't catch that. Could you say it again?", 'Sorry, could you say that again?']; },
      whatToDo: function (p) { return 'What would you like to do with ' + q(p.title) + '? Mark it done, change it, or delete it?'; },
      whatToDoMany: function (p) { return 'You already have ' + p.list + '. What should I do with them: mark them done or delete them?'; },
      whichOfAll: function (p) { return 'Which task should I ' + ({ delete: 'delete', complete: 'mark as done', uncomplete: 'mark as not done', update: 'change' }[p.intent] || 'use') + '? ' + p.list + '.'; },
      askTime: function (p) { return ['What time is ' + q(p.title) + '? For example, 10 AM to 7 PM, or say any time.', 'At what time? For example, 10 AM to 7 PM, or any time.']; },
      noTimeOk: function () { return 'Sure, no fixed time.'; },
      moreUnclear: function (p) { return ['Sorry, I didn\'t get that for ' + q(p.title) + '. Say a time like 10 AM to 7 PM, days like every Sunday, or "that\'s it". For another task, say "add new task".']; },
      guessCreate: function (p) { return 'Should I add ' + q(p.t) + ' as a task?'; },
      notDeleted: function () { return "Sure, I didn't delete it."; },
      repromptDelete: function (p) { return 'Should I delete ' + q(p.title) + '?'; },
      deleted: function (p) { return ['Done, ' + q(p.title) + ' is deleted.', 'Okay, I deleted ' + q(p.title) + '.']; },
      kept: function () { return 'Sure, I\'ll keep it.'; },
      gone: function () { return 'That task is already gone.'; },
      notAdded: function () { return "No worries, I won't add it."; },
      repromptAdd: function (p) { return 'Should I add ' + q(p.title) + '?'; },
      wontAdd: function () { return 'No problem.'; },
      neverMind: function () { return 'No problem.'; },
      repromptWhich: function () { return 'Which one? You can say first or second.'; },
      unchanged: function () { return 'Sure, I\'ll leave it as it is.'; },
      langSwitched: function () { return 'Sure, English it is.'; },
      micBlocked: function () { return 'Sorry, I can\'t hear you because the microphone is blocked. Please allow it in your browser settings.'; }
    },

    hi: {
      askTitle: function () { return 'ठीक है। टास्क का नाम क्या रखूं?'; },
      duplicate: function (p) { return 'आपके पास पहले से ' + q(p.title) + ' नाम का टास्क है' + (p.done ? ', और वह पूरा हो चुका है' : '') + '। क्या फिर भी एक और जोड़ूं? हां या नहीं बोलिए।'; },
      added: function (p) { return q(p.title) + ' जोड़ दिया' + (p.when ? ', समय ' + p.when : '') + (p.desc ? ', विवरण के साथ' : '') + '।'; },
      confirmDelete: function (p) { return 'क्या आप सच में ' + q(p.title) + ' हटाना चाहते हैं? हटाने के लिए हां बोलिए, रखने के लिए नहीं।'; },
      already: function (p) { return q(p.title) + ' पहले से ' + (p.done ? 'पूरा है' : 'पेंडिंग है') + '।'; },
      completed: function (p) { return 'बहुत बढ़िया! ' + q(p.title) + ' पूरा मार्क कर दिया।'; },
      reopened: function (p) { return q(p.title) + ' को वापस पेंडिंग में डाल दिया।'; },
      askChange: function (p) { return q(p.title) + ' में क्या बदलूं? आप नया नाम, नई तारीख या समय, या विवरण बोल सकते हैं।'; },
      askNewName: function () { return 'नया नाम क्या रखूं?'; },
      askDescription: function () { return 'विवरण में क्या लिखूं?'; },
      askDue: function () { return 'यह कब का है? जैसे, कल शाम 5 बजे।'; },
      badDue: function (p) { return 'माफ़ कीजिए, मैं ' + q(p.value) + ' में तारीख या समय नहीं समझ पाया। ऐसे बोलिए: कल शाम 5 बजे।'; },
      noDue: function (p) { return q(p.title) + ' की कोई तारीख नहीं है।'; },
      noDesc: function (p) { return q(p.title) + ' का कोई विवरण नहीं है।'; },
      partRemovedDue: function () { return 'तारीख हटा दी'; },
      partRemovedDesc: function () { return 'विवरण हटा दिया'; },
      partRenamed: function (p) { return 'नाम ' + q(p.title) + ' कर दिया'; },
      partDesc: function (p) { return 'विवरण ' + q(p.desc) + ' कर दिया'; },
      partDue: function (p) { return 'समय ' + p.when + ' कर दिया'; },
      and: function () { return ' और '; },
      updated: function (p) { return q(p.title) + ' अपडेट कर दिया: ' + p.parts + '।'; },
      askSearch: function () { return 'क्या ढूंढूं?'; },
      searchNone: function (p) { return q(p.query) + ' से मिलता कोई टास्क नहीं मिला।'; },
      searchFound: function (p) { return q(p.query) + ' से मिलते ' + p.n + ' टास्क मिले: ' + p.list + '। सब देखने के लिए "सर्च हटाओ" बोलिए।'; },
      more: function (p) { return '; और ' + p.n + ' और'; },
      listEmpty: function () { return 'आपकी लिस्ट खाली है। ऐसे बोलिए: कल दूध लेने का टास्क जोड़ो।'; },
      listCompleted: function (p) { return 'आपने ' + p.n + ' टास्क पूरे किए हैं: ' + p.list + '।'; },
      noneCompleted: function () { return 'अभी तक कोई टास्क पूरा नहीं हुआ है।'; },
      listPending: function (p) { return 'आपके ' + p.n + ' टास्क बाकी हैं: ' + p.list + '।'; },
      nonePending: function () { return 'कोई टास्क बाकी नहीं है। बहुत बढ़िया!'; },
      listAll: function (p) { return 'आपके ' + p.p + ' टास्क बाकी हैं और ' + p.c + ' पूरे हो चुके हैं। ' + (p.list ? 'बाकी: ' + p.list + '।' : 'कुछ भी बाकी नहीं है।'); },
      listItem: function (p) { return p.n + ', ' + p.title + (p.when ? ', ' + p.when : ''); },
      whichTask: function (p) { return 'कौन सा टास्क ' + { delete: 'हटाऊं', complete: 'पूरा मार्क करूं', uncomplete: 'पेंडिंग करूं', update: 'बदलूं' }[p.intent] + '?'; },
      whichMean: function () { return 'आप कौन से टास्क की बात कर रहे हैं?'; },
      noStatus: function (p) { return p.done ? 'कोई पूरा हुआ टास्क नहीं है।' : 'कोई पेंडिंग टास्क नहीं है।'; },
      statusLabel: function (p) { return p.done ? 'पूरे हुए टास्क' : 'पेंडिंग टास्क'; },
      noNumber: function (p) { return 'टास्क नंबर ' + p.n + ' नहीं है। आपके पास ' + p.total + ' टास्क हैं।'; },
      notFound: function (p) { return q(p.t) + ' से मिलता कोई टास्क नहीं मिला। लिस्ट सुनने के लिए "मेरे टास्क दिखाओ" बोलिए।'; },
      askWhich: function (p) { return q(p.label) + ' से मिलते ' + p.n + ' टास्क हैं: ' + p.list + '। आप कौन सा कह रहे हैं? पहला, दूसरा, ऐसे बोलिए।'; },
      descDue: function (p) { return 'समय ' + p.when; },
      descAdded: function (p) { return p.when + ' जोड़ा गया'; },
      descDone: function () { return 'पूरा'; },
      emptyHeard: function () { return 'मैंने कुछ नहीं सुना। फिर से बोलिए।'; },
      help: function () { return 'आप ऐसे बोल सकते हैं: कल शाम 5 बजे दूध लेने का टास्क जोड़ो। मेरे टास्क दिखाओ। दूध वाला टास्क ढूंढो। दूध वाले टास्क को 6 बजे कर दो। दूध वाला टास्क पूरा हो गया। दूध वाला टास्क हटाओ। भाषा बदलने के लिए बोलिए: इंग्लिश या गुजराती।'; },
      stop: function () { return 'ठीक है, मैं सुनना बंद कर रहा हूं। ज़रूरत हो तो माइक या स्पेस बार दबाइए।'; },
      nothingToCancel: function () { return 'अभी रद्द करने के लिए कुछ नहीं है।'; },
      thanks: function () { return 'आपका स्वागत है!'; },
      greet: function (p) {
        var g = { morning: 'सुप्रभात!', afternoon: 'नमस्ते!', evening: 'शुभ संध्या!', night: 'शुभ रात्रि!' }[p.tod] || 'नमस्ते!';
        return g + (p.how ? ' मैं बढ़िया हूं, पूछने के लिए धन्यवाद!' : '') + ' अपने टास्क के साथ क्या करना है?';
      },
      langSwitchedMix: function () { return 'ठीक है, मिक्स मोड चालू है। हिंदी, इंग्लिश, गुजराती या मिलाकर बोलिए, मैं उसी भाषा में जवाब दूंगा।'; },
      clearSearch: function () { return 'सर्च हटा दी। अब सारे टास्क दिख रहे हैं।'; },
      didntCatch: function () { return 'माफ़ कीजिए, समझ नहीं आया। फिर से बोलिए।'; },
      whatToDo: function (p) { return q(p.title) + ' के साथ क्या करना है? आप बोल सकते हैं: पूरा हो गया, बदलो, या हटाओ।'; },
      guessCreate: function (p) { return 'मैं ' + q(p.t) + ' समझ नहीं पाया। क्या इसे नए टास्क के रूप में जोड़ दूं? हां या नहीं बोलिए। मदद के लिए "मदद" बोलिए।'; },
      notDeleted: function () { return 'मैंने कुछ नहीं हटाया।'; },
      repromptDelete: function (p) { return q(p.title) + ' हटाने के लिए हां बोलिए, रखने के लिए नहीं।'; },
      deleted: function (p) { return q(p.title) + ' हटा दिया।'; },
      deletedNow: function (p) { return q(p.title) + ' हटा दिया। गलती से हुआ हो तो "undo" बोलिए।'; },
      restoredIt: function (p) { return q(p.title) + ' वापस आ गया।'; },
      kept: function (p) { return 'ठीक है, ' + q(p.title) + ' रहने दिया।'; },
      gone: function () { return 'वह टास्क अब मौजूद नहीं है।'; },
      notAdded: function () { return 'ठीक है, नहीं जोड़ा।'; },
      repromptAdd: function (p) { return q(p.title) + ' जोड़ने के लिए हां बोलिए, छोड़ने के लिए नहीं।'; },
      wontAdd: function () { return 'ठीक है, कोई टास्क नहीं जोड़ूंगा।'; },
      neverMind: function () { return 'ठीक है, कोई बात नहीं।'; },
      repromptWhich: function () { return 'माफ़ कीजिए, कौन सा? पहला, दूसरा, ऐसे बोलिए, या रद्द करो बोलिए।'; },
      unchanged: function (p) { return 'ठीक है, ' + q(p.title) + ' में कोई बदलाव नहीं किया।'; },
      langSwitched: function () { return 'ठीक है, अब मैं हिंदी में सुनूंगा और जवाब दूंगा।'; },
      micBlocked: function () { return 'माइक्रोफ़ोन की अनुमति बंद है, इसलिए मैं आपको सुन नहीं पा रहा। ब्राउज़र सेटिंग में माइक्रोफ़ोन की अनुमति दीजिए और फिर से कोशिश कीजिए।'; }
    },

    gu: {
      askTitle: function () { return 'ઠીક છે. ટાસ્કનું નામ શું રાખું?'; },
      duplicate: function (p) { return 'તમારી પાસે પહેલેથી ' + q(p.title) + ' નામનું ટાસ્ક છે' + (p.done ? ', અને તે પૂરું થઈ ગયું છે' : '') + '. શું છતાં બીજું ઉમેરું? હા કે ના બોલો.'; },
      added: function (p) { return q(p.title) + ' ઉમેરી દીધું' + (p.when ? ', સમય ' + p.when : '') + (p.desc ? ', વિગત સાથે' : '') + '.'; },
      confirmDelete: function (p) { return 'શું તમે ખરેખર ' + q(p.title) + ' કાઢી નાખવા માંગો છો? કાઢવા માટે હા બોલો, રાખવા માટે ના.'; },
      already: function (p) { return q(p.title) + ' પહેલેથી ' + (p.done ? 'પૂરું છે' : 'બાકી છે') + '.'; },
      completed: function (p) { return 'શાબાશ! ' + q(p.title) + ' પૂરું થયેલું માર્ક કર્યું.'; },
      reopened: function (p) { return q(p.title) + ' ફરીથી બાકીમાં મૂક્યું.'; },
      askChange: function (p) { return q(p.title) + ' માં શું બદલું? તમે નવું નામ, નવી તારીખ કે સમય, અથવા વિગત બોલી શકો છો.'; },
      askNewName: function () { return 'નવું નામ શું રાખું?'; },
      askDescription: function () { return 'વિગતમાં શું લખું?'; },
      askDue: function () { return 'આ ક્યારે છે? જેમ કે, આવતીકાલે સાંજે 5 વાગ્યે.'; },
      badDue: function (p) { return 'માફ કરશો, હું ' + q(p.value) + ' માં તારીખ કે સમય સમજી શક્યો નહીં. આવું બોલો: આવતીકાલે સાંજે 5 વાગ્યે.'; },
      noDue: function (p) { return q(p.title) + ' ની કોઈ તારીખ નથી.'; },
      noDesc: function (p) { return q(p.title) + ' ની કોઈ વિગત નથી.'; },
      partRemovedDue: function () { return 'તારીખ કાઢી નાખી'; },
      partRemovedDesc: function () { return 'વિગત કાઢી નાખી'; },
      partRenamed: function (p) { return 'નામ ' + q(p.title) + ' કર્યું'; },
      partDesc: function (p) { return 'વિગત ' + q(p.desc) + ' કરી'; },
      partDue: function (p) { return 'સમય ' + p.when + ' કર્યો'; },
      and: function () { return ' અને '; },
      updated: function (p) { return q(p.title) + ' અપડેટ કર્યું: ' + p.parts + '.'; },
      askSearch: function () { return 'શું શોધું?'; },
      searchNone: function (p) { return q(p.query) + ' સાથે મેળ ખાતું કોઈ ટાસ્ક મળ્યું નહીં.'; },
      searchFound: function (p) { return q(p.query) + ' સાથે મેળ ખાતા ' + p.n + ' ટાસ્ક મળ્યા: ' + p.list + '. બધું જોવા માટે "સર્ચ હટાવો" બોલો.'; },
      more: function (p) { return '; અને બીજા ' + p.n; },
      listEmpty: function () { return 'તમારી યાદી ખાલી છે. આવું બોલો: આવતીકાલે દૂધ લેવાનું ટાસ્ક ઉમેરો.'; },
      listCompleted: function (p) { return 'તમે ' + p.n + ' ટાસ્ક પૂરા કર્યા છે: ' + p.list + '.'; },
      noneCompleted: function () { return 'હજી સુધી કોઈ ટાસ્ક પૂરું થયું નથી.'; },
      listPending: function (p) { return 'તમારા ' + p.n + ' ટાસ્ક બાકી છે: ' + p.list + '.'; },
      nonePending: function () { return 'કોઈ ટાસ્ક બાકી નથી. શાબાશ!'; },
      listAll: function (p) { return 'તમારા ' + p.p + ' ટાસ્ક બાકી છે અને ' + p.c + ' પૂરા થયા છે. ' + (p.list ? 'બાકી: ' + p.list + '.' : 'કંઈ બાકી નથી.'); },
      listItem: function (p) { return p.n + ', ' + p.title + (p.when ? ', ' + p.when : ''); },
      whichTask: function (p) { return 'કયું ટાસ્ક ' + { delete: 'કાઢું', complete: 'પૂરું કરું', uncomplete: 'બાકીમાં મૂકું', update: 'બદલું' }[p.intent] + '?'; },
      whichMean: function () { return 'તમે કયા ટાસ્કની વાત કરો છો?'; },
      noStatus: function (p) { return p.done ? 'કોઈ પૂરું થયેલું ટાસ્ક નથી.' : 'કોઈ બાકી ટાસ્ક નથી.'; },
      statusLabel: function (p) { return p.done ? 'પૂરા થયેલા ટાસ્ક' : 'બાકી ટાસ્ક'; },
      noNumber: function (p) { return 'ટાસ્ક નંબર ' + p.n + ' નથી. તમારી પાસે ' + p.total + ' ટાસ્ક છે.'; },
      notFound: function (p) { return q(p.t) + ' સાથે મેળ ખાતું કોઈ ટાસ્ક મળ્યું નહીં. યાદી સાંભળવા "મારા ટાસ્ક બતાવો" બોલો.'; },
      askWhich: function (p) { return q(p.label) + ' સાથે મેળ ખાતા ' + p.n + ' ટાસ્ક છે: ' + p.list + '. તમે કયું કહો છો? પહેલું, બીજું, એમ બોલો.'; },
      descDue: function (p) { return 'સમય ' + p.when; },
      descAdded: function (p) { return p.when + ' ઉમેર્યું'; },
      descDone: function () { return 'પૂરું'; },
      emptyHeard: function () { return 'મેં કંઈ સાંભળ્યું નહીં. ફરી બોલો.'; },
      help: function () { return 'તમે આવું બોલી શકો છો: આવતીકાલે સાંજે 5 વાગ્યે દૂધ લેવાનું ટાસ્ક ઉમેરો. મારા ટાસ્ક બતાવો. દૂધ વાળું ટાસ્ક શોધો. દૂધ વાળા ટાસ્કને 6 વાગ્યે કરી દો. દૂધ વાળું ટાસ્ક પૂરું થઈ ગયું. દૂધ વાળું ટાસ્ક કાઢી નાખો. ભાષા બદલવા બોલો: ઇંગ્લિશ અથવા હિન્દી.'; },
      stop: function () { return 'ઠીક છે, હું સાંભળવાનું બંધ કરું છું. જરૂર પડે ત્યારે માઈક અથવા સ્પેસ બાર દબાવો.'; },
      nothingToCancel: function () { return 'હમણાં રદ કરવા જેવું કંઈ નથી.'; },
      thanks: function () { return 'તમારું સ્વાગત છે!'; },
      greet: function (p) {
        var g = { morning: 'સુપ્રભાત!', afternoon: 'નમસ્તે!', evening: 'શુભ સાંજ!', night: 'શુભ રાત્રિ!' }[p.tod] || 'નમસ્તે!';
        return g + (p.how ? ' હું મજામાં છું, પૂછવા બદલ આભાર!' : '') + ' તમારા ટાસ્ક સાથે શું કરવું છે?';
      },
      langSwitchedMix: function () { return 'ઠીક છે, મિક્સ મોડ ચાલુ છે. હિન્દી, ઇંગ્લિશ, ગુજરાતી અથવા મિક્સ કરીને બોલો, હું એ જ ભાષામાં જવાબ આપીશ.'; },
      clearSearch: function () { return 'સર્ચ હટાવી દીધી. હવે બધા ટાસ્ક દેખાય છે.'; },
      didntCatch: function () { return 'માફ કરશો, સમજાયું નહીં. ફરી બોલો.'; },
      whatToDo: function (p) { return q(p.title) + ' સાથે શું કરવું છે? તમે બોલી શકો: પૂરું થઈ ગયું, બદલો, અથવા કાઢી નાખો.'; },
      guessCreate: function (p) { return 'હું ' + q(p.t) + ' સમજી શક્યો નહીં. શું તેને નવા ટાસ્ક તરીકે ઉમેરું? હા કે ના બોલો. મદદ માટે "મદદ" બોલો.'; },
      notDeleted: function () { return 'મેં કંઈ કાઢ્યું નથી.'; },
      repromptDelete: function (p) { return q(p.title) + ' કાઢવા માટે હા બોલો, રાખવા માટે ના.'; },
      deleted: function (p) { return q(p.title) + ' કાઢી નાખ્યું.'; },
      deletedNow: function (p) { return q(p.title) + ' કાઢી નાખ્યું. ભૂલથી થયું હોય તો "undo" બોલો.'; },
      restoredIt: function (p) { return q(p.title) + ' પાછું આવી ગયું.'; },
      kept: function (p) { return 'ઠીક છે, ' + q(p.title) + ' રાખ્યું.'; },
      gone: function () { return 'તે ટાસ્ક હવે નથી.'; },
      notAdded: function () { return 'ઠીક છે, ઉમેર્યું નહીં.'; },
      repromptAdd: function (p) { return q(p.title) + ' ઉમેરવા માટે હા બોલો, છોડવા માટે ના.'; },
      wontAdd: function () { return 'ઠીક છે, કોઈ ટાસ્ક નહીં ઉમેરું.'; },
      neverMind: function () { return 'ઠીક છે, કંઈ વાંધો નહીં.'; },
      repromptWhich: function () { return 'માફ કરશો, કયું? પહેલું, બીજું, એમ બોલો, અથવા રદ કરો બોલો.'; },
      unchanged: function (p) { return 'ઠીક છે, ' + q(p.title) + ' માં કોઈ ફેરફાર કર્યો નથી.'; },
      langSwitched: function () { return 'ઠીક છે, હવે હું ગુજરાતીમાં સાંભળીશ અને જવાબ આપીશ.'; },
      micBlocked: function () { return 'માઈક્રોફોનની પરવાનગી બંધ છે, તેથી હું તમને સાંભળી શકતો નથી. બ્રાઉઝર સેટિંગમાં માઈક્રોફોનની પરવાનગી આપો અને ફરી પ્રયત્ન કરો.'; }
    }
  };

  function t(lang, key, params) {
    var table = M[lang] || M.en;
    var fn = table[key] || M.en[key];
    return fn ? fn(params || {}) : key;
  }

  /* ---------------- screen labels ---------------- */

  var UI = {
    en: {
      assistant: 'Assistant', youSaid: 'You said', heardPlaceholder: 'Your words will appear here.',
      reply: 'Assistant', greeting: 'Hi! Press the microphone or the space bar, then say something like “Add a task to buy milk tomorrow.”',
      thingsToSay: 'Things you can say', recent: 'Recent', noCommands: 'No commands yet.', myTasks: 'My tasks',
      pending: 'Active', completed: 'Completed', missed: 'Overdue', missedEmpty: 'Nothing overdue. Nice!', missedNoMatch: 'No overdue tasks match.', filterMissed: 'overdue',
      row_missed: 'Missed days', badge_missed: 'Overdue', badge_late: 'Past due', badge_doneLate: 'Completed late',
      missedDays: function (p) { return p.n === 1 ? '1 day' : p.n + ' days'; }, dueToday: 'Due today', overdue: 'Past due',
      keys: '<kbd>Space</kbd> to talk · <b>hold</b> it in a noisy room', bgIgnored: '(ignored a background voice)',
      pendingEmpty: 'No pending tasks. Say “Add a task to …”', doneEmpty: 'Nothing completed yet.',
      pendingNoMatch: 'No pending matches.', doneNoMatch: 'No completed matches.',
      searchShowing: function (p) { return 'Showing ' + p.n + ' result' + (p.n === 1 ? '' : 's') + ' for “' + p.q + '”. Say “clear search” to see all tasks.'; },
      filterShowing: function (p) { return 'Showing ' + p.f + ' tasks only. Say “show all tasks” to see everything.'; },
      filterPending: 'pending', filterCompleted: 'completed',
      overdueTag: 'overdue', created: 'Created', updated: 'Updated', done: 'Done',
      repeat_daily: 'Every day', repeat_weekdays: 'Mon–Fri', repeat_weekly: 'Every week', repeat_monthly: 'Every month', until: 'until', off: 'off',
      row_when: 'When', row_nextOff: 'Next holiday', badge_offToday: 'Holiday today', badge_offTomorrow: 'Holiday tomorrow', row_next: 'Next', row_breaks: 'Breaks', row_off: 'Days off', row_holidays: 'Holidays', row_ends: 'Ends', row_goal: 'Goal', row_note: 'Note',
      anyTime: 'Any time', noDate: 'No date yet', before: 'Before', by: 'By', daysLeft: function (p) { return p.n === 0 ? 'last day' : p.n === 1 ? '1 day left' : p.n + ' days left'; },
      badge_repeat: 'Recurring', badge_goal: 'Goal', badge_deadline: 'Deadline', badge_today: 'Today', badge_overdue: 'Overdue', badge_once: 'One-time',
      grp_late: 'Past due', grp_today: 'Today', grp_tomorrow: 'Tomorrow', grp_repeat: 'Recurring', grp_upcoming: 'Upcoming', grp_goal: 'Goals', grp_someday: 'Someday',
      listening: 'Listening…', idle: 'Not listening', speaking: 'Speaking…', working: 'Working on it…', requesting: 'Requesting microphone…',
      micBlocked: 'Microphone blocked', language: 'Language',
      noVoice: 'No English text-to-speech voice is installed, so replies are shown as text only.',
      examples: ['“Add a task to attend a meeting tomorrow at 10 AM”', '“Create a task called pay rent with description transfer to landlord”',
        '“Show me all my tasks” · “What’s left?” · “What’s my next task?”',
        '“Find milk” · “Find tasks for tomorrow” · “Find late tasks” · “Find tasks at 6 PM” · “Clear search”',
        '“Milk done” · “I bought milk” · “Mark tomorrow’s tasks done” · “Read a book is not done”',
        '“Undo” — takes back the last change',
        '“What should I do today?” · “Plan tomorrow” · “How am I doing?”',
        '“Which time is good for gym?” · “When am I free tomorrow?” · “Any clashes?” · “Motivate me”',
        'Teach me: “That means show my tasks” · “When I say good night, plan tomorrow” · “What have you learned?”',
        '“Update my meeting task to 11 AM” · “Rename pay rent to pay May rent”', '“Mark my assignment as completed” · “Mark it as not done”',
        '“Delete my assignment task” → “Yes”', '“Hindi” · “Gujarati” — switch language', '“Help” · “Stop listening”']
    },
    hi: {
      assistant: 'सहायक', youSaid: 'आपने कहा', heardPlaceholder: 'आपके शब्द यहां दिखेंगे।',
      reply: 'सहायक', greeting: 'नमस्ते! माइक या स्पेस बार दबाइए और बोलिए, जैसे “कल दूध लेने का टास्क जोड़ो।”',
      thingsToSay: 'आप क्या बोल सकते हैं', recent: 'हाल के', noCommands: 'अभी तक कोई कमांड नहीं।', myTasks: 'मेरे टास्क',
      pending: 'बाकी', completed: 'पूरे हुए', missed: 'छूट गए', missedEmpty: 'कुछ नहीं छूटा।', missedNoMatch: 'कोई छूटा टास्क नहीं मिला।', filterMissed: 'छूटे हुए',
      row_missed: 'छूटे', badge_missed: 'छूट गया', badge_late: 'देर', badge_doneLate: 'देर से पूरा',
      missedDays: function (p) { return p.n + ' दिन'; }, dueToday: 'आज के', overdue: 'देर हो गई',
      keys: 'सुनना शुरू या बंद करने के लिए <kbd>Space</kbd> दबाएं · शोर में बोलते समय <b>दबाए रखें</b>', bgIgnored: '(पीछे की आवाज़ छोड़ दी)',
      pendingEmpty: 'कोई टास्क बाकी नहीं। बोलिए “… का टास्क जोड़ो”', doneEmpty: 'अभी तक कुछ पूरा नहीं हुआ।',
      pendingNoMatch: 'कोई बाकी टास्क नहीं मिला।', doneNoMatch: 'कोई पूरा हुआ टास्क नहीं मिला।',
      searchShowing: function (p) { return '“' + p.q + '” के ' + p.n + ' नतीजे दिख रहे हैं। सारे टास्क देखने के लिए “सर्च हटाओ” बोलिए।'; },
      filterShowing: function (p) { return 'सिर्फ ' + p.f + ' टास्क दिख रहे हैं। सब देखने के लिए “सारे टास्क दिखाओ” बोलिए।'; },
      filterPending: 'बाकी', filterCompleted: 'पूरे हुए',
      overdueTag: 'देर हो गई', created: 'बनाया', updated: 'बदला', done: 'पूरा',
      repeat_daily: 'हर दिन', repeat_weekdays: 'सोम–शुक्र', repeat_weekly: 'हर हफ्ते', repeat_monthly: 'हर महीने', until: 'तक', off: 'छुट्टी',
      row_when: 'कब', row_nextOff: 'अगली छुट्टी', badge_offToday: 'आज छुट्टी', badge_offTomorrow: 'कल छुट्टी', row_next: 'अगला', row_breaks: 'ब्रेक', row_off: 'छुट्टी के दिन', row_holidays: 'छुट्टियां', row_ends: 'खत्म', row_goal: 'लक्ष्य', row_note: 'नोट',
      anyTime: 'कभी भी', noDate: 'तारीख नहीं', before: 'से पहले', by: 'तक', daysLeft: function (p) { return p.n + ' दिन बाकी'; },
      badge_repeat: 'रोज़ का', badge_goal: 'लक्ष्य', badge_deadline: 'डेडलाइन', badge_today: 'आज', badge_overdue: 'देर', badge_once: 'एक बार',
      grp_late: 'देर से', grp_today: 'आज', grp_tomorrow: 'कल', grp_repeat: 'रोज़ के काम', grp_upcoming: 'बाद में', grp_goal: 'लक्ष्य', grp_someday: 'बिना तारीख',
      listening: 'सुन रहा है…', idle: 'नहीं सुन रहा', speaking: 'बोल रहा है…', working: 'काम कर रहा है…', requesting: 'माइक की अनुमति मांग रहा है…',
      micBlocked: 'माइक बंद है', language: 'भाषा',
      noVoice: 'इस ब्राउज़र में हिंदी आवाज़ नहीं है, इसलिए जवाब सिर्फ लिखकर दिखेंगे। Chrome या Edge में हिंदी आवाज़ मिलती है।',
      examples: ['“कल सुबह 10 बजे मीटिंग का टास्क जोड़ो”', '“दूध लेने का टास्क जोड़ो विवरण दो पैकेट”', '“मेरे सारे टास्क दिखाओ” · “क्या बाकी है?”',
        '“मीटिंग वाला टास्क ढूंढो” · “सर्च हटाओ”', '“मीटिंग वाले टास्क को 11 बजे कर दो” · “मीटिंग का नाम टीम मीटिंग कर दो”',
        '“मीटिंग वाला टास्क पूरा हो गया” · “इसे पेंडिंग करो”', '“मीटिंग वाला टास्क हटाओ” → “हां”', '“इंग्लिश” · “गुजराती” — भाषा बदलें', '“मदद” · “सुनना बंद करो”']
    },
    gu: {
      assistant: 'સહાયક', youSaid: 'તમે કહ્યું', heardPlaceholder: 'તમારા શબ્દો અહીં દેખાશે.',
      reply: 'સહાયક', greeting: 'નમસ્તે! માઈક અથવા સ્પેસ બાર દબાવો અને બોલો, જેમ કે “આવતીકાલે દૂધ લેવાનું ટાસ્ક ઉમેરો.”',
      thingsToSay: 'તમે શું બોલી શકો', recent: 'તાજેતરના', noCommands: 'હજી સુધી કોઈ કમાન્ડ નથી.', myTasks: 'મારા ટાસ્ક',
      pending: 'બાકી', completed: 'પૂરા થયેલા', missed: 'ચૂકી ગયા', missedEmpty: 'કંઈ ચૂક્યું નથી.', missedNoMatch: 'કોઈ ચૂકેલું ટાસ્ક મળ્યું નથી.', filterMissed: 'ચૂકેલા',
      row_missed: 'ચૂક્યા', badge_missed: 'ચૂકી ગયા', badge_late: 'મોડું', badge_doneLate: 'મોડું પૂરું',
      missedDays: function (p) { return p.n + ' દિવસ'; }, dueToday: 'આજના', overdue: 'મોડું થયું',
      keys: 'સાંભળવાનું શરૂ કે બંધ કરવા <kbd>Space</kbd> દબાવો · અવાજમાં બોલતી વખતે <b>દબાવી રાખો</b>', bgIgnored: '(પાછળનો અવાજ છોડી દીધો)',
      pendingEmpty: 'કોઈ ટાસ્ક બાકી નથી. બોલો “… નું ટાસ્ક ઉમેરો”', doneEmpty: 'હજી કંઈ પૂરું થયું નથી.',
      pendingNoMatch: 'કોઈ બાકી ટાસ્ક મળ્યું નહીં.', doneNoMatch: 'કોઈ પૂરું થયેલું ટાસ્ક મળ્યું નહીં.',
      searchShowing: function (p) { return '“' + p.q + '” ના ' + p.n + ' પરિણામ દેખાય છે. બધા ટાસ્ક જોવા “સર્ચ હટાવો” બોલો.'; },
      filterShowing: function (p) { return 'ફક્ત ' + p.f + ' ટાસ્ક દેખાય છે. બધું જોવા “બધા ટાસ્ક બતાવો” બોલો.'; },
      filterPending: 'બાકી', filterCompleted: 'પૂરા થયેલા',
      overdueTag: 'મોડું થયું', created: 'બનાવ્યું', updated: 'બદલ્યું', done: 'પૂરું',
      repeat_daily: 'દરરોજ', repeat_weekdays: 'સોમ–શુક્ર', repeat_weekly: 'દર અઠવાડિયે', repeat_monthly: 'દર મહિને', until: 'સુધી', off: 'રજા',
      row_when: 'ક્યારે', row_nextOff: 'આગામી રજા', badge_offToday: 'આજે રજા', badge_offTomorrow: 'કાલે રજા', row_next: 'આગળનું', row_breaks: 'બ્રેક', row_off: 'રજાના દિવસ', row_holidays: 'રજાઓ', row_ends: 'પૂરું', row_goal: 'લક્ષ્ય', row_note: 'નોંધ',
      anyTime: 'ગમે ત્યારે', noDate: 'તારીખ નથી', before: 'પહેલાં', by: 'સુધી', daysLeft: function (p) { return p.n + ' દિવસ બાકી'; },
      badge_repeat: 'નિયમિત', badge_goal: 'લક્ષ્ય', badge_deadline: 'ડેડલાઇન', badge_today: 'આજે', badge_overdue: 'મોડું', badge_once: 'એક વાર',
      grp_late: 'મોડું', grp_today: 'આજે', grp_tomorrow: 'આવતીકાલે', grp_repeat: 'નિયમિત કામ', grp_upcoming: 'પછી', grp_goal: 'લક્ષ્ય', grp_someday: 'તારીખ વગર',
      listening: 'સાંભળે છે…', idle: 'સાંભળતું નથી', speaking: 'બોલે છે…', working: 'કામ ચાલુ છે…', requesting: 'માઈકની પરવાનગી માંગે છે…',
      micBlocked: 'માઈક બંધ છે', language: 'ભાષા',
      noVoice: 'આ બ્રાઉઝરમાં ગુજરાતી અવાજ નથી, તેથી જવાબ ફક્ત લખાણમાં દેખાશે. Microsoft Edge માં ગુજરાતી અવાજ મળે છે.',
      examples: ['“આવતીકાલે સવારે 10 વાગ્યે મીટિંગનું ટાસ્ક ઉમેરો”', '“દૂધ લેવાનું ટાસ્ક ઉમેરો વિગત બે પેકેટ”', '“મારા બધા ટાસ્ક બતાવો” · “શું બાકી છે?”',
        '“મીટિંગ વાળું ટાસ્ક શોધો” · “સર્ચ હટાવો”', '“મીટિંગ વાળા ટાસ્કને 11 વાગ્યે કરી દો” · “મીટિંગનું નામ ટીમ મીટિંગ કરી દો”',
        '“મીટિંગ વાળું ટાસ્ક પૂરું થઈ ગયું” · “આને પેન્ડિંગ કરો”', '“મીટિંગ વાળું ટાસ્ક કાઢી નાખો” → “હા”', '“ઇંગ્લિશ” · “હિન્દી” — ભાષા બદલો', '“મદદ” · “સાંભળવાનું બંધ કરો”']
    }
  };

  // Mix mode: English screen labels, mixed examples
  UI.mix = {};
  Object.keys(UI.en).forEach(function (k) { UI.mix[k] = UI.en[k]; });
  UI.mix.greeting = 'Hi! Press the microphone or the space bar and speak in English, Hindi or Gujarati — or mix them. Try “good morning, kal meeting add karo”.';
  UI.mix.noVoice = 'No Hindi voice is installed in this browser, so Hindi replies are shown as text only.';
  UI.mix.examples = ['“Good morning, kaise ho?” · “Kem cho?”', '“Kal shaam 5 baje meeting add karo”', '“Add a task to buy milk tomorrow”',
    '“Doodh lene ka task add karo” · “Aavtikale doodh levanu task umero”', '“Doodh valu task kadhi nakho” → “Ha”', '“Saare task dikhao” · “Show my tasks”',
    '“Meeting wala task 11 baje kar do”', '“Meeting वाला task complete करो”', '“Meeting wala task delete karo” → “Haan”',
    '“English” · “हिंदी” · “ગુજરાતી” · “Mix mode” — switch language'];

  function ui(lang, key, params) {
    var v = (UI[lang] || UI.en)[key];
    if (v === undefined) v = UI.en[key];
    return typeof v === 'function' ? v(params || {}) : v;
  }

  /* ---------------- how a task repeats ---------------- */

  var EN_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  function enOrd(n) {
    if (n === -1) return 'last';
    var s = ['th', 'st', 'nd', 'rd'], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }
  function joinList(items, and) {
    return items.length <= 1 ? items.join('') : items.slice(0, -1).join(', ') + and + items[items.length - 1];
  }

  /**
   * "every day", "every Monday and Thursday", "every 2nd and 4th Saturday", "every month on the 5th".
   * short = compact form for the dashboard chips ("Mon, Thu", "2nd & 4th Sat").
   */
  function repeatText(task, lang, short) {
    if (!task || !task.repeat) return '';
    var days = task.repeatDays && task.repeatDays.length ? task.repeatDays : (task.due ? [new Date(task.due).getDay()] : []);
    if (lang === 'hi' || lang === 'gu') {
      var hi = lang === 'hi', D = hi ? HI_DAYS : GU_DAYS, and = hi ? ' और ' : ' અને ';
      var every = hi ? 'हर ' : 'દર ', month = hi ? 'हर महीने ' : 'દર મહિને ';
      switch (task.repeat) {
        case 'daily': return hi ? 'हर दिन' : 'દરરોજ';
        case 'weekdays': return hi ? 'सोम–शुक्र' : 'સોમ–શુક્ર';
        case 'weekly': case 'days': return every + joinList(days.map(function (d) { return D[d]; }), and);
        case 'nth': return month + joinList((task.repeatNth || []).map(function (n) { return n === -1 ? (hi ? 'आखिरी' : 'છેલ્લો') : String(n); }), and) + ' ' + D[days[0]];
        case 'monthly': return month + (task.monthDay ? task.monthDay + (hi ? ' तारीख' : ' તારીખે') : '').trim();
        case 'yearly': return hi ? 'हर साल' : 'દર વર્ષે';
        case 'monthdays': return month + joinList((task.repeatDays || []).map(String), and) + (hi ? ' तारीख' : ' તારીખે');
      }
      return '';
    }
    if (task.repeat === 'dates') {
      // "On Dec 7, 9 & 12" (only those days)
      var ds = (task.repeatDays || []).slice().sort().map(function (k) { var p = k.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); });
      if (!ds.length) return '';
      var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      var oneMonth = ds.every(function (d) { return d.getMonth() === ds[0].getMonth(); });
      var parts = oneMonth ? ds.map(function (d, i) { return i ? String(d.getDate()) : MON[d.getMonth()] + ' ' + d.getDate(); })
        : ds.map(function (d) { return MON[d.getMonth()] + ' ' + d.getDate(); });
      if (ds.length > 5) return (short ? 'On ' : 'on ') + ds.length + ' days from ' + MON[ds[0].getMonth()] + ' ' + ds[0].getDate();
      return (short ? 'On ' : 'on ') + joinList(parts, short ? ' & ' : ' and ');
    }
    var name = function (d) { return short ? EN_DAYS[d].slice(0, 3) : EN_DAYS[d]; };
    var andW = short ? ' & ' : ' and ';
    switch (task.repeat) {
      case 'daily': return short ? 'Every day' : 'every day';
      case 'weekdays': return short ? 'Weekdays (Mon–Fri)' : 'every weekday';
      case 'weekly': case 'days': return (short ? 'Every ' : 'every ') + joinList(days.map(name), andW);
      case 'nth': return (short ? 'Every ' : 'every ') + joinList((task.repeatNth || []).map(enOrd), andW) + ' ' + name(days[0]) + (short ? '' : ' of the month');
      case 'monthly': return (short ? 'Every month' : 'every month') + (task.monthDay ? ' on the ' + enOrd(task.monthDay) : '');
      case 'monthdays': return (short ? 'Every month on the ' : 'every month on the ') + joinList((task.repeatDays || []).map(enOrd), andW);
      case 'yearly': return (short ? 'Every year' : 'every year') + (task.due ? ' on ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][new Date(task.due).getMonth()] + ' ' + new Date(task.due).getDate() : '');
    }
    return '';
  }

  return { LANGS: LANGS, t: t, ui: ui, formatDue: formatDue, repeatText: repeatText };
});
