// POST /api/tts  { text } → audio/mpeg (a natural voice from OpenRouter's free speech models)
// If every voice model fails, it answers with an error and the app uses the browser's own voice.
'use strict';
const { BASE, TTS_MODELS, TTS_VOICE, key, readBody, sendJson, orHeaders } = require('./_lib');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'method' });
  if (!key()) return sendJson(res, 503, { error: 'no-key' });
  const body = await readBody(req);
  const text = String(body.text || '').trim().slice(0, 600);
  if (!text) return sendJson(res, 400, { error: 'empty' });

  let limited = false;
  // each model with the fixed Indian English voice; never without it (a random voice sounds wrong)
  for (const model of TTS_MODELS) {
    const payload = { model, input: text, response_format: 'mp3', voice: TTS_VOICE };
    try {
      const r = await fetch(BASE + '/audio/speech', { method: 'POST', headers: orHeaders(), body: JSON.stringify(payload) });
      if (r.status === 429) { if (/per[- ]?day|daily/i.test(await r.text().catch(() => ''))) limited = true; continue; }   // busy: try the next model
      const type = r.headers.get('content-type') || '';
      if (!r.ok || !/^audio\//.test(type)) continue;
      const audio = Buffer.from(await r.arrayBuffer());
      if (!audio.length) continue;
      res.statusCode = 200;
      res.setHeader('Content-Type', type);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Voice-Model', model);
      res.setHeader('X-Voice-Id', TTS_VOICE);
      return res.end(audio);
    } catch (e) { /* try the next model */ }
  }
  return sendJson(res, limited ? 429 : 502, { error: limited ? 'limit' : 'upstream' });
};
