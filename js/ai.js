/*
 * Smart replies and a natural voice through OpenRouter (free models), via the app's own server (/api).
 * - Clear commands ("add milk", "done gym", "yes") stay in the app: instant, and no AI use.
 * - Anything the app doesn't understand goes to the AI, which answers or calls the todo functions
 *   (add_task, complete_task, …). The app runs those functions itself, on the user's list.
 * - If the server has no key, or the free daily limit is used up, everything works as before.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.VT = root.VT || {}; root.VT.ai = api; }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function dayKey(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function hhmm(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }

  function createAi(opts) {
    var store = opts.store, assistant = opts.assistant, storage = opts.storage;
    var LIMIT_KEY = 'voice-todo.ai-limit';
    var on = { ai: false, tts: false };
    var history = [];   // the last few turns, so the AI follows the conversation

    function limited(kind) {
      try { var m = JSON.parse(storage.getItem(LIMIT_KEY) || '{}'); return m[kind] === dayKey(new Date()); } catch (e) { return false; }
    }
    function setLimited(kind) {
      try { var m = JSON.parse(storage.getItem(LIMIT_KEY) || '{}'); m[kind] = dayKey(new Date()); storage.setItem(LIMIT_KEY, JSON.stringify(m)); } catch (e) { /* ignore */ }
    }

    /** Is there a server with a key? Asked once when the app opens. */
    function probe() {
      if (typeof fetch !== 'function' || !/^https?:$/.test(location.protocol)) return Promise.resolve(on);
      return fetch('api/ai', { method: 'GET' })
        .then(function (r) { return r.ok ? r.json() : {}; })
        .then(function (j) { on.ai = !!j.ai; on.tts = !!j.tts; return on; })
        .catch(function () { return on; });
    }

    function aiReady() { return on.ai && !limited('ai'); }
    function voiceReady() { return on.tts && !limited('tts'); }

    /** Send to the AI only what the app itself can't handle. */
    function wants(text) {
      if (!aiReady()) return false;
      return !assistant.understands(text);
    }

    function taskList() {
      return store.all().filter(function (t) { return !t.parentId && !t.draft; }).slice(0, 80).map(function (t) {
        var o = { id: t.id, title: t.title };
        if (t.due) { var d = new Date(t.due); o.date = dayKey(d); if (t.dueHasTime) o.time = hhmm(d); }
        if (t.dueEnd) o.end = hhmm(new Date(t.dueEnd));
        if (t.repeat) o.repeat = t.repeat;
        o.status = t.completed ? 'done' : t.missed ? 'missed' : t.loginAt ? 'started' : 'open';
        if (t.repeat && t.lastDoneAt && dayKey(new Date(t.lastDoneAt)) === dayKey(new Date())) o.status = 'done today';
        return o;
      });
    }

    function nowText() {
      var d = new Date();
      return d.toLocaleDateString('en-US', { weekday: 'long' }) + ' ' + dayKey(d) + ' ' + hhmm(d);
    }

    /** The todo functions the AI can call. Each returns the app's own reply. */
    function runCall(c) {
      var a = c.args || {}, today = dayKey(new Date());
      var task = a.task_id ? store.get(String(a.task_id)) : null;
      var needsTask = c.name !== 'add_task' && c.name !== 'undo_last';
      if (needsTask && !task) return { say: "I couldn't find that task.", kind: 'error' };
      var repeat = a.repeat && a.repeat !== 'none' ? a.repeat : (a.repeat === 'none' ? 'none' : undefined);
      switch (c.name) {
        case 'add_task': {
          var title = String(a.title || '').trim();
          if (!title) return { say: 'What should I call the task?', kind: 'clarify' };
          var patch = { title: title, description: a.notes || '', date: a.date || today };
          if (a.time) patch.time = a.time;
          if (a.time && a.end_time) patch.end = a.end_time;
          if (repeat && repeat !== 'none') patch.repeat = repeat;
          return assistant.manual({ type: 'add', patch: patch });
        }
        case 'update_task': {
          var due = task.due ? new Date(task.due) : null;
          var p = { title: a.title || task.title, description: task.description || '' };
          p.date = a.date || (due ? dayKey(due) : (a.time ? today : undefined));
          p.time = a.time || (due && task.dueHasTime ? hhmm(due) : undefined);
          if (a.end_time) p.end = a.end_time;
          else if (task.dueEnd && due && task.dueHasTime) {
            if (a.time) {   // moved: keep the same length
              var len = new Date(task.dueEnd) - due, t2 = a.time.split(':').map(Number);
              var s = new Date(due); s.setHours(t2[0], t2[1] || 0, 0, 0);
              p.end = hhmm(new Date(s.getTime() + len));
            } else p.end = hhmm(new Date(task.dueEnd));
          }
          if (repeat) p.repeat = repeat;
          return assistant.manual({ type: 'edit', id: task.id, patch: p });
        }
        case 'complete_task':
          if (task.completed) return { say: '"' + task.title + '" is already done.' };
          return assistant.manual({ type: 'done', id: task.id });
        case 'reopen_task':
          if (!task.completed) return { say: '"' + task.title + '" isn\'t marked done.' };
          return assistant.manual({ type: 'toggle', id: task.id });
        case 'delete_task': return assistant.manual({ type: 'delete', id: task.id });
        case 'mark_missed': return assistant.manual({ type: 'miss', id: task.id });
        case 'start_task': return assistant.manual({ type: 'login', id: task.id });
        case 'end_task': return assistant.manual({ type: 'logout', id: task.id });
        case 'add_extra_days': return assistant.manual({ type: 'extend', id: task.id, days: Math.max(1, Math.min(60, Number(a.days) || 1)) });
        case 'undo_last': return assistant.handle('undo');
        default: return null;
      }
    }

    /**
     * Ask the AI. Resolves to { say, kind, changedId, highlightIds, model, calls } or null
     * (no answer: the app then handles the words itself, as before).
     */
    function ask(text) {
      return fetch('api/ai', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text, history: history, now: nowText(), tasks: taskList() })
      }).then(function (r) {
        if (r.status === 429) { setLimited('ai'); return null; }
        return r.ok ? r.json() : null;
      }).then(function (j) {
        if (!j) return null;
        var says = [], kind = 'info', changedId = null, ids = [];
        (j.calls || []).forEach(function (c) {
          var res = runCall(c);
          if (!res) return;
          if (res.say) says.push(res.say);
          if (res.kind === 'success') kind = 'success';
          else if (res.kind && kind !== 'success') kind = res.kind;
          if (res.changedId) { changedId = res.changedId; ids.push(res.changedId); }
        });
        // after a change, the app's own words are exact; with no change, the AI's words
        var say = says.length ? says.join(' ') : (j.say || '');
        if (!say) return null;
        history = history.concat([{ role: 'user', content: text }, { role: 'assistant', content: say }]).slice(-8);
        return { say: say, kind: kind, changedId: changedId, highlightIds: ids, model: j.model || '', calls: (j.calls || []).map(function (c) { return c.name; }) };
      }).catch(function () { return null; });
    }

    /** A natural voice for a reply: resolves to an audio Blob, or null (use the browser's voice). */
    function voice(text) {
      if (!voiceReady() || !text) return Promise.resolve(null);
      return fetch('api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: text }) })
        .then(function (r) {
          if (r.status === 429) { setLimited('tts'); return null; }
          if (!r.ok || !/^audio\//.test(r.headers.get('content-type') || '')) return null;
          return r.blob();
        }).catch(function () { return null; });
    }

    /** "the app said it" — keeps the AI in the loop for replies the app made itself */
    function note(userText, say) {
      if (!on.ai) return;
      history = history.concat([{ role: 'user', content: userText }, { role: 'assistant', content: say }]).slice(-8);
    }

    return { probe: probe, wants: wants, ask: ask, voice: voice, voiceReady: voiceReady, aiReady: aiReady, note: note, runCall: runCall };
  }

  return { createAi: createAi };
});
