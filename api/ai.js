// POST /api/ai  { text, history, now, tasks } → { say, calls: [{ name, args }], model }
// GET  /api/ai  → { ai: true|false, tts: true|false }   (is a key set?)
// The AI decides; the app runs the todo functions (tools) itself, on the user's own list.
'use strict';
const { BASE, CHAT_MODELS, TTS_MODELS, key, readBody, sendJson, orHeaders } = require('./_lib');

const DATE = { type: 'string', description: 'Day as YYYY-MM-DD (local). Leave out for today.' };
const TIME = { type: 'string', description: 'Start time, 24-hour HH:MM (local).' };
const ID = { type: 'string', description: 'The task id from the task list.' };

function tool(name, description, properties, required) {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required: required || [] } } };
}

const TOOLS = [
  tool('add_task', 'Add a new task to the list.', {
    title: { type: 'string', description: 'Short task name, e.g. "Gym" or "Call mom".' },
    date: DATE, time: TIME,
    end_time: { type: 'string', description: 'End time HH:MM, only for a time range like 10 AM to 7 PM.' },
    repeat: { type: 'string', enum: ['none', 'daily', 'weekdays', 'weekly', 'monthly'], description: 'How often it repeats.' },
    notes: { type: 'string', description: 'Extra details, if any.' }
  }, ['title']),
  tool('update_task', 'Change a task: rename it, or move its day or time. Only send what changes.', {
    task_id: ID, title: { type: 'string' }, date: DATE, time: TIME,
    end_time: { type: 'string', description: 'End time HH:MM.' },
    repeat: { type: 'string', enum: ['none', 'daily', 'weekdays', 'weekly', 'monthly'] }
  }, ['task_id']),
  tool('complete_task', 'Mark a task as done.', { task_id: ID }, ['task_id']),
  tool('reopen_task', 'Mark a done task as not done.', { task_id: ID }, ['task_id']),
  tool('delete_task', 'Delete a task.', { task_id: ID }, ['task_id']),
  tool('mark_missed', 'Mark a task as missed (the user cannot or did not do it).', { task_id: ID }, ['task_id']),
  tool('start_task', 'Start a task that has a start and end time (e.g. work 10 AM to 7 PM).', { task_id: ID }, ['task_id']),
  tool('end_task', 'End a started timed task early.', { task_id: ID }, ['task_id']),
  tool('add_extra_days', 'Give a multi-day goal extra days to finish.', {
    task_id: ID, days: { type: 'integer', minimum: 1, maximum: 60 }
  }, ['task_id', 'days']),
  tool('undo_last', 'Undo the last change.', {})
];

function systemPrompt(now, tasks) {
  return [
    'You are the friendly voice assistant inside a to-do app. Your reply is spoken aloud.',
    'Talk like a warm, natural person: short (one or two sentences), plain English, no lists, no markdown, no emoji.',
    'To change the list, call the functions. Never say a task was added, changed or deleted unless you call the function for it.',
    'Use the task ids from the list below. If the task is unclear, ask a short question instead of guessing.',
    'If no day is given, use today. Times are local, 24-hour HH:MM. Dates are YYYY-MM-DD.',
    'For questions about the tasks (what is today, what is next, how am I doing), answer from the list without calling functions.',
    'Now: ' + now + '.',
    'Tasks (JSON): ' + JSON.stringify(tasks || [])
  ].join('\n');
}

module.exports = async function handler(req, res) {
  if (req.method === 'GET') return sendJson(res, 200, { ai: !!key(), tts: !!key() && TTS_MODELS.length > 0 });
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'method' });
  if (!key()) return sendJson(res, 503, { error: 'no-key' });

  const body = await readBody(req);
  const text = String(body.text || '').slice(0, 500);
  if (!text.trim()) return sendJson(res, 400, { error: 'empty' });
  const history = Array.isArray(body.history) ? body.history.slice(-8) : [];
  const tasks = Array.isArray(body.tasks) ? body.tasks.slice(0, 80) : [];

  const messages = [{ role: 'system', content: systemPrompt(String(body.now || new Date().toString()).slice(0, 80), tasks) }];
  history.forEach((m) => {
    if (m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string') messages.push({ role: m.role, content: m.content.slice(0, 500) });
  });
  messages.push({ role: 'user', content: text });

  // try the models in order: a busy, slow or empty one is skipped quickly
  let limited = false, lastError = 'upstream';
  for (const model of CHAT_MODELS) {
    const payload = { model, messages, tools: TOOLS, tool_choice: 'auto', temperature: 0.4, max_tokens: 400 };
    let r;
    try {
      r = await fetch(BASE + '/chat/completions', { method: 'POST', headers: orHeaders(), body: JSON.stringify(payload), signal: AbortSignal.timeout(12000) });
    } catch (e) { lastError = 'network'; continue; }
    if (r.status === 429) {
      // the free daily limit is used up (every model) → stop; only this model busy → the next one
      const why = await r.text().catch(() => '');
      if (/per[- ]?day|daily/i.test(why)) { limited = true; break; }
      lastError = 'busy'; continue;
    }
    if (!r.ok) { lastError = 'upstream'; continue; }
    let data;
    try { data = await r.json(); } catch (e) { continue; }
    const msg = data && data.choices && data.choices[0] && data.choices[0].message || {};
    const calls = (msg.tool_calls || []).map((c) => {
      let args = {};
      try { args = JSON.parse(c.function && c.function.arguments || '{}'); } catch (e) { args = {}; }
      return { name: c.function && c.function.name, args };
    }).filter((c) => TOOLS.some((t) => t.function.name === c.name));
    const say = typeof msg.content === 'string' ? msg.content.replace(/[*_#`]/g, '').trim() : '';
    if (!calls.length && !say) { lastError = 'empty'; continue; }   // said nothing: ask the next model
    return sendJson(res, 200, { say, calls, model: data.model || model });
  }
  // 429 = the free limit for today (the app stops asking until tomorrow); 503 = not now (asks again next time)
  return limited ? sendJson(res, 429, { error: 'limit' }) : sendJson(res, 503, { error: lastError });
};
