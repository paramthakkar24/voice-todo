/*
 * store.js — task persistence (localStorage in the browser, any Storage-like object in tests).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.VT = root.VT || {}).store = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var KEY = 'voice-todo.tasks.v1';

  function newId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function isTask(t) {
    return t && typeof t.id === 'string' && typeof t.title === 'string';
  }

  /** Which section of the dashboard a task belongs to: 'today' | 'repeat' | 'upcoming' | 'goal' | 'someday' | 'done'. */
  /**
   * Where a task sits in the to-do timeline, by its next time (routines included):
   * 'late' (its time has passed, not done yet) | 'today' | 'tomorrow' | 'upcoming' | 'goal' | 'someday' | 'missed' | 'done'.
   */
  function groupOf(t, now) {
    if (t.completed) return 'done';
    if (t.missed) return 'missed';
    if (t.goal && !t.repeat) return 'goal';
    if (!t.due) return 'someday';
    now = new Date(now);
    var due = new Date(t.due), day0 = new Date(now); day0.setHours(0, 0, 0, 0);
    // late once it is over: the end of a "10 to 7" task, 30 minutes after a task at a time, or the day after a date
    var over = t.dueHasTime ? (t.dueEnd ? new Date(t.dueEnd) : new Date(due.getTime() + 30 * 60000)) < now : due < day0;
    if (over) return 'late';
    var end = new Date(day0); end.setDate(end.getDate() + 1);
    if (due < end) return 'today';
    end.setDate(end.getDate() + 1);
    return due < end ? 'tomorrow' : 'upcoming';
  }

  function timeKey(t) {
    var d = new Date(t.due);
    if (!t.dueHasTime) d.setHours(23, 59, 0, 0);
    return d.getTime();
  }

  function createStore(storage, key) {
    key = key || KEY;
    var tasks = load();
    var persistent = !!storage;

    function load() {
      try {
        var raw = storage && storage.getItem(key);
        var arr = raw ? JSON.parse(raw) : [];
        // a draft is a task still being set up by voice; a refresh mid-setup drops it
        return Array.isArray(arr) ? arr.filter(function (t) { return isTask(t) && !t.draft; }) : [];
      } catch (e) { return []; }
    }

    function save() {
      if (!storage) return false;
      try { storage.setItem(key, JSON.stringify(tasks)); return true; } catch (e) { persistent = false; return false; }
    }

    function stamp(now) { return (now || new Date()).toISOString(); }

    return {
      groupOf: groupOf,
      isPersistent: function () { return persistent; },
      reload: function () { tasks = load(); },
      /** A copy of everything (for "undo"), and putting a copy back. */
      snapshot: function () { return JSON.stringify(tasks); },
      restore: function (json) { try { tasks = JSON.parse(json); save(); return true; } catch (e) { return false; } },
      // drafts (tasks still being set up) are not part of the list yet
      all: function () { return tasks.filter(function (t) { return !t.draft; }); },
      get: function (id) { return tasks.find(function (t) { return t.id === id; }) || null; },

      add: function (data, now) {
        var ts = stamp(now);
        var task = {
          id: newId(),
          title: data.title,
          description: data.description || '',
          due: data.due || null,
          dueHasTime: !!data.dueHasTime,
          dueEnd: data.dueEnd || null,            // end of a time range ("10 AM to 7 PM"), ISO
          repeat: data.repeat || null,            // 'daily' | 'weekdays' | 'weekly' | 'days' | 'monthly'
          repeatDays: data.repeatDays || null,    // for 'days'/'nth': weekday numbers, e.g. [0, 1] = Sunday and Monday
          repeatNth: data.repeatNth || null,      // for 'nth': which ones in the month, e.g. [2, 4] = 2nd and 4th; -1 = last
          monthDay: data.monthDay || null,        // for 'monthly': day of the month, e.g. 5
          repeatUntil: data.repeatUntil || null,  // ISO date of the last day, or null for no end
          skipDates: data.skipDates || [],        // holidays: days this repeating task is off ("2026-12-25")
          offDays: data.offDays || [],            // regular days off: weekday numbers ("Sunday off" = [0])
          offNth: data.offNth || [],              // regular days off in the month: [{ n: [2, 4], wd: 6 }] = 2nd & 4th Saturday
          parentId: data.parentId || null,        // breaks added for a work task
          goal: data.goal || null,
          noRemind: !!data.noRemind,
          ampmGuess: !!data.ampmGuess,
          dayGuess: !!data.dayGuess,              // "at 7" with no day: the day was picked by the clock            // "at 7" with no AM/PM: the hour was picked by the clock              // "don't remind me about gym"                // "2 months": a goal to reach by the due date
          deadline: data.deadline || null,        // 'before' | 'by': "pay bill before Monday" (due by that day)
          draft: !!data.draft,                    // true while the assistant is still asking about it
          completed: false,
          completedAt: null,
          createdAt: ts,
          updatedAt: ts
        };
        tasks.push(task);
        save();
        return task;
      },

      update: function (id, patch, now) {
        var task = this.get(id);
        if (!task) return null;
        Object.keys(patch).forEach(function (k) { task[k] = patch[k]; });
        if ('completed' in patch) task.completedAt = patch.completed ? stamp(now) : null;
        task.updatedAt = stamp(now);
        save();
        return task;
      },

      /** Turns a draft (and its breaks) into a real task. */
      finalize: function (id, now) {
        var ts = stamp(now);
        tasks.forEach(function (t) { if ((t.id === id || t.parentId === id) && t.draft) { t.draft = false; t.updatedAt = ts; } });
        save();
        return this.get(id);
      },

      /** Breaks made for a task (including ones still being set up). */
      childrenOf: function (id) { return tasks.filter(function (t) { return t.parentId === id; }); },

      /** Throws away a draft and the breaks made for it. */
      discard: function (id) {
        tasks = tasks.filter(function (t) { return !(t.id === id || (t.parentId === id && t.draft)); });
        save();
      },

      remove: function (id) {
        var before = tasks.length;
        // a task's breaks go with it
        tasks = tasks.filter(function (t) { return t.id !== id && t.parentId !== id; });
        save();
        return tasks.length !== before;
      },

      /** Display order shared by the dashboard numbering and voice ("task number 2"). */
      // the numbered list: breaks are shown inside their task's card, so they don't get their own number
      // Pending tasks are grouped: today (and overdue), routines, upcoming, goals, no date.
      ordered: function (now) {
        now = now || new Date();
        var top = tasks.filter(function (t) {
          return !t.draft && !(t.parentId && tasks.some(function (p) { return p.id === t.parentId; }));
        });
        var rank = { late: 0, today: 1, tomorrow: 2, upcoming: 3, goal: 4, someday: 5 };
        var missed = top.filter(function (t) { return !t.completed && t.missed; }).sort(function (a, b) { return (b.missedAt || '') < (a.missedAt || '') ? -1 : 1; });
        var pending = top.filter(function (t) { return !t.completed && !t.missed; }).sort(function (a, b) {
          var ga = rank[groupOf(a, now)], gb = rank[groupOf(b, now)];
          if (ga !== gb) return ga - gb;
          // by time; a task with only a date comes after that day's timed tasks
          if (a.due && b.due) { var ka = timeKey(a), kb = timeKey(b); return ka < kb ? -1 : ka > kb ? 1 : 0; }
          if (a.due) return -1;
          if (b.due) return 1;
          return a.createdAt < b.createdAt ? -1 : 1;
        });
        var done = top.filter(function (t) { return t.completed; }).sort(function (a, b) {
          return (b.completedAt || '') < (a.completedAt || '') ? -1 : 1;
        });
        return pending.concat(missed, done);
      }
    };
  }

  return { createStore: createStore, KEY: KEY };
});
