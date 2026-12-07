// Shared helpers for the /api routes (files starting with "_" are not routes on Vercel).
// The OpenRouter key lives only on the server: Vercel → Settings → Environment Variables → OPENROUTER_API_KEY.
'use strict';

const BASE = (process.env.OPENROUTER_BASE || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');

function list(v, fallback) {
  return String(v || fallback).split(',').map((s) => s.trim()).filter(Boolean);
}

/** Free by default. Change in Vercel settings without touching the code. */
// Free models that call the todo functions correctly (tested), best first; openrouter/free picks any free one last.
const CHAT_MODELS = list(process.env.OPENROUTER_MODELS, 'nvidia/nemotron-3.5-super-vl:free,nvidia/nemotron-3-ultra-550b-a55b:free,openrouter/free');
// free voices on OpenRouter, best first
const TTS_MODELS = list(process.env.OPENROUTER_TTS_MODELS, 'fish-audio/s3-pro:free,fish-audio/s2.1-pro-free:free');
// one fixed voice from Fish Audio's library: "Indian Lady Voice" (fish.audio/m/b1a1d760d9604bdb957a56eec3460f1b)
const TTS_VOICE = process.env.OPENROUTER_TTS_VOICE || 'b1a1d760d9604bdb957a56eec3460f1b';

function key() { return process.env.OPENROUTER_API_KEY || ''; }

function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') { try { return Promise.resolve(JSON.parse(req.body)); } catch (e) { return Promise.resolve({}); } }
    if (Buffer.isBuffer(req.body)) { try { return Promise.resolve(JSON.parse(req.body.toString('utf8'))); } catch (e) { return Promise.resolve({}); } }
    return Promise.resolve(req.body);
  }
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 200000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch (e) { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

function sendJson(res, status, obj) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}

function orHeaders() {
  return {
    Authorization: 'Bearer ' + key(),
    'Content-Type': 'application/json',
    'X-Title': 'Voice Todo'
  };
}

module.exports = { BASE, CHAT_MODELS, TTS_MODELS, TTS_VOICE, key, readBody, sendJson, orHeaders };
