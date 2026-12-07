/*
 * app.js — browser glue: speech recognition, speech synthesis, microphone
 * permission handling, keyboard start/stop and dashboard rendering.
 * All todo operations go through the voice assistant; there is no text input.
 */
(function () {
  'use strict';

  var VT = window.VT;
  var nlu = VT.nlu;
  var $ = function (id) { return document.getElementById(id); };

  /* ---------- storage ---------- */
  var storage = null;
  try {
    storage = window.localStorage;
    storage.setItem('__vt_probe', '1');
    storage.removeItem('__vt_probe');
  } catch (e) { storage = null; }

  var store = VT.store.createStore(storage);

  /* ---------- language ---------- */
  var LANG_KEY = 'voice-todo.lang';
  var LANGS = VT.i18n.LANGS;
  var savedLang = null;
  try { savedLang = storage && storage.getItem(LANG_KEY); } catch (e) { savedLang = null; }
  // memory: remembers the task you last talked about ("this task"), even after a refresh
  // (VT_SETTINGS is only used by automated browser tests to make replies predictable)
  var settings = window.VT_SETTINGS || {};
  var assistant = VT.assistant.createAssistant({
    store: store, lang: LANGS[savedLang] ? savedLang : 'en', memory: storage,
    vary: settings.vary !== false, askSchedule: settings.askSchedule !== false
  });
  // smart replies + a natural voice (OpenRouter, through the app's /api); off when the server has no key
  var ai = VT.ai.createAi({ store: store, assistant: assistant, storage: storage });
  if (!settings.noAi) ai.probe();
  var aiBusy = false;
  function lang() { return assistant.getLang(); }
  function L(key, params) { return VT.i18n.ui(lang(), key, params); }
  // English uses the Indian-English model (en-IN): it is trained on Indian accents
  function recognitionLang() { return LANGS[lang()].speech; }

  /* ---------- capabilities ---------- */
  var SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  var synth = 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance === 'function' ? window.speechSynthesis : null;

  var ui = {
    mic: $('mic'), status: $('status'), statusText: $('status-text'), banner: $('banner'),
    heard: $('heard'), reply: $('reply'), replyBubble: $('reply-bubble'), log: $('log'), wave: $('wave'),
    pendingList: $('pending-list'), doneList: $('done-list'), pendingEmpty: $('pending-empty'), doneEmpty: $('done-empty'),
    pendingCol: $('pending-col'), doneCol: $('done-col'), pendingCount: $('pending-count'), doneCount: $('done-count'),
    missedCol: $('missed-col'), missedList: $('missed-list'), missedEmpty: $('missed-empty'), missedCount: $('missed-count'), statMissed: $('stat-missed'),
    tabs: Array.prototype.slice.call(document.querySelectorAll('.tab')),
    searchBanner: $('search-banner'), searchText: $('search-text'), voiceNote: $('voice-note'), examples: $('examples'),
    statPending: $('stat-pending'), statToday: $('stat-today'), statOverdue: $('stat-overdue'), statDone: $('stat-done')
  };

  var recognition = null;
  var wantListening = false;   // user has the mic switched on
  var recognizing = false;     // the recognition engine is currently running
  var speaking = false;
  var restartTimer = null;
  var errorStreak = 0;
  var micStream = null, audioCtx = null, analyser = null, waveData = null;
  var lastKeyToggle = 0;
  var lastResult = { changedId: null, highlightIds: [] };

  /* ---------- status & messages ---------- */

  var STATUS_KEY = { listening: 'listening', idle: 'idle', speaking: 'speaking' };
  function setStatus(state, text, reason) {
    ui.status.dataset.state = state;
    ui.status.dataset.reason = reason || '';
    ui.statusText.textContent = text || L(STATUS_KEY[state] || 'idle');
  }
  var hasReplied = false;

  function updateMicButton() {
    ui.mic.setAttribute('aria-pressed', String(wantListening));
    ui.mic.setAttribute('aria-label', wantListening ? 'Stop listening' : 'Start listening');
    ui.mic.classList.toggle('listening', wantListening && recognizing && !speaking);
    setBarPlaceholder();
  }
  // voice and typing share one box: while listening it says so, and shows the words as they come in
  var DEFAULT_PLACEHOLDER = 'Add a to-do…';
  var liveWords = '';
  setTimeout(setBarPlaceholder, 0);
  function setBarPlaceholder() {
    var box = document.getElementById('type-box'), bar = ui.mic.closest('.assistant');
    if (!box || !bar) return;
    bar.classList.toggle('is-listening', !!wantListening);
    bar.classList.toggle('is-hearing', !!(wantListening && liveWords));
    box.placeholder = wantListening ? (liveWords || (speaking ? 'Speaking… just talk to interrupt' : 'Listening… speak now')) : DEFAULT_PLACEHOLDER;
  }

  function showBanner(html, isError) {
    ui.banner.innerHTML = html;
    ui.banner.classList.toggle('error', !!isError);
    ui.banner.hidden = false;
  }
  function hideBanner() { ui.banner.hidden = true; }

  function showHeard(text, interim) {
    // a new sentence: the last turn moves up into the conversation
    if (!liveMoved && turns.length) { renderLog(true); liveMoved = true; }
    if (heardMsg) heardMsg.hidden = false;
    ui.replyBubble.classList.add('thinking');
    chatStarted(); scrollChat();
    ui.heard.textContent = text;
    ui.heard.classList.toggle('interim', !!interim);
    ui.heard.classList.remove('placeholder');
    // words still coming in show inside the input; once final they move to the small "You said" line
    liveWords = interim && text !== '…' ? text : '';
    setBarPlaceholder();
  }

  /** Nothing to show after all (it was its own voice): back to the last reply. */
  function clearHeard() {
    if (heardMsg) heardMsg.hidden = true;
    ui.replyBubble.classList.remove('thinking');
    ui.heard.textContent = '';
    liveWords = '';
    setBarPlaceholder();
  }
  function showReply(text, kind) {
    hasReplied = true;
    ui.reply.textContent = text;
    var sr = document.getElementById('simple-reply');
    if (sr) { sr.textContent = text; sr.dataset.kind = kind || 'info'; }
    var tgl = document.getElementById('assist-toggle');
    if (tgl && !document.body.classList.contains('assist-open')) tgl.classList.add('has-new');
    ui.replyBubble.dataset.kind = kind || 'info';
    ui.replyBubble.classList.remove('thinking');
    if (heardMsg && ui.heard.classList.contains('placeholder')) heardMsg.hidden = true;   // nothing said yet
    chatStarted(); scrollChat();
  }

  /* ---------- the chat ----------
   * Older turns are bubbles in #log (oldest first). The newest turn stays in the "live" pair
   * (#heard + #reply) at the bottom, shown bigger. When you start a new sentence, the live pair
   * moves up into the log and the new words take its place. */
  var turns = [], liveMoved = false;

  /*
   * Hidden history, to improve the app and find bugs: every chat turn (what was said, what was understood, the reply),
   * what the speech recogniser really sent, buttons pressed, reminders and errors. Saved in this browser only
   * (the last 1000 entries), never shown in the app and never sent anywhere.
   * Download: Ctrl + Alt + H, or VT_history.download() in the browser console.
   */
  var HIST_KEY = 'voice-todo.history', HIST_MAX = 1000, histBuf = null, histTimer = null, lastInterimLogged = '';
  function histAll() {
    if (!histBuf) { try { histBuf = JSON.parse(localStorage.getItem(HIST_KEY) || '[]'); } catch (e) { histBuf = []; } if (!Array.isArray(histBuf)) histBuf = []; }
    return histBuf;
  }
  function logHist(kind, data) {
    try {
      var h = histAll();
      var e = { at: new Date().toISOString(), kind: kind };
      if (data) Object.keys(data).forEach(function (k) { if (data[k] !== undefined && data[k] !== '') e[k] = data[k]; });
      h.push(e);
      if (h.length > HIST_MAX) h.splice(0, h.length - HIST_MAX);
      clearTimeout(histTimer);
      histTimer = setTimeout(function () {
        try { localStorage.setItem(HIST_KEY, JSON.stringify(h)); }
        catch (err) { h.splice(0, Math.floor(h.length / 2)); try { localStorage.setItem(HIST_KEY, JSON.stringify(h)); } catch (e2) { /* storage full */ } }
      }, 250);
    } catch (e) { /* history must never break the app */ }
  }
  window.VT_history = {
    all: function () { return histAll().slice(); },
    clear: function () { histBuf = []; try { localStorage.removeItem(HIST_KEY); } catch (e) { /* ignore */ } },
    download: function () {
      var blob = new Blob([JSON.stringify({ app: 'Voice Todo', saved: new Date().toISOString(), userAgent: navigator.userAgent, entries: histAll() }, null, 2)], { type: 'application/json' });
      var a = document.createElement('a'); a.href = URL.createObjectURL(blob);
      a.download = 'voice-todo-history-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    }
  };
  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey && e.altKey && (e.key === 'h' || e.key === 'H')) { e.preventDefault(); window.VT_history.download(); }
  });
  window.addEventListener('error', function (e) { logHist('error', { message: e.message, where: (e.filename || '').split('/').pop() + ':' + e.lineno }); });
  var inputSource = 'voice';
  var thread = $('chat-thread'), heardMsg = $('heard-msg');
  function bubble(cls, text, tag) {
    var li = document.createElement('li'); li.className = 'msg ' + cls;
    if (cls === 'bot') { var av = document.createElement('span'); av.className = 'bot-avatar'; av.setAttribute('aria-hidden', 'true'); av.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/></svg>'; li.appendChild(av); }
    var p = document.createElement('p'); p.className = 'msg-text'; p.textContent = text;
    if (tag) { var t = document.createElement('span'); t.className = 'msg-tag'; t.textContent = tag; p.insertBefore(t, p.firstChild); }
    li.appendChild(p); return li;
  }
  function renderLog(all) {
    if (!ui.log) return;
    ui.log.innerHTML = '';
    (all ? turns : turns.slice(0, -1)).forEach(function (t) {
      if (t.you && t.you !== '✋') ui.log.appendChild(bubble('me', t.you));
      ui.log.appendChild(bubble('bot', t.bot, !t.you ? '🔔 Reminder' : t.you === '✋' ? '✋ ' + (t.tag || 'By hand') : ''));
    });
  }
  function chatStarted() { if (thread) thread.classList.remove('is-empty'); }
  // the newest message in view: scroll every box that scrolls the chat (it differs between layouts)
  function scrollChat() {
    var go = function () {
      [thread, document.querySelector('.sbottom .sassist'), document.querySelector('.sbottom .sassist-body')].forEach(function (el) {
        if (el && el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight;
      });
    };
    requestAnimationFrame(go); setTimeout(go, 60);
  }
  function addLog(you, bot, tag) {
    turns.push({ you: you, bot: bot, tag: tag });
    if (turns.length > 60) turns.shift();
    liveMoved = false;
    renderLog(false);
    if (heardMsg) heardMsg.hidden = !you || you === '✋';
    ui.replyBubble.dataset.tag = !you ? '🔔 Reminder' : you === '✋' ? '✋ ' + (tag || 'By hand') : '';
    chatStarted(); scrollChat();
    drawSimpleAssist();
  }
  /** The assistant box under the input: what you said, the reply, and the last few messages. */
  function drawSimpleAssist() {
    var box = document.getElementById('sassist'); if (!box) return;
    var last = turns[turns.length - 1];
    box.hidden = false;
    if (!last) {
      document.getElementById('simple-reply').innerHTML = 'Type or say a to-do, like <b>“Gym tomorrow at 7 pm”</b>. I can also find, finish or plan your tasks: <b>“Done gym”</b>, <b>“Plan my day”</b>.';
      document.getElementById('simple-reply').dataset.kind = 'hint';
      document.getElementById('sassist-more').hidden = true;
      return;
    }
    document.getElementById('sassist-you').textContent = !last.you ? '🔔 Reminder' : last.you === '✋' ? '✋ ' + (last.tag || 'By hand') : last.you;
    var log = document.getElementById('sassist-log'); log.innerHTML = '';
    turns.slice(-9, -1).forEach(function (t) {
      var li = document.createElement('li');
      var y = document.createElement('span'); y.className = 'sl-you'; y.textContent = !t.you ? '🔔' : t.you === '✋' ? '✋ ' + (t.tag || 'By hand') : t.you;
      var r = document.createElement('span'); r.className = 'sl-bot'; r.textContent = t.bot;
      li.appendChild(y); li.appendChild(r); log.appendChild(li);
    });
    var more = document.getElementById('sassist-more');
    more.hidden = turns.length < 2;
    more.textContent = (log.hidden ? 'Show' : 'Hide') + ' conversation (' + (Math.min(turns.length, 9) - 1) + ')';
  }

  /* ---------- text to speech ---------- */

  var voices = {}, voicesLoaded = false;
  function pickVoices() {
    if (!synth) return;
    var all = synth.getVoices() || [];
    voicesLoaded = all.length > 0;
    Object.keys(LANGS).forEach(function (l) {
      var re = new RegExp('^' + l + '([-_]|$)', 'i');
      var c = all.filter(function (v) { return re.test(v.lang); });
      var indian = c.filter(function (v) { return /IN$/i.test(v.lang); });
      voices[l] = c.find(function (v) { return /natural|google|online/i.test(v.name) && /IN$/i.test(v.lang); }) ||
        c.find(function (v) { return /natural|google|online/i.test(v.name); }) ||
        indian[0] || c.find(function (v) { return v.default; }) || c[0] || null;
    });
    updateVoiceNote();
  }
  function updateVoiceNote() {
    var missing = synth && voicesLoaded && !voices.en; // replies are always in English
    ui.voiceNote.textContent = missing ? L('noVoice') : '';
    ui.voiceNote.hidden = !missing;
  }
  if (synth) { pickVoices(); if ('onvoiceschanged' in synth) synth.onvoiceschanged = pickVoices; }

  /* ---------- interrupting the assistant ---------- */

  var bargeIn = !(window.VT_SETTINGS && window.VT_SETTINGS.bargeIn === false);
  var sayingText = '', sayingStart = 0, sayingChar = 0;
  function words(s) { return String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean); }
  /** Is this the assistant's own voice coming back through the speakers? (the words it has just said) */
  function isEcho(text) {
    if (!sayingText) return false;
    var heard = words(text);
    if (!heard.length) return true;
    // how far it has got: from word-boundary events, or estimated from time (~15 characters a second)
    var upto = Math.max(sayingChar, Math.round((Date.now() - sayingStart) / 1000 * 15)) + 30;
    var said = words(sayingText.slice(0, upto));
    var recent = said.slice(-Math.max(12, heard.length + 6));
    var hits = heard.filter(function (w) { return recent.indexOf(w) >= 0 || said.indexOf(w) >= 0 && heard.length > 3; }).length;
    return hits / heard.length >= 0.6;
  }
  /*
   * Its own reply coming back after it stopped talking: the recogniser sends its final text a moment
   * after the speakers go quiet, so remember the last reply for a few seconds. A sentence that began
   * while it was talking (or just after) and matches its words is its own voice, not the user.
   */
  var lastSaid = '', lastSaidEnd = 0, utterStart = 0;
  function matchShare(heardWords, saidWords) {
    if (!heardWords.length || !saidWords.length) return 0;
    return heardWords.filter(function (w) { return saidWords.indexOf(w) >= 0; }).length / heardWords.length;
  }
  function isLateEcho(text) {
    if (!lastSaid) return false;
    var heard = words(text), said = words(lastSaid), now = Date.now();
    if (!heard.length) return false;
    var share = matchShare(heard, said);
    var startedWhileTalking = utterStart && (speaking || utterStart <= lastSaidEnd + 400);
    if (startedWhileTalking && now - lastSaidEnd < 8000 && share >= 0.6) return true;
    // a long sentence that repeats the reply almost word for word, just after it
    return now - lastSaidEnd < 5000 && heard.length >= 6 && share >= 0.85;
  }
  /** The user started talking: stop speaking right away and listen. */
  function interruptSpeech() {
    if (!speaking) return;
    sayingText = '';
    if (stopNatural) { stopNatural(); return; }
    if (!synth) return;
    synth.cancel();          // onend/onerror finishes the reply ("done")
  }

  /* "speak slower", "louder", "be quiet": remembered in this browser */
  var VOICE_KEY = 'voice-todo.voice';
  var voicePrefs = { rate: 1.1, volume: 0.85, mute: false };
  try { var vp = JSON.parse(localStorage.getItem(VOICE_KEY) || 'null'); if (vp) voicePrefs = Object.assign(voicePrefs, vp); } catch (e) { /* defaults */ }
  function adjustVoice(v) {
    if (typeof v.rate === 'number') voicePrefs.rate = Math.max(0.7, Math.min(1.5, voicePrefs.rate + v.rate));
    if (typeof v.volume === 'number') voicePrefs.volume = Math.max(0.3, Math.min(1, voicePrefs.volume + v.volume));
    if (typeof v.mute === 'boolean') voicePrefs.mute = v.mute;
    try { localStorage.setItem(VOICE_KEY, JSON.stringify(voicePrefs)); } catch (e) { /* ignore */ }
  }

  /* the natural voice (OpenRouter); the browser's own voice if it isn't there or fails */
  var stopNatural = null, speakToken = 0;
  function speak(text, after, sayLang) {
    if (voicePrefs.mute) { if (after) after(); return; }   // "be quiet": replies on screen only
    var sl = sayLang || 'en';
    speakToken++;
    if (stopNatural) stopNatural(true);
    if (!text || sl !== 'en' || !ai.voiceReady()) return speakSynth(text, after, sl);
    var token = speakToken, finished = false, audio = null, url = null;
    speaking = true;
    if (!bargeIn) pauseRecognition();
    if (synth) synth.cancel();
    sayingText = text; sayingStart = Date.now(); sayingChar = 0;
    lastSaid = text; lastSaidEnd = Date.now() + 60000;
    setStatus('speaking');
    updateMicButton();
    var safety = setTimeout(function () { finish(); }, Math.min(60000, 9000 + text.length * 95));
    function cleanup() {
      clearTimeout(safety);
      if (audio) { try { audio.pause(); } catch (e) { /* ignore */ } audio.onended = audio.onerror = null; }
      if (url) { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } }
      if (stopNatural === stopper) stopNatural = null;
    }
    function finish() {
      if (finished) return;
      finished = true;
      cleanup();
      speaking = false;
      sayingText = '';
      lastSaidEnd = Date.now();
      resumeAfterSpeech();
      if (after) after();
    }
    function fallback() {                    // no natural voice this time: the browser's voice
      if (finished || token !== speakToken) return;
      finished = true; cleanup(); speaking = false;
      speakSynth(text, after, sl);
    }
    function stopper(replaced) { if (replaced) { finished = true; cleanup(); } else finish(); }
    stopNatural = stopper;
    ai.voice(text).then(function (blob) {
      if (finished || token !== speakToken) return;
      if (!blob) return fallback();
      url = URL.createObjectURL(blob);
      audio = new Audio(url);
      audio.volume = voicePrefs.volume;
      audio.playbackRate = Math.max(0.7, Math.min(1.5, voicePrefs.rate / 1.1));   // "speak slower / faster"
      audio.ontimeupdate = function () { if (audio.duration) sayingChar = Math.floor(text.length * audio.currentTime / audio.duration); };
      audio.onended = finish;
      audio.onerror = fallback;
      var pl = audio.play();
      if (pl && pl.catch) pl.catch(fallback);
    });
  }

  function speakSynth(text, after, sayLang) {
    var sl = sayLang || 'en';
    var voice = voices[sl];
    // no voice for this language (e.g. Gujarati in Chrome): reply as text only
    if (!synth || !text || (!voice && voicesLoaded)) { if (after) after(); return; }
    speaking = true;
    // keep listening while talking, so the user can interrupt ("tomorrow" in the middle of a question)
    if (!bargeIn) pauseRecognition();
    synth.cancel();
    sayingText = text; sayingStart = Date.now(); sayingChar = 0;
    lastSaid = text; lastSaidEnd = Date.now() + 60000;   // talking now: "ended" is set when it stops
    var u = new SpeechSynthesisUtterance(text);
    u.onboundary = function (e) { if (typeof e.charIndex === 'number') sayingChar = Math.max(sayingChar, e.charIndex); };
    if (voice) u.voice = voice;
    u.lang = voice ? voice.lang : LANGS[sl].speech;
    u.rate = voicePrefs.rate;       // 1.1 by default: a little quicker, less time talking over the user
    u.volume = voicePrefs.volume;   // 0.85 by default: a little quieter, less echo into the microphone
    var finished = false;
    var safety = setTimeout(done, Math.min(45000, 3000 + text.length * 95));
    function done() {
      if (finished) return;
      finished = true;
      clearTimeout(safety);
      speaking = false;
      sayingText = '';
      lastSaidEnd = Date.now();
      resumeAfterSpeech();
      if (after) after();
    }
    u.onend = done;
    u.onerror = done;
    setStatus('speaking');
    updateMicButton();
    synth.speak(u);
  }

  /* ---------- microphone & permission ---------- */

  var PERMISSION_HELP = 'Click the lock or site-settings icon on the left of the address bar, set <em>Microphone</em> to <em>Allow</em>, then press the microphone button again. ' +
    'Also check that your operating system allows the browser to use the microphone.';

  function permissionDenied() {
    stopListening(true);
    setStatus('error', L('micBlocked'), 'blocked');
    showBanner('<strong>Microphone access was denied.</strong> This app only works by voice, so it needs your microphone. ' + PERMISSION_HELP, true);
    var msg = VT.i18n.t('en', 'micBlocked');
    showReply(msg, 'error');
    speak(msg, function () { setStatus('error', L('micBlocked'), 'blocked'); });
  }

  function micProblem(title, detail) {
    stopListening(true);
    setStatus('error', title);
    showBanner('<strong>' + title + '.</strong> ' + detail, true);
    showReply(title + '. ' + detail.replace(/<[^>]+>/g, ''), 'error');
  }

  function handleMicError(name) {
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') return permissionDenied();
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
      return micProblem('No microphone found', 'Connect a microphone (or headset) and press the microphone button again.');
    }
    if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
      return micProblem('Microphone is busy', 'Another app may be using it. Close that app and try again.');
    }
    micProblem('Could not start the microphone', 'Please try again. (' + name + ')');
  }

  function ensureMic() {
    if (micStream && micStream.active) return Promise.resolve(true);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return Promise.resolve(true); // recognition will ask
    // this stream only drives the waveform. Automatic gain control is off: on Windows it can turn the
    // microphone level down while the speakers play, so people had to talk loudly.
    return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false } })
      .then(function (stream) { micStream = stream; setupAnalyser(stream); return true; })
      .catch(function (err) { handleMicError(err && err.name); return false; });
  }

  function releaseMic() {
    if (micStream) micStream.getTracks().forEach(function (t) { t.stop(); });
    micStream = null; analyser = null;
    if (audioCtx) { try { audioCtx.close(); } catch (e) { /* ignore */ } audioCtx = null; }
  }

  function setupAnalyser(stream) {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      audioCtx = new Ctx();
      var src = audioCtx.createMediaStreamSource(stream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      waveData = new Uint8Array(analyser.frequencyBinCount);
      src.connect(analyser);
    } catch (e) { analyser = null; }
  }

  function watchPermission() {
    if (!navigator.permissions || !navigator.permissions.query) return;
    navigator.permissions.query({ name: 'microphone' }).then(function (st) {
      function apply() {
        if (st.state === 'denied') {
          setStatus('error', L('micBlocked'), 'blocked');
          showBanner('<strong>Microphone access is blocked for this site.</strong> ' + PERMISSION_HELP, true);
        } else if (ui.status.dataset.reason === 'blocked') {
          hideBanner();
          setStatus('idle');
        }
      }
      apply();
      st.onchange = apply;
    }).catch(function () { /* 'microphone' permission name not supported (e.g. Firefox) */ });
  }

  /* ---------- speech recognition ---------- */

  // only one-word style answers are taken from a live result; "no, 10 am…" or "3 days" wait for the final one
  var LIVE_QUICK = /^(?:yes|yeah|yep|yup|yes please|no|nope|nah|ok|okay|sure|haan|han|ha|haa|ji|haan ji|nahi|nahin|na|theek hai|thik hai|हाँ|हां|नहीं|ना|ठीक है|હા|ના|નહીં)$/i;
  var quickTimer = null, skipUntilRestart = false;
  // Chrome may keep a short phrase ("hi") as a live guess and never finish it, then join it to the next phrase
  // ("hi hi" 5 seconds later). Live words that stay the same for a moment are taken as said.
  var stableTimer = null, stableText = '', STABLE_MS = 1500;
  // short whole words that need no more: answered at once (no waiting for more speech)
  var INSTANT = /^(?:hi|hii|hello|hey|hey there|hi there|hello there|good morning|good afternoon|good evening|good night|namaste|namaskar|kem cho|yes|yeah|yep|yup|yes please|no|nope|nah|no thanks|ok|okay|okay thanks|ok thanks|sure|fine|thanks|thank you|thank you so much|thanks a lot|bye|goodbye|bye bye|see you|stop|cancel|never mind|haan|han|haa|ji|haan ji|nahi|nahin|theek hai|thik hai|shukriya|dhanyavad|aabhar|हाँ|हां|नहीं|ठीक है|धन्यवाद|નમસ્તે|હા|ના|નહીં|આભાર)$/i;
  function isInstant(t) { return INSTANT.test(String(t || '').trim().replace(/[.!?,]+$/, '')); }
  // "hi hi", "yes yes", "no no no": the recogniser joined the same short word said twice; take it once
  function collapseRepeats(t) {
    var key = function (x) { return x.toLowerCase().replace(/[.!?,]+/g, ''); };
    var one = function (s) {
      var w = String(s || '').trim().split(/\s+/);
      return w.length > 1 && isInstant(key(w[0])) && w.every(function (x) { return key(x) === key(w[0]); }) ? key(w[0]) : null;
    };
    var u = '';
    try { u = VT.nlu.understoodText ? VT.nlu.understoodText(t) : ''; } catch (e) { u = ''; }
    return one(t) || one(u) || t;
  }
  function createRecognition() {
    var r = new SpeechRecognition();
    r.lang = recognitionLang();
    r.continuous = true;
    r.interimResults = true;
    r.maxAlternatives = 4; // the recognizer's backup guesses help when the top guess is misheard

    r.onstart = function () {
      recognizing = true;
      skipUntilRestart = false;
      if (wantListening && !speaking) setStatus('listening');
      updateMicButton();
    };
    r.onresult = function (event) {
      if (skipUntilRestart) return;      // this phrase was already answered from its live result
      var interim = '', finals = [];
      for (var i = event.resultIndex; i < event.results.length; i++) {
        var res = event.results[i];
        if (res.isFinal) finals.push(res); else interim += res[0].transcript;
      }
      if (!utterStart && (interim.trim() || finals.length)) utterStart = Date.now();
      if (finals.length) {
        lastInterimLogged = '';
        logHist('speech-final', { alts: finals.map(function (f) { var a = []; for (var k = 0; k < f.length; k++) if (f[k]) a.push({ t: f[k].transcript, c: f[k].confidence ? Math.round(f[k].confidence * 100) / 100 : undefined }); return a; }),
          speaking: speaking || undefined, ignored: skipUntilRestart || undefined });
      } else if (interim.trim() && interim.trim() !== lastInterimLogged) {
        lastInterimLogged = interim.trim();
        logHist('speech-live', { t: interim.trim(), speaking: speaking || undefined });
      }
      if (speaking) {
        // its own voice: ignore. The user talking over it: stop speaking and take what they say.
        // a partial result's last word may be cut ("okay c"), so leave it out; wait for at least one whole word
        var finalText = finals.map(function (f) { return f[0].transcript; }).join(' ');
        var partial = words(interim);
        // …except a whole short answer ("yes", "no", "haan") while a question is open
        if (!finals.length && !(assistant.hasPending() && LIVE_QUICK.test(interim.trim().replace(/[.!?,]+$/, '')))) partial = partial.slice(0, -1);
        var heardNow = (finalText + ' ' + partial.join(' ')).trim();
        if (!bargeIn || !heardNow || isEcho(heardNow)) return;
        interruptSpeech();
      }
      var sameAgain = !finals.length && interim.trim() && interim.trim() === stableText && stableTimer;
      if (!sameAgain) clearTimeout(stableTimer);
      if (!finals.length && interim.trim() && !speaking && !sameAgain) {
        stableText = interim.trim();
        stableTimer = setTimeout(function () {
          stableTimer = null;
          var t = stableText; stableText = '';
          if (!t || isLateEcho(t)) return;
          logHist('speech-taken-live', { t: t, why: 'the recogniser did not finish it' });
          clearTimeout(quickTimer);
          skipUntilRestart = true;            // its final result (if it ever comes) is ignored
          utterStart = 0;
          try { recognition.abort(); } catch (e) { /* restarts by itself */ }
          holdSpeech(t);
          releaseSpeech();
        }, isInstant(stableText) ? 300 : STABLE_MS);
      }
      if (interim.trim() && !(utterStart && utterStart <= lastSaidEnd + 400 && isLateEcho(interim))) {
        showHeard('…', true);   // still talking: wait for the whole sentence before showing it
        if (holdTimer) restartHold(); // still talking: keep waiting
        // "yes" / "no" / "ok" as an answer: act on the live result instead of waiting ~1 s for the final one
        var live = (heldSpeech ? heldSpeech + ' ' : '') + interim.trim();
        clearTimeout(quickTimer);
        if (!finals.length && assistant.hasPending() && LIVE_QUICK.test(live.replace(/[.!?,]+$/, '')) && !isLateEcho(live)) {
          quickTimer = setTimeout(function () {
            heldSpeech = '';
            clearTimeout(holdTimer); holdTimer = null;
            skipUntilRestart = true;       // its final result will come later: ignore it
            try { recognition.abort(); } catch (e) { /* restarts by itself */ }
            onFinalSpeech(live);
          }, 350);
        }
      }
      if (finals.length) {
        clearTimeout(quickTimer); clearTimeout(stableTimer); stableTimer = null; stableText = '';
        var text = finals.length === 1 ? pickAlternative(finals[0])
          : finals.map(function (f) { return f[0].transcript; }).join(' ');
        var echo = text.trim() && isLateEcho(text);
        utterStart = 0;                                     // the next words are a new sentence
        if (echo) { logHist('echo-ignored', { t: text, lastSaid: lastSaid }); peakLevel = 0; text = ''; if (!heldSpeech) clearHeard(); }   // its own reply through the speakers: ignore
        if (text.trim()) {
          errorStreak = 0;
          if (peakLevel && peakLevel < QUIET_LEVEL) noteQuiet(); // heard, but very softly
          else quietStreak = 0;
          // how sure the recognizer is, and how loud it was: used to ignore background voices
          finals.forEach(function (f) { var c = f[0] && f[0].confidence; if (c > 0) heldConf = Math.min(heldConf, c); });
          heldPeak = Math.max(heldPeak, peakLevel);
          peakLevel = 0;
          holdSpeech(text.trim());
        }
      }
    };
    r.onerror = function (event) { onRecognitionError(event.error); };
    r.onend = function () {
      recognizing = false;
      if (pttFlush) finishFlush();
      updateMicButton();
      if (wantListening && (!speaking || bargeIn)) scheduleRestart();
    };
    return r;
  }

  /*
   * The top guess may be a mishearing ("ad task"). If it isn't a command we
   * understand but a backup guess is ("add task"), use the backup. While the
   * assistant waits for an answer (a yes/no, a task name), keep the top guess.
   */
  function pickAlternative(result) {
    var alts = [];
    for (var i = 0; i < result.length; i++) if (result[i] && result[i].transcript) alts.push(result[i].transcript.trim());
    if (alts.length < 2) return alts[0] || '';
    // pick the guess that best fits the conversation (an answer to the current
    // question, or a command about a task that exists); ties keep the top guess
    var best = alts[0], bestScore = assistant.scoreAlternative(alts[0]);
    for (var j = 1; j < alts.length; j++) {
      var s = assistant.scoreAlternative(alts[j]);
      if (s > bestScore) { best = alts[j]; bestScore = s; }
    }
    return best;
  }

  /* ---------- quiet-voice help ---------- */

  // The browser's recogniser captures the microphone itself, so the app can't
  // amplify it. What it can do is notice a quiet voice and say how to fix it.
  var QUIET_LEVEL = 0.06, peakLevel = 0, quietStreak = 0, quietTipShown = false;
  function noteQuiet() {
    quietStreak++;
    if (quietStreak < 2 || quietTipShown) return;
    quietTipShown = true;
    ui.voiceNote.innerHTML = '<strong>I’m having trouble hearing you.</strong> Speak a little closer to the microphone, or raise the ' +
      'microphone volume: Windows <em>Settings › System › Sound › Input › Volume</em>. A headset mic works best in noisy rooms.';
    ui.voiceNote.hidden = false;
  }

  function startRecognition() {
    if (recognizing || !wantListening || (speaking && !bargeIn)) return;
    try {
      recognition = recognition || createRecognition();
      recognition.start();
    } catch (e) {
      // InvalidStateError: already started — ignore
    }
  }

  function pauseRecognition() {
    clearTimeout(restartTimer);
    if (recognition && recognizing) { try { recognition.abort(); } catch (e) { /* ignore */ } }
  }

  function scheduleRestart() {
    clearTimeout(restartTimer);
    restartTimer = setTimeout(startRecognition, errorStreak ? 800 : 200);
  }

  function resumeAfterSpeech() {
    if (wantListening) { setStatus('listening'); startRecognition(); }
    else setStatus('idle');
    updateMicButton();
  }

  function onRecognitionError(error) {
    if (error === 'no-speech') { noteQuiet(); return; } // onend restarts
    if (error === 'aborted') return;
    if (error === 'not-allowed' || error === 'service-not-allowed') return permissionDenied();
    if (error === 'audio-capture') return micProblem('No microphone found', 'Connect a microphone and press the microphone button again.');
    if (error === 'network') {
      return micProblem('Speech service unreachable', 'This browser sends audio to an online speech-recognition service. Check your internet connection and try again.');
    }
    if (error === 'language-not-supported') return micProblem('Language not supported', 'Speech recognition for this language is not available in this browser.');
    errorStreak++;
    if (errorStreak > 3) micProblem('Speech recognition stopped', 'Something went wrong (' + error + '). Press the microphone button to try again.');
  }

  /* ---------- listening on/off ---------- */

  function startListening() {
    if (!document.body.classList.contains('assist-open') && typeof setAssist === 'function') setAssist(true, false);
    if (!SpeechRecognition) { showUnsupported(); return; }
    if (!window.isSecureContext) {
      micProblem('Insecure page', 'Microphone access needs <em>https://</em> or <em>http://localhost</em>. Open the app from the local server URL.');
      return;
    }
    wantListening = true;
    errorStreak = 0;
    askNotifyPermission();                 // once: so reminders can pop up when the app is in the background
    updateMicButton();
    setStatus('processing', L('requesting'));
    ensureMic().then(function (ok) {
      if (!ok) return;
      if (!wantListening) { releaseMic(); return; }
      if (/blocked|microphone|insecure/i.test(ui.banner.textContent)) hideBanner();
      if (synth) synth.cancel();
      if (stopNatural) stopNatural(true);
      speaking = false;
      setStatus('listening');
      startRecognition();
      drawWave();
    });
  }

  /*
   * Wait until the user has finished. The recogniser marks a phrase "final" at every
   * short pause, so "10 am to 7 pm … every day … for a month" would arrive in pieces.
   * Pieces are joined and acted on only after a quiet moment.
   */
  var heldSpeech = '', holdTimer = null;
  // a short answer to a question ("yes", "no", "ok", "haan", "3 days", "2 pm") needs no waiting for more words
  var QUICK_ANSWER = /^(?:yes|yeah|yep|yup|yes please|no|nope|nah|ok|okay|sure|fine|done|missed|later|not now|not for now|not today|cancel|haan|han|ha|haa|ji|haan ji|nahi|nahin|na|theek hai|thik hai|bas|ho gaya|hа|हाँ|हां|नहीं|ना|ठीक है|बस|હા|ના|નહીં|બસ|ઓકે|ok bas|that'?s it|nothing|any time|first|second|third|both|the first one|the second one|\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?|\d{1,2}\s+days?)$/i;
  function pauseMs() {
    var s = window.VT_SETTINGS && window.VT_SETTINGS.pauseMs;
    if (typeof s === 'number') return s;
    var said = String(heldSpeech || '').trim().replace(/[.!?,]+$/, '');
    if (isInstant(said)) return 150;                              // "hi", "yes", "no", "thanks": at once
    if (assistant.hasPending() && QUICK_ANSWER.test(said)) return 300;
    if (isComplete(said)) return 600;      // a clear, complete sentence: act soon
    return assistant.hasPending() ? 1100 : 1000;
  }
  // "delete milk", "show missed tasks", "add gym tomorrow at 6", "10 am to 7 pm" (as an answer) are complete;
  // "add meeting" or "delete" may still be going on, so those wait the full pause
  var NO_TARGET_NEEDED = { list: 1, clearSearch: 1, help: 1, stop: 1, cancel: 1, language: 1, nextHoliday: 1, agenda: 1, offRule: 1, holiday: 1, greet: 1, thanks: 1 };
  var NEEDS_TARGET = { delete: 1, complete: 1, uncomplete: 1, status: 1, miss: 1, extend: 1, search: 1 };
  function isComplete(said) {
    if (!said || said.split(/\s+/).length < 2 && !assistant.hasPending()) return false;
    var cmd;
    try { cmd = assistant.parse(said); } catch (e) { return false; }
    if (NO_TARGET_NEEDED[cmd.intent]) return true;
    if (NEEDS_TARGET[cmd.intent]) return !!nlu.cleanTarget(cmd.target || cmd.query || '');
    if (cmd.intent === 'create') return !!(cmd.draft && cmd.draft.title && cmd.draft.parsed && cmd.draft.parsed.found && /(?:am|pm|baje|vagye|बजे|વાગ્યે|\d)\s*$/i.test(said));
    // an answer that is a time ("10 to 7", "at 2 pm") while a question is open
    if (!assistant.hasPending()) return false;
    var rp = nlu.extractRepeat(said, false);
    if ((rp.repeat || rp.days) && !nlu.tidy(rp.rest)) return true;          // "every day", "weekdays", "for a month"
    return nlu.extractAnyDate(said, new Date()).found && /(?:am|pm|\d)\s*$/i.test(said);
  }
  function holdSpeech(text) {
    heldSpeech = heldSpeech ? heldSpeech + ' ' + text : text;
    showHeard('…', true);
    if (pttFlush) { finishFlush(); return; }     // released the key: no need to wait for more
    restartHold();
  }

  var pttFlush = false, pttStopAfter = false, flushTimer = null, pttUtterance = false;
  /** The user let go of Space / the mic: get the last words from the recognizer and act on them now. */
  function flushNow(stopAfter) {
    pttFlush = true; pttStopAfter = stopAfter; pttUtterance = true;
    clearTimeout(flushTimer);
    flushTimer = setTimeout(finishFlush, 1200);   // in case the recognizer sends nothing more
    if (recognition && recognizing) { try { recognition.stop(); } catch (e) { finishFlush(); } }
    else finishFlush();
  }
  function finishFlush() {
    if (!pttFlush) return;
    pttFlush = false;
    clearTimeout(flushTimer);
    releaseSpeech();
    pttUtterance = false;
    if (pttStopAfter) {
      wantListening = false;
      clearTimeout(restartTimer);
      releaseMic();
      if (!speaking) setStatus('idle');
      updateMicButton();
    }
  }
  function restartHold() { clearTimeout(holdTimer); holdTimer = setTimeout(releaseSpeech, pauseMs()); }
  function releaseSpeech() {
    clearTimeout(holdTimer);
    holdTimer = null;
    var t = heldSpeech, conf = heldConf, peak = heldPeak;
    heldSpeech = ''; heldConf = 1; heldPeak = 0;
    if (!t) return;
    if (!pttUtterance && isBackground(t, conf, peak)) {
      logHist('background-ignored', { t: t, conf: conf, peak: peak });
      showHeard(L('bgIgnored'), false);
      ui.heard.title = 'Heard: ' + t;
      return;
    }
    onFinalSpeech(t);
  }

  /*
   * Someone talking in the background, a TV, a fan: the recognizer hears it too. Such speech is usually much
   * quieter than the user's own voice (measured from the mic) and comes with low recognizer confidence.
   * It is ignored unless it is a clear command; it never becomes a new task. (Push-to-talk is never filtered.)
   */
  var heldConf = 1, heldPeak = 0, userLevel = 0;
  function isBackground(text, conf, peak) {
    if (window.VT_SETTINGS && window.VT_SETTINGS.bgFilter === false) return false;
    var quiet = userLevel > 0 && peak > 0 && peak < userLevel * 0.45;
    var unsure = conf < 0.55;
    var cmd;
    try { cmd = assistant.parse(text); } catch (e) { cmd = { intent: 'unknown' }; }
    var known = cmd.intent && cmd.intent !== 'unknown' && cmd.intent !== 'empty';
    var bg = assistant.hasPending() || known ? (quiet && conf < 0.35) : (quiet || unsure && conf > 0);
    if (!bg && known && peak > 0) userLevel = userLevel ? userLevel * 0.8 + peak * 0.2 : peak;   // learn how loud the user is
    return bg;
  }

  function stopListening(silent) {
    if (!silent && heldSpeech) releaseSpeech(); // act on what was already said
    wantListening = false;
    clearTimeout(restartTimer);
    if (recognition) { try { recognition.abort(); } catch (e) { /* ignore */ } }
    if (!silent && synth) { synth.cancel(); speaking = false; }
    if (!silent && stopNatural) { stopNatural(true); speaking = false; }
    releaseMic();
    if (!silent) setStatus('idle');
    updateMicButton();
  }

  function toggleListening() {
    if (wantListening) stopListening(false); else startListening();
  }

  /* ---------- handling a finished sentence ---------- */

  function onFinalSpeech(text) {
    var raw = text, src = inputSource; inputSource = 'voice';
    text = collapseRepeats(text);
    closeAnsweredToasts();
    setStatus('processing', L('working'));
    if (!aiBusy && ai.wants(text)) {
      aiBusy = true;
      showHeard(text, false);
      ai.ask(text).then(function (r) {
        aiBusy = false;
        if (!r) return finishTurn(assistant.handle(text), raw, text, src);   // no AI answer: as before
        finishTurn({ say: r.say, kind: r.kind, changedId: r.changedId, highlightIds: r.highlightIds, understood: text, replyLang: 'en', ai: r }, raw, text, src);
      });
      return;
    }
    finishTurn(assistant.handle(text), raw, text, src);
  }
  function finishTurn(res, raw, text, src) {
    var understood = res.understood || text;
    showHeard(understood, false);
    ui.heard.title = understood !== text ? 'Heard: ' + text : '';
    if (res.switchLang) setLanguage(res.switchLang);
    if (res.voice) adjustVoice(res.voice);
    if (typeof updateRemindBtn === 'function') updateRemindBtn();
    lastResult = { changedId: res.changedId || null, highlightIds: res.highlightIds || [] };
    render();
    showReply(res.say, res.kind);
    addLog(understood, res.say);
    logHist('chat', { from: src, said: raw, collapsed: text !== raw ? text : undefined, understood: understood !== text ? understood : undefined, reply: res.say, replyKind: res.kind,
      ai: res.ai ? { model: res.ai.model, calls: res.ai.calls } : undefined });
    if (!res.ai) ai.note(understood, res.say);
    if (res.stopListening) {
      wantListening = false;
      pauseRecognition();
      releaseMic();
      updateMicButton();
      speak(res.say, null, res.replyLang);
      return;
    }
    speak(res.say, null, res.replyLang);
    if (!synth) resumeAfterSpeech();
  }

  /* ---------- rendering ---------- */

  var ICON_CAL = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>';
  var ICON_CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
  var ICON_REPEAT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 2.5 20.5 6 17 9.5"/><path d="M3.5 11.5V10a4 4 0 0 1 4-4h13"/><path d="M7 21.5 3.5 18 7 14.5"/><path d="M20.5 12.5V14a4 4 0 0 1-4 4h-13"/></svg>';

  var ICON_EDIT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3z"/><path d="m14 7 3 3"/></svg>';
  var ICON_TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>';

  /* ---------- changes by hand: click the circle, Edit, Delete ---------- */

  // what was tapped, shown as the user's side of the chat ("✋ Logged in", "✋ Marked done")
  function tapLabel(a, tk) {
    var t = a && a.type;
    var L = { login: 'Started', logout: 'Ended early', toggle: tk && tk.completed ? 'Marked not done' : 'Marked done', undoToday: 'Not done today',
      miss: 'Marked missed', extend: 'More time', delete: 'Deleted', edit: 'Edited', add: 'Added a task', makeUp: 'Added missed days',
      addBreak: 'Added a break', removeBreak: 'Removed a break', offRule: 'Days off', holiday: 'Holiday' };
    if (t === 'done') return a.late ? 'Done (late)' : 'Marked done';
    return L[t] || 'Tapped';
  }
  function runManual(action) {
    var tk = action && action.id && store.get(action.id), tkTitle = tk ? tk.title : undefined;
    var res = assistant.manual(action);
    logHist('button', { action: action && action.type, task: tkTitle, days: action && action.days, reply: res.say });
    lastResult = { changedId: res.changedId || null, highlightIds: res.highlightIds || [] };
    showReply(res.say, res.kind);
    addLog('✋', res.say, tapLabel(action, tk));
    render();
    if (res.undoable) popup({ say: res.say, undoable: true, reminder: false });
    return res;
  }

  var editDlg = document.getElementById('edit-dialog'), editId = null, editMode = 'edit';

  /** Click a task's name to rename it right there: Enter saves, Esc cancels. */
  function renameInline(h, task) {
    if (h.querySelector('input')) return;
    var input = document.createElement('input');
    input.type = 'text'; input.className = 'rename'; input.value = task.title; input.maxLength = 120;
    input.setAttribute('aria-label', 'New name for ' + task.title);
    h.textContent = ''; h.appendChild(input); input.focus(); input.select();
    var done = false;
    function finish(save) {
      if (done) return; done = true;
      var v = input.value.trim();
      h.textContent = save && v ? v : task.title;           // the box goes first, so the list can redraw
      if (save && v && v !== task.title) runManual({ type: 'rename', id: task.id, title: v });
      else render();
    }
    input.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', function () { finish(true); });
    input.addEventListener('click', function (e) { e.stopPropagation(); });
  }
  /* ---------- When: Today · Tomorrow · Working Days · Every Day · Pick Days · Pick Dates (+ For) ----------
   * One place for the day and the repeat. "For" (Once · This Month · This Year · Always) says how long.
   * Pick Dates is a month calendar: Once = only those dates; otherwise those dates every month. */
  var W = { mode: null, days: [], dates: [], howLong: 'once', view: null, keepText: '', keepUntil: '', ackShort: false };
  var MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function isoOf(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function dayOf(k) { var p = k.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addD(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function today0() { var n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); }
  function weekEnd(d) { return addD(d, (7 - d.getDay()) % 7); }
  function monthEnd(d) { return new Date(d.getFullYear(), d.getMonth() + 1, 0); }

  /** What the chosen When / For means for the hidden repeat field (used by Breaks / Days off too). */
  function whenRepeat() {
    switch (W.mode) {
      case 'weekdays': case 'daily': return W.mode;
      case 'days': return W.days.length ? 'days' : 'none';
      case 'dates': return !W.dates.length ? 'none' : W.howLong === 'once' ? (W.dates.length > 1 ? 'dates' : 'none') : 'monthdays';
      case 'keep': return 'keep';
    }
    return 'none';
  }
  /** The first day of the task. */
  function whenStart() {
    var t0 = today0();
    if (W.mode === 'today') return t0;
    if (W.mode === 'tomorrow') return addD(t0, 1);
    if (W.mode === 'dates') return W.dates.length ? dayOf(W.dates.slice().sort()[0]) : null;
    if (W.mode === 'weekdays') { var d = t0; while (d.getDay() === 0 || d.getDay() === 6) d = addD(d, 1); return d; }
    if (W.mode === 'days' && W.days.length) { var e = t0, g = 0; while (W.days.indexOf(e.getDay()) < 0 && ++g < 8) e = addD(e, 1); return e; }
    if (W.mode) return t0;
    return null;
  }
  /** The last day from "For": Once (this week), This Month, This Year, Always. */
  function whenUntil(start) {
    if (W.howLong === 'keep') return undefined;           // an end set earlier: kept
    if (W.howLong === 'always' || !start) return '';
    if (W.howLong === 'once') return W.mode === 'dates' ? '' : isoOf(weekEnd(start));
    if (W.howLong === 'month') return isoOf(monthEnd(start));
    return isoOf(new Date(start.getFullYear(), 11, 31));
  }
  /** The save: date, repeat and how long, from the When section. */
  function whenPatch(f, patch) {
    var rep = whenRepeat(), start = whenStart();
    patch.date = W.mode === 'keep' ? f.date.value : start ? isoOf(start) : '';
    if (rep === 'keep') { patch.repeat = undefined; return patch; }
    patch.repeat = rep;
    if (rep === 'days') patch.days = W.days.slice();
    if (rep === 'dates') patch.dates = W.dates.slice().sort();
    if (rep === 'monthdays') patch.monthDays = W.dates.map(function (k) { return dayOf(k).getDate(); }).filter(function (n, i, a) { return a.indexOf(n) === i; });
    if (/^(?:daily|weekdays|days|monthdays)$/.test(rep)) { var u = whenUntil(start); if (u !== undefined) patch.until = u; }
    return patch;
  }
  function untilKind(t, start) {
    if (!t.repeatUntil) return 'always';
    var u = new Date(t.repeatUntil); u = new Date(u.getFullYear(), u.getMonth(), u.getDate());
    var s = start || today0();
    if (u.getTime() === weekEnd(s).getTime() && t.repeat !== 'monthdays') return 'once';
    if (u.getMonth() === 11 && u.getDate() === 31) return 'year';     // (in December, month end and year end are the same day)
    if (u.getTime() === monthEnd(s).getTime()) return 'month';
    return 'keep';
  }
  /** Fill the When section from a saved task. */
  function whenLoad(t) {
    W = { mode: null, days: [], dates: [], howLong: 'always', view: null, keepText: '', keepUntil: '', ackShort: true };
    var due = t && t.due ? new Date(t.due) : null, due0 = due ? new Date(due.getFullYear(), due.getMonth(), due.getDate()) : null, t0 = today0();
    if (!t || !due0) { W.view = t0; return; }
    W.view = new Date(due0.getFullYear(), due0.getMonth(), 1);
    if (!t.repeat) {
      if (due0.getTime() === t0.getTime()) W.mode = 'today';
      else if (due0.getTime() === addD(t0, 1).getTime()) W.mode = 'tomorrow';
      else { W.mode = 'dates'; W.dates = [isoOf(due0)]; W.howLong = 'once'; }
      return;
    }
    if (t.repeat === 'daily' || t.repeat === 'weekdays') W.mode = t.repeat;
    else if (t.repeat === 'days' || t.repeat === 'weekly') { W.mode = 'days'; W.days = t.repeat === 'days' ? (t.repeatDays || []).slice() : [due0.getDay()]; }
    else if (t.repeat === 'dates') { W.mode = 'dates'; W.dates = (t.repeatDays || []).map(function (k) { return isoOf(dayOf(k)); }); W.howLong = 'once'; return; }
    else if (t.repeat === 'monthdays' || (t.repeat === 'monthly' && !t.repeatNth)) {
      W.mode = 'dates';
      var nums = t.repeat === 'monthdays' ? t.repeatDays || [] : [t.monthDay || due0.getDate()], last = monthEnd(due0).getDate();
      W.dates = nums.map(function (n) { return isoOf(new Date(due0.getFullYear(), due0.getMonth(), Math.min(n, last))); });
      W.ackShort = true;
    } else { W.mode = 'keep'; W.keepText = VT.i18n.repeatText(t, 'en', true); return; }
    W.howLong = untilKind(t, due0);
    if (W.howLong === 'keep') W.keepUntil = 'Until ' + shortDate(t.repeatUntil);
  }

  /** Draw the When section. */
  function whenDraw() {
    var f = editDlg && editDlg.querySelector('form');
    if (!f) return;
    var picking = W.mode === 'days' || W.mode === 'dates';
    document.getElementById('pick-kind').hidden = !picking;
    Array.prototype.forEach.call(document.querySelectorAll('#pick-kind .pk'), function (b) { b.setAttribute('aria-pressed', String(b.dataset.k === W.mode)); });
    Array.prototype.forEach.call(document.querySelectorAll('#when-chips .wc'), function (b) {
      var on = b.dataset.w === W.mode || (b.dataset.w === 'pick' && picking);
      b.classList.toggle('on', on); b.setAttribute('aria-checked', on ? 'true' : 'false'); b.setAttribute('role', 'radio');
      if (b.dataset.w === 'keep') { b.hidden = W.mode !== 'keep'; b.textContent = W.keepText; }
    });
    document.getElementById('when-days').hidden = W.mode !== 'days';
    Array.prototype.forEach.call(document.querySelectorAll('#when-days .rd'), function (b) {
      b.setAttribute('aria-pressed', W.days.indexOf(Number(b.dataset.d)) >= 0 ? 'true' : 'false');
    });
    document.getElementById('when-cal').hidden = W.mode !== 'dates';
    if (W.mode === 'dates') drawWhenCal();
    var forRow = document.getElementById('repeat-until-row'), sel = document.getElementById('repeat-until'), addEnd = document.getElementById('add-end');
    // "For": shown for Working Days and Pick Day / Date (Days or Dates); Every Day simply repeats every day
    forRow.hidden = !/^(?:weekdays|days|dates)$/.test(W.mode || '');
    addEnd.hidden = true;
    var o = function (v) { return sel.querySelector('option[value="' + v + '"]'); };
    document.querySelector('#repeat-until-row .ru-label').textContent = 'For';
    o('once').textContent = 'Once'; o('month').hidden = false; o('month').textContent = 'This Month';
    o('year').textContent = 'This Year'; o('always').textContent = 'Always';
    var ko = sel.querySelector('option[value="keep"]'); ko.hidden = !W.keepUntil; ko.textContent = W.keepUntil;
    sel.value = W.howLong;
    // 29th–31st repeated every month: not every month has them
    var high = W.mode === 'dates' && W.howLong !== 'once' ? W.dates.map(function (k) { return dayOf(k).getDate(); }).filter(function (n) { return n >= 29; }) : [];
    var sm = document.getElementById('short-month');
    sm.hidden = !high.length || W.ackShort;
    if (high.length) {
      var n = Math.max.apply(null, high), ord = n + (n === 31 ? 'st' : 'th');
      document.getElementById('short-month-text').textContent = 'Not every month has the ' + ord + '. In shorter months it will be on the last day (' +
        (n === 31 ? 'Apr 30, Feb 28' : n === 30 ? 'Feb 28' : 'Feb 28 in most years') + '). Keep it, or pick another date?';
    }
    // the hidden fields the rest of the form uses
    f.repeat.value = whenRepeat();
    var st = whenStart();
    f.date.value = W.mode === 'keep' ? f.date.value : st ? isoOf(st) : '';
    var hint = document.getElementById('wcal-hint');
    if (hint) hint.textContent = !W.dates.length ? 'Tap one date or several.' : W.howLong === 'once' ? W.dates.length + (W.dates.length === 1 ? ' date' : ' dates') + ' picked · only these days'
      : W.dates.length + (W.dates.length === 1 ? ' date' : ' dates') + ' picked · repeats every month';
  }
  function drawWhenCal() {
    var grid = document.getElementById('wcal-grid'), v = W.view || today0(), t0 = today0();
    document.getElementById('wcal-title').textContent = MONTHS_LONG[v.getMonth()] + ' ' + v.getFullYear();
    grid.innerHTML = '';
    var first = new Date(v.getFullYear(), v.getMonth(), 1), last = monthEnd(first).getDate();
    for (var i = 0; i < first.getDay(); i++) { var gap = document.createElement('span'); gap.className = 'wcal-gap'; grid.appendChild(gap); }
    var picked = W.dates, every = W.howLong !== 'once', nums = picked.map(function (k) { return dayOf(k).getDate(); });
    for (var d = 1; d <= last; d++) {
      var day = new Date(v.getFullYear(), v.getMonth(), d), k = isoOf(day);
      var b = document.createElement('button'); b.type = 'button'; b.className = 'wcal-day'; b.textContent = d; b.dataset.iso = k;
      var on = picked.indexOf(k) >= 0, same = every && !on && nums.indexOf(d) >= 0;   // repeating: the same dates show in every month
      if (on) b.classList.add('sel');
      if (same) b.classList.add('again');
      if (day.getTime() === t0.getTime()) b.classList.add('today');
      if (day < t0) { b.classList.add('past'); b.disabled = true; }
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.setAttribute('aria-label', day.toDateString());
      grid.appendChild(b);
    }
  }
  function whenReset() {
    W = { mode: null, days: [], dates: [], howLong: 'always', view: today0(), keepText: '', keepUntil: '', ackShort: false, showEnd: false };
  }
  function whenInit() {
    var f = editDlg && editDlg.querySelector('form');
    if (!f) return;
    function changed() { whenDraw(); renderExtras(); }
    Array.prototype.forEach.call(document.querySelectorAll('#when-chips .wc'), function (b) {
      b.addEventListener('click', function () {
        var w = b.dataset.w;
        if (w === 'keep') return;
        if (w === 'pick') {
          if (W.mode === 'days' || W.mode === 'dates') { W.mode = null; changed(); return; }   // tap again: clear
          w = W.lastPick || 'days';
        }
        if (W.mode === w) { W.mode = null; changed(); return; }                 // tap again: no date
        W.mode = w;
        if (W.howLong === 'keep') { W.howLong = 'once'; W.keepUntil = ''; }
        // Every Day repeats every day; Working Days and Pick Day / Date start on "Once"
        W.howLong = w === 'daily' ? 'always' : 'once';
        if (w === 'dates') W.view = W.view || today0();
        changed();
      });
    });
    // Days | Dates switch under "Pick Day / Date"
    Array.prototype.forEach.call(document.querySelectorAll('#pick-kind .pk'), function (b) {
      b.addEventListener('click', function () {
        var k = b.dataset.k;
        if (W.mode === k) return;
        W.mode = k; W.lastPick = k;
        if (W.howLong === 'keep') { W.howLong = 'once'; W.keepUntil = ''; }
        W.howLong = 'once';                                                            // Days or Dates: "Once" to start with
        if (k === 'dates') W.view = W.view || today0();
        changed();
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('#when-days .rd'), function (b) {
      b.addEventListener('click', function () {
        var d = Number(b.dataset.d), i = W.days.indexOf(d);
        if (i >= 0) W.days.splice(i, 1); else W.days.push(d);
        changed();
      });
    });
    document.getElementById('wcal-grid').addEventListener('click', function (e) {
      var b = e.target.closest('.wcal-day'); if (!b || b.disabled) return;
      var k = b.dataset.iso, i = W.dates.indexOf(k);
      if (i >= 0) W.dates.splice(i, 1); else W.dates.push(k);
      if (dayOf(k).getDate() >= 29) W.ackShort = false;
      changed();
    });
    Array.prototype.forEach.call(document.querySelectorAll('.wcal-nav'), function (b) {
      b.addEventListener('click', function () { var v = W.view || today0(); W.view = new Date(v.getFullYear(), v.getMonth() + Number(b.dataset.step), 1); drawWhenCal(); });
    });
    document.getElementById('add-end').addEventListener('click', function () { W.showEnd = true; changed(); document.getElementById('repeat-until').focus(); });
    document.getElementById('repeat-until').addEventListener('change', function () {
      W.howLong = this.value; if (W.howLong !== 'keep') W.keepUntil = '';
      W._onceChosen = W.howLong === 'once';
      changed();
    });
    document.getElementById('sm-keep').addEventListener('click', function () { W.ackShort = true; changed(); });
    document.getElementById('sm-change').addEventListener('click', function () {
      W.dates = W.dates.filter(function (k) { return dayOf(k).getDate() < 29; });
      W.ackShort = true; changed();
    });
    // a time without a day means today
    f.time.addEventListener('input', function () { if (f.time.value && !W.mode) { W.mode = 'today'; changed(); } });
  }
  function markRepeat() { whenDraw(); }

  /** Breaks and holidays need a saved task: in "Add task" the task is saved first, and the form stays open as "Edit task". */
  function ensureSaved() {
    if (editMode !== 'add') return true;
    var f = editDlg.querySelector('form');
    if (!f.title.value.trim()) { f.title.focus(); showReply('First give the task a name.', 'error'); return false; }
    var pt = whenPatch(f, { title: f.title.value, time: f.time.value, end: f.end.value, description: f.note.value, remind: f.remind.value, alarm: f.alarm.checked });
    var res = runManual({ type: 'add', patch: pt });
    if (!res || !res.changedId) return false;
    editId = res.changedId; editMode = 'edit';
    editDlg.querySelector('#edit-title').textContent = 'Edit task';
    return true;
  }
  /** The "+ Add task" form: the same form, empty. */
  function openAdd() {
    if (!editDlg) return;
    editId = null; editMode = 'add';
    var f = editDlg.querySelector('form');
    f.reset(); syncDoneBar(null); syncMakeUp(null);
    // the date / time pickers keep their value in hidden fields, which a form reset leaves alone
    f.date.value = ''; f.time.value = ''; f.end.value = '';
    f.repeat.value = 'none'; f.remind.value = 'default'; f.alarm.checked = false;
    whenReset(); whenDraw();
    syncTimePreset(f);
    editDlg.querySelector('#edit-title').textContent = 'Add task';
    renderExtras();
    editDlg.querySelector('.repeat-note').hidden = true;
    if (wantListening) stopListening(true);
    editDlg.showModal();
    f.title.focus();
  }
  var addBtn = document.getElementById('add-btn');
  if (addBtn) addBtn.addEventListener('click', openAdd);
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function openEdit(id, focusField) {
    var t = store.get(id);
    if (!t || !editDlg) return;
    editId = id; editMode = 'edit';
    editDlg.querySelector('#edit-title').textContent = 'Edit task';
    var f = editDlg.querySelector('form');
    f.title.value = t.title;
    var d = t.due ? new Date(t.due) : null;
    f.date.value = d ? d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) : '';
    f.time.value = d && t.dueHasTime ? pad2(d.getHours()) + ':' + pad2(d.getMinutes()) : '';
    var e = t.dueEnd && t.dueHasTime ? new Date(t.dueEnd) : null;
    f.end.value = e ? pad2(e.getHours()) + ':' + pad2(e.getMinutes()) : '';
    f.note.value = t.description || '';
    whenLoad(t); whenDraw();
    f.remind.value = t.noRemind ? 'off' : typeof t.remindBefore === 'number' && f.remind.querySelector('option[value="' + t.remindBefore + '"]') ? String(t.remindBefore) : 'default';
    f.alarm.checked = !!t.alarm;
    syncTimePreset(f);
    editDlg.querySelector('.repeat-note').hidden = !t.repeat;
    syncDoneBar(t); syncMakeUp(t);
    renderExtras();
    if (wantListening) stopListening(true);
    editDlg.showModal();
    var phone = window.matchMedia && window.matchMedia('(max-width: 640px)').matches;   // phone: no keyboard until a field is tapped
    if (focusField === 'date') { var wcOn = document.querySelector('#when-chips .wc.on') || document.querySelector('#when-chips .wc'); wcOn.focus(); } else if (phone) { editDlg.querySelector('#edit-close').focus(); } else { f.title.focus(); f.title.select(); }
  }
  function doneTodayOf(t) {
    var n = new Date(), t00 = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
    return !!(t && t.repeat && !t.completed && t.lastDoneAt && new Date(t.lastDoneAt).getTime() >= t00);
  }
  // the same rules as the circle: 15+ min past the time (the end of a range) and not done = Late; the day has passed = Missed
  function statusOf(t) {
    if (!t) return '';
    if (t.completed) return 'done';
    if (doneTodayOf(t)) return 'doneToday';
    var now = new Date(), dueD = t.due ? new Date(t.due) : null;
    var day0 = function (d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
    var endD = dueD && t.dueEnd && t.dueHasTime ? new Date(dueD.getTime() + (((new Date(t.dueEnd).getHours() * 60 + new Date(t.dueEnd).getMinutes()) - (dueD.getHours() * 60 + dueD.getMinutes()) + 1440) % 1440) * 60e3) : dueD;
    var shift = !!(dueD && t.dueHasTime && t.dueEnd);
    if (shift && t.loginAt && day0(new Date(t.loginAt)) === day0(dueD)) return 'in';
    var lim = lateLimitOf(t);
    if (!t.repeat && lim && now >= lim && !(t.due && new Date(t.due) > now)) return 'missedFinal';   // 18 hours after: it stays missed
    if (t.missed || (dueD && !t.repeat && day0(dueD) < day0(now))) return 'missed';
    if (shift && now >= endD) return t.repeat ? 'late' : 'missed';            // a shift with no login by its end: absent
    if (!shift && dueD && t.dueHasTime && now - dueD > 15 * 60e3) return 'choose';          // one time: Complete, Done (late) or Missed
    return '';
  }
  function syncDoneBar(t) {
    var bar = document.getElementById('done-bar'); if (!bar) return;
    var st = statusOf(t), acts = document.getElementById('done-bar-acts'), txt = document.getElementById('done-bar-text');
    bar.hidden = !st; bar.dataset.status = st;
    acts.textContent = '';
    // the same round symbols as the list: ✓ done · ✓ orange done late · ! late · ✕ missed · half = logged in
    var mc = function (kind) { var c = document.createElement('span'); c.className = 'mc mc-' + kind; c.setAttribute('aria-hidden', 'true'); return c; };
    var setTxt = function (kind, words) { txt.textContent = ''; if (kind) txt.appendChild(mc(kind)); txt.appendChild(document.createTextNode(words)); };
    var add = function (cls, label, fn) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'btn ghost ' + cls;
      var kind = /db-done/.test(cls) ? (/\(late\)/.test(label) ? 'donelate' : 'done') : /db-miss/.test(cls) ? 'missed' : '';
      if (kind) b.appendChild(mc(kind));
      b.appendChild(document.createTextNode(label.replace(/^[✓✕]\s*/, '')));
      b.addEventListener('click', fn); acts.appendChild(b); return b;
    };
    var act = function (a) { return function () { editDlg.close(); runManual(a); }; };   // Done / Missed / more time: done, close Edit
    var reopen = function (a) { return function () {                     // change it, then show Edit again with the new state
      var id = t.id; runManual(a); editDlg.close();
      var n = store.get(id); if (n && !n.repeat) openEdit(id);
    }; };
    var day0 = function (d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
    var ahead = !!(t && t.due && day0(new Date(t.due)) > day0(new Date()));
    if (st === 'in') {
      var inD = new Date(t.loginAt);
      var outD = new Date(new Date(t.due).getTime() + (((new Date(t.dueEnd).getHours() * 60 + new Date(t.dueEnd).getMinutes()) - (new Date(t.due).getHours() * 60 + new Date(t.due).getMinutes()) + 1440) % 1440) * 60e3);
      setTxt(t.loginLate ? 'inlate' : 'in', 'Started at ' + clockOf(inD) + (t.loginLate ? ' (late)' : '') + ' · ends by itself at ' + clockOf(outD));
      return;
    }
    if (!st && t && t.due) {                                        // not due yet or due now: you can still say "I can't do it"
      bar.hidden = false; bar.dataset.status = 'open';
      setTxt('', ahead ? "Can't make it on that day?" : "Can't do it?");
      add('db-miss', '✕ Mark as missed', reopen({ type: 'miss', id: t.id }));
      return;
    }
    if (st === 'done' || st === 'doneToday') {
      var lateMark = st === 'doneToday' ? t.lastDoneLate : t.lateDone;
      setTxt(lateMark ? 'donelate' : 'done', (st === 'doneToday' ? 'Done for today' : 'Done') + (lateMark ? ' (late)' : ''));
      add('', 'Mark as not done', function () {                    // then: Late or Missed options when its time has passed
        var id = t.id;
        runManual(st === 'doneToday' ? { type: 'undoToday', id: id } : { type: 'toggle', id: id });
        editDlg.close(); openEdit(id);
      }).id = 'undone-btn';
    } else if (st === 'late') {
      setTxt('late', 'Late: did you do it?');
      add('db-done', '✓ Done (late)', act({ type: 'done', id: t.id }));
      add('db-miss', '✕ Missed', act({ type: 'miss', id: t.id }));
    } else if (st === 'choose') {
      setTxt('', 'Its time has passed: mark it as');
      add('db-done', '✓ Complete', act({ type: 'done', id: t.id, onTime: true }));
      add('db-done', '✓ Done (late)', act({ type: 'done', id: t.id, late: true }));
      add('db-miss', '✕ Missed', act({ type: 'miss', id: t.id }));
    } else if (st === 'missed') {                                 // one-day task: no extra days
      setTxt('missed', ahead ? 'Missed (in advance)' : 'Missed');
      add('db-done', ahead ? '✓ Done' : '✓ Done (late)', act(ahead ? { type: 'done', id: t.id } : { type: 'done', id: t.id, late: true }));
    } else if (st === 'missedFinal') {
      bar.dataset.status = 'missed';
      setTxt('missed', 'Missed · it stays as missed');
    }
  }
  /* the form's menus: quick dates (Today / Tomorrow / Next week / No date) and time presets */
  function isoDay(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function markQuickDate(f) {
    var today = new Date();
    Array.prototype.forEach.call(f.querySelectorAll('.qd'), function (b) {
      var v = b.dataset.days, on;
      if (v === 'none') on = !f.date.value;
      else { var d = new Date(today); d.setDate(d.getDate() + Number(v)); on = f.date.value === isoDay(d); }
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  function syncTimePreset(f) {
    if (!f.timePreset) return;                       // (the time menu was removed: From / To only)
    var v = f.time.value, opt = v && f.timePreset.querySelector('option[value="' + v + '"]');
    f.timePreset.value = !v ? '' : opt ? v : 'custom';
  }
  if (editDlg) {
    var ef = editDlg.querySelector('form');
    whenInit();
    ef.time.addEventListener('input', function () { renderExtras(); });
    ef.end.addEventListener('input', function () { renderExtras(); });
    ef.time.addEventListener('input', function () { syncTimePreset(ef); });
  }
  /* breaks, days off and holidays in the Edit form: applied at once (and "undo" works on them) */
  function renderExtras() {
    var t = editId && store.get(editId);
    var bb = document.getElementById('breaks-box'), rb = document.getElementById('routine-box'), hint = document.getElementById('extras-hint');
    if (!bb) return;
    var fm = editDlg.querySelector('form');
    // always there; until they can be used they say what to set first
    // breaks: for a long, repeating schedule (4 hours or more, like a work day); days off: for any repeat
    var mins = function (v) { var m = /^(\d{1,2}):(\d{2})/.exec(v || ''); return m ? +m[1] * 60 + +m[2] : null; };
    var a0 = mins(fm.time.value), b0 = mins(fm.end.value);
    var span = a0 != null && b0 != null ? (b0 - a0 + 1440) % 1440 : 0;
    var hasBreaks = !!(t && store.all().some(function (k) { return k.parentId === t.id; }));
    var canBreak = span >= 240 && fm.repeat.value !== 'none';
    // days off & holidays: only for a long schedule. Every day / working days always; picked days when there
    // are 3+ a week or it runs always / all year; a range of a week or more. Not for a few dates or "this month" twice a week.
    var rv = whenRepeat(), longRun = W.howLong === 'always' || W.howLong === 'year' || W.howLong === 'keep';
    var canOff = ((rv === 'daily' || rv === 'weekdays') && W.howLong !== 'once') ||
      (rv === 'days' && (W.days.length >= 3 || longRun)) || (rv === 'monthdays' && longRun) || (rv === 'keep' && W.mode === 'keep');
    var hasOff = !!(t && ((t.skipDates || []).length || (t.offDays || []).length || (t.offNth || []).length));
    // weekday "days off" only for every day / working days (with picked days you just leave that day out)
    var weekOff = rv === 'daily' || rv === 'weekdays' || !!(t && ((t.offDays || []).length || (t.offNth || []).length));
    document.getElementById('off-days-fld').hidden = !weekOff;
    document.getElementById('routine-title').textContent = weekOff ? 'Days off & holidays' : 'Holidays';
    bb.hidden = !(canBreak || hasBreaks); rb.hidden = !(canOff || hasOff); hint.hidden = true;
    bb.classList.toggle('needs', !canBreak); rb.classList.remove('needs');
    document.getElementById('breaks-need').hidden = canBreak;
    document.getElementById('off-need').hidden = true;
    if (!t) {
      document.getElementById('breaks-list').innerHTML = ''; document.getElementById('holiday-list').innerHTML = '';
      renderOffDays(null);
      updateSummaries(); return;
    }
    var bl = document.getElementById('breaks-list'); bl.innerHTML = '';
    store.all().filter(function (k) { return k.parentId === t.id; }).sort(function (a, b) { return a.due < b.due ? -1 : 1; }).forEach(function (k) {
      var li = document.createElement('li');
      li.innerHTML = '<span></span><button type="button" class="mini-x">✕</button>';
      li.firstChild.textContent = k.title + ' · ' + clock(k);
      li.lastChild.setAttribute('aria-label', 'Remove ' + k.title);
      li.lastChild.addEventListener('click', function () { runManual({ type: 'removeBreak', id: k.id }); renderExtras(); });
      bl.appendChild(li);
    });
    renderOffDays(t);
    var hl = document.getElementById('holiday-list'); hl.innerHTML = '';
    (t.skipDates || []).slice().sort().forEach(function (key) {
      var p = key.split('-'), d = new Date(+p[0], +p[1] - 1, +p[2]);
      var li = document.createElement('li');
      li.innerHTML = '<span></span><button type="button" class="mini-x">✕</button>';
      li.firstChild.textContent = d.toLocaleDateString(locale(), { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
      li.lastChild.setAttribute('aria-label', 'Remove holiday ' + li.firstChild.textContent);
      li.lastChild.addEventListener('click', function () { runManual({ type: 'removeHoliday', id: t.id, date: key }); renderExtras(); });
      hl.appendChild(li);
    });
    updateSummaries();
  }

  /* days off: tap the days (Mon ... Sun); each is "Every week", or tap which weeks of the month (1st - 4th) */
  var WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  function offRuleOf(t) {
    var map = {};   // weekday -> 'every' or [weeks]
    (t.offDays || []).forEach(function (d) { map[d] = 'every'; });
    (t.offNth || []).forEach(function (r) { if (map[r.wd] !== 'every') map[r.wd] = (map[r.wd] || []).concat(r.n); });
    return map;
  }
  function saveOffRule(map) {
    var rule = { days: [], nth: [] };
    Object.keys(map).forEach(function (k) {
      var wd = Number(k), v = map[k];
      if (v === 'every') rule.days.push(wd); else if (v && v.length) rule.nth.push({ n: v.slice().sort(), wd: wd });
    });
    if (!ensureSaved()) return;
    runManual({ type: 'offRule', id: editId, days: rule.days, nth: rule.nth });
    renderOffDays(store.get(editId));
    updateSummaries();
  }
  function renderOffDays(t) {
    var chips = document.getElementById('off-days'), weeks = document.getElementById('off-weeks');
    if (!chips) return;
    var map = t ? offRuleOf(t) : {};
    chips.innerHTML = ''; weeks.innerHTML = '';
    [1, 2, 3, 4, 5, 6, 0].forEach(function (wd) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'day-chip'; b.textContent = WEEKDAY_NAMES[wd].slice(0, 3);
      b.setAttribute('aria-pressed', map[wd] ? 'true' : 'false'); b.setAttribute('aria-label', WEEKDAY_NAMES[wd] + ' off');
      b.addEventListener('click', function () { if (map[wd]) delete map[wd]; else map[wd] = 'every'; saveOffRule(map); });
      chips.appendChild(b);
    });
    // for each day off: Every week, or 1st / 2nd / 3rd / 4th
    Object.keys(map).map(Number).sort(function (a, b) { return (a || 7) - (b || 7); }).forEach(function (wd) {
      var row = document.createElement('div'); row.className = 'week-row';
      var name = document.createElement('span'); name.className = 'week-day'; name.textContent = WEEKDAY_NAMES[wd];
      row.appendChild(name);
      [['every', 'Every week'], [1, '1st'], [2, '2nd'], [3, '3rd'], [4, '4th']].forEach(function (w) {
        var on = w[0] === 'every' ? map[wd] === 'every' : Array.isArray(map[wd]) && map[wd].indexOf(w[0]) >= 0;
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'week-chip'; b.textContent = w[1]; b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.setAttribute('aria-label', WEEKDAY_NAMES[wd] + ': ' + w[1]);
        b.addEventListener('click', function () {
          if (w[0] === 'every') map[wd] = 'every';
          else {
            var list = Array.isArray(map[wd]) ? map[wd].slice() : [];
            var i = list.indexOf(w[0]);
            if (i >= 0) list.splice(i, 1); else list.push(w[0]);
            map[wd] = list.length ? list : 'every';
          }
          saveOffRule(map);
        });
        row.appendChild(b);
      });
      weeks.appendChild(row);
    });
  }
  /* the short summaries on the folded sections: "Every day · 30 min before", "2 breaks", "Sun + 2nd & 4th Sat · 1 holiday" */
  function updateSummaries() {
    if (!editDlg) return;
    var f = editDlg.querySelector('form'), t = editId && store.get(editId);
    markRepeat(f);
    var kids = t ? store.all().filter(function (k) { return k.parentId === t.id; }).length : 0;
    document.getElementById('sum-breaks').textContent = kids ? (kids === 1 ? '1 break' : kids + ' breaks') : 'None';
    var hol = t ? (t.skipDates || []).length : 0, offTxt = '';
    if (t) {
      var ord = function (n) { return n === -1 ? 'last' : n + (['th', 'st', 'nd', 'rd'][n] || 'th'); };
      offTxt = (t.offDays || []).map(function (d) { return WEEKDAY_NAMES[d].slice(0, 3); })
        .concat((t.offNth || []).map(function (r) { return r.n.map(ord).join(' & ') + ' ' + WEEKDAY_NAMES[r.wd].slice(0, 3); })).join(', ');
    }
    document.getElementById('sum-off').textContent = (offTxt || 'None') + (hol ? ' · ' + hol + (hol === 1 ? ' holiday' : ' holidays') : '');
    document.getElementById('sum-note').textContent = f.note.value ? f.note.value.slice(0, 40) + (f.note.value.length > 40 ? '…' : '') : 'None';
  }

  (function () {
    var kindSel = document.getElementById('break-kind');
    if (!kindSel) return;
    var nameIn = document.getElementById('break-name'), st = document.getElementById('break-start'), en = document.getElementById('break-end');
    var DEFAULTS = { 'Lunch break': ['13:00', '13:30'], 'Tea break': ['16:00', '16:15'], 'Break': ['11:00', '11:15'] };
    kindSel.addEventListener('change', function () {
      nameIn.hidden = kindSel.value !== 'custom';
      if (DEFAULTS[kindSel.value]) { st.value = DEFAULTS[kindSel.value][0]; en.value = DEFAULTS[kindSel.value][1]; }
      if (!nameIn.hidden) nameIn.focus();
    });
    document.getElementById('break-add').addEventListener('click', function () {
      var title = kindSel.value === 'custom' ? (nameIn.value.trim() || 'Break') : kindSel.value;
      if (!ensureSaved()) return;
      runManual({ type: 'addBreak', id: editId, title: title, start: st.value, end: en.value });
      renderExtras();
    });

    ['repeat', 'remind', 'alarm', 'note'].forEach(function (n) {
      var el = editDlg && editDlg.querySelector('form')[n];
      if (el) el.addEventListener(n === 'note' ? 'input' : 'change', updateSummaries);
    });
    // type the holidays: "25 to 31 dec", "1 jan", "26, 27 jan" (read like voice); Enter adds them
    var ht = document.getElementById('holiday-text');
    if (ht) ht.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault(); e.stopPropagation();
      var v = ht.value.trim().replace(/[–—]/g, ' to ').replace(/\s+-\s+|(\d)\s*-\s*(\d)/g, function (m0, a, b) { return a ? a + ' to ' + b : ' to '; });
      if (!v) return;
      if (!ensureSaved()) return;
      var task = store.get(editId);
      var res = assistant.handle('holiday ' + v + ' for ' + task.title);
      if (!/^Done/.test(res.say)) res = assistant.handle('holiday on ' + v + ' for ' + task.title);
      lastResult = { changedId: res.changedId || null, highlightIds: res.highlightIds || [] };
      showReply(res.say, res.kind); addLog('holiday ' + v, res.say); render();
      if (/^Done/.test(res.say)) ht.value = '';
      renderExtras();
    });
    document.getElementById('holiday-add').addEventListener('click', function () {
      var v = document.getElementById('holiday-date').value;
      if (!v) { document.getElementById('holiday-date').focus(); return; }
      if (!ensureSaved()) return;
      // one day, several days, or a range (1st to 10th): each day becomes a holiday
      var hd = document.getElementById('holiday-date'), ds = (hd.dataset.dates || '').split(',').filter(Boolean), days = [v];
      if (hd.dataset.mode === 'dates' && ds.length) days = ds;
      if (hd.dataset.mode === 'range' && ds.length === 2) {
        days = [];
        for (var cur = new Date(ds[0] + 'T00:00'), endD = new Date(ds[1] + 'T00:00'); cur <= endD && days.length < 62; cur.setDate(cur.getDate() + 1)) days.push(isoDay(cur));
      }
      days.forEach(function (day) { runManual({ type: 'addHoliday', id: editId, date: day }); });
      if (days.length > 1) showReply('Added ' + days.length + ' holidays to "' + (store.get(editId) || {}).title + '".', 'success');
      if (VT.pickers) VT.pickers.setMulti(hd, 'one');
      hd.value = '';
      renderExtras();
    });
  })();

  if (editDlg) {
    var cancelB = document.getElementById('edit-cancel'), closeB = document.getElementById('edit-close');
    if (cancelB) cancelB.addEventListener('click', function () { editDlg.close(); });
    if (closeB) closeB.addEventListener('click', function () { editDlg.close(); });
    editDlg.querySelector('form').addEventListener('submit', function (e) {
      e.preventDefault();
      var f = e.target;
      editDlg.close();
      var patch = whenPatch(f, { title: f.title.value, time: f.time.value, end: f.end.value, description: f.note.value, remind: f.remind.value, alarm: f.alarm.checked });
      runManual(editMode === 'add' ? { type: 'add', patch: patch } : { type: 'edit', id: editId, patch: patch });
    });
  }

  var addMore = document.getElementById('add-more');
  if (addMore) addMore.addEventListener('click', function () {
    var typed = typeBox.value.trim(), ad = document.getElementById('add-date'), at = document.getElementById('add-time');
    openAdd();
    var f = editDlg.querySelector('form');
    if (typed) f.title.value = typed;
    if (ad.value) { W.mode = 'dates'; W.dates = [ad.value]; W.howLong = 'once'; W.view = new Date(ad.value + 'T00:00'); whenDraw(); renderExtras(); }
    if (at.value) { f.time.value = at.value; }
    typeBox.value = ''; ad.value = ''; at.value = '';
  });
  setTimeout(drawSimpleAssist, 0);
  var newTask = document.getElementById('new-task');
  if (newTask) newTask.addEventListener('click', function () {
    if (typeBox.value.trim()) { typeForm.requestSubmit ? typeForm.requestSubmit() : typeForm.dispatchEvent(new Event('submit', { cancelable: true })); return; }
    openAdd();
  });
  var exList = document.getElementById('examples');
  if (exList) exList.addEventListener('click', function (e) {
    var li = e.target.closest('li'); if (!li) return;
    typeBox.value = li.textContent.replace(/^[“"]|[”"]$/g, '');
    var d = exList.closest('details'); if (d) d.open = false;
    typeBox.focus();
  });
  // the real time arrived from the internet: redraw with it
  window.addEventListener('vt-clock', function () { render(); drawSimpleAssist(); });
  /* the Assistant: a section that opens from its button (remembered); opens by itself when the mic starts */
  var ASSIST_KEY = 'voice-todo.assist';
  function assistOpen() { return document.body.classList.contains('assist-open'); }
  function setAssist(open, focus) {
    document.body.classList.toggle('assist-open', !!open);
    var tg = document.getElementById('assist-toggle');
    if (tg) { tg.setAttribute('aria-expanded', String(!!open)); if (open) tg.classList.remove('has-new'); }
    try { localStorage.setItem(ASSIST_KEY, open ? 'open' : 'closed'); } catch (e) { /* not saved */ }
    if (open) { scrollChat(); var log = document.querySelector('.sbottom .sassist-body'); if (log) log.scrollTop = log.scrollHeight; if (focus) typeBox.focus(); }
  }
  (function () {
    var saved = null; try { saved = localStorage.getItem(ASSIST_KEY); } catch (e) { /* none */ }
    setAssist(saved === 'open', false);
    var tg = document.getElementById('assist-toggle'), cl = document.getElementById('assist-close');
    if (tg) tg.addEventListener('click', function () { setAssist(!assistOpen(), true); });
    if (cl) cl.addEventListener('click', function () { setAssist(false); if (tg) tg.focus(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && assistOpen() && window.matchMedia('(max-width: 960px)').matches && !(editDlg && editDlg.open)) setAssist(false);
    });
    // a click on an empty part of the page closes it (not on tasks, buttons, inputs, menus or the form)
    document.addEventListener('click', function (e) {
      if (!assistOpen() || (editDlg && editDlg.open)) return;
      var t = e.target;
      if (!t || !t.closest || !document.documentElement.contains(t)) return;   // (a click below the page lands on <html>: that counts too)
      if (t.closest('#sbottom, #assist-toggle, .srow, button, a, input, select, textarea, label, summary, details, dialog, .status-menu, .picker-pop, .toast, .toasts, .remind-menu, .lang-menu, .topbar')) return;
      setAssist(false);
    });
  })();
  var showDoneBtn = document.getElementById('show-done');
  if (showDoneBtn) showDoneBtn.addEventListener('click', function () { showDone = !showDone; render(); });
  var showMissedBtn = document.getElementById('show-missed');
  if (showMissedBtn) showMissedBtn.addEventListener('click', function () { showMissed = !showMissed; render(); });
  var sMore = document.getElementById('sassist-more');
  if (sMore) sMore.addEventListener('click', function () {
    var log = document.getElementById('sassist-log'); log.hidden = !log.hidden;
    sMore.setAttribute('aria-expanded', String(!log.hidden)); drawSimpleAssist();
  });

  /* click somewhere else and things close by themselves */
  if (editDlg) {
    // the form: a click on the dark area around it (the dialog itself, not its content) closes it
    var downOnBackdrop = false;
    editDlg.addEventListener('pointerdown', function (e) { downOnBackdrop = e.target === editDlg; });
    editDlg.addEventListener('click', function (e) {
      if (e.target !== editDlg || !downOnBackdrop) return;
      var r = editDlg.getBoundingClientRect();
      var inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (!inside) editDlg.close();
    });
  }
  document.addEventListener('click', function (e) {
    // "Things You Can Say"
    Array.prototype.forEach.call(document.querySelectorAll('details.examples[open]'), function (d) { if (!d.contains(e.target)) d.open = false; });
    // a card's open details: a click outside that card closes them
    if (expanded.length && !(editDlg && editDlg.open) && !e.target.closest('.task[data-id="' + expanded[0] + '"], .srow[data-key="' + expanded[0] + '"]') && !e.target.closest('.toast, .toasts')) {
      expanded = []; render();
    }
  });

  var quickAdd = document.getElementById('quick-add'), quickBox = document.getElementById('quick-add-box');
  if (quickAdd) quickAdd.addEventListener('submit', function (e) {
    e.preventDefault();
    var v = quickBox.value.trim();
    if (!v) return;
    quickBox.value = '';
    // it is a new task: "add" in front unless it already says it
    var t = nlu.fixTypos(v);
    onFinalSpeech(/^(?:add|create|new|make|remind)\b/i.test(t) ? t : 'add ' + t);
    quickBox.focus();
  });
  /* theme: Auto (follows the computer) -> Light -> Dark, remembered in this browser */
  var themeBtn = document.getElementById('theme-btn');
  function themeNow() { try { var t = localStorage.getItem('voice-todo.theme'); return t === 'dark' || t === 'light' ? t : 'auto'; } catch (e) { return 'auto'; } }
  function applyTheme(t) {
    if (t === 'auto') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', t);
    try { if (t === 'auto') localStorage.removeItem('voice-todo.theme'); else localStorage.setItem('voice-todo.theme', t); } catch (e) { /* not saved */ }
    if (themeBtn) {
      themeBtn.dataset.mode = t;
      var label = t === 'auto' ? 'Theme: Auto (follows your computer)' : t === 'light' ? 'Theme: Light' : 'Theme: Dark';
      themeBtn.title = label + ' · click to change'; themeBtn.setAttribute('aria-label', label);
    }
  }
  if (themeBtn) {
    applyTheme(themeNow());
    themeBtn.addEventListener('click', function () { var t = themeNow(); applyTheme(t === 'auto' ? 'light' : t === 'light' ? 'dark' : 'auto'); });
  }

  /* the language dropdown */
  var langBtn = document.getElementById('lang-btn'), langMenu = document.getElementById('lang-switch');
  function closeLangMenu(focusBtn) { if (!langMenu || langMenu.hidden) return; langMenu.hidden = true; langBtn.setAttribute('aria-expanded', 'false'); if (focusBtn) langBtn.focus(); }
  if (langBtn && langMenu) {
    langBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      langMenu.hidden = !langMenu.hidden;
      langBtn.setAttribute('aria-expanded', langMenu.hidden ? 'false' : 'true');
      if (!langMenu.hidden) { var sel = langMenu.querySelector('[aria-pressed="true"]') || langMenu.querySelector('button'); sel.focus(); }
    });
    Array.prototype.forEach.call(langMenu.querySelectorAll('button'), function (b) { b.addEventListener('click', function () { closeLangMenu(false); }); });
    langMenu.addEventListener('keydown', function (e) {
      var items = Array.prototype.slice.call(langMenu.querySelectorAll('button')), i = items.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); closeLangMenu(true); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
    });
    document.addEventListener('click', function (e) { if (!langMenu.contains(e.target) && e.target !== langBtn) closeLangMenu(false); });
  }

  var undoBtn = document.getElementById('undo-btn');
  if (undoBtn) undoBtn.addEventListener('click', function () { onFinalSpeech('undo'); });
  var clearBtn = document.getElementById('search-clear');
  if (clearBtn) clearBtn.addEventListener('click', function () { onFinalSpeech('clear search'); });
  var remindBtn = document.getElementById('remind-btn'), remindMenu = document.getElementById('remind-menu');
  var PREF_KEYS = ['reminders', 'breakReminders', 'holidayReminders', 'morningBrief'];
  function updateRemindBtn() {
    if (!remindBtn) return;
    var p = assistant.prefs(), any = PREF_KEYS.some(function (k) { return p[k]; });
    remindBtn.setAttribute('aria-pressed', any ? 'true' : 'false');
    remindBtn.title = any ? 'Reminders' : 'Reminders are off';
    if (remindMenu) {
      PREF_KEYS.forEach(function (k) { var c = remindMenu.querySelector('input[name="' + k + '"]'); if (c) c.checked = !!p[k]; });
      var sel = remindMenu.querySelector('select[name="remindBefore"]'); if (sel) sel.value = String(p.remindBefore);
    }
  }
  if (remindBtn && remindMenu) {
    remindBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      remindMenu.hidden = !remindMenu.hidden;
      remindBtn.setAttribute('aria-expanded', remindMenu.hidden ? 'false' : 'true');
      updateRemindBtn();
      if (!remindMenu.hidden) { var first = remindMenu.querySelector('input'); if (first) first.focus(); }
    });
    PREF_KEYS.forEach(function (k) {
      var c = remindMenu.querySelector('input[name="' + k + '"]');
      if (c) c.addEventListener('change', function () { var res = assistant.setPref(k, c.checked); showReply(res.say, res.kind); addLog('✋', res.say); updateRemindBtn(); });
    });
    var leadSel = remindMenu.querySelector('select[name="remindBefore"]');
    if (leadSel) leadSel.addEventListener('change', function () { var res = assistant.setPref('remindBefore', leadSel.value); showReply(res.say, res.kind); updateRemindBtn(); });
    document.addEventListener('click', function (e) { if (!remindMenu.hidden && !remindMenu.contains(e.target) && e.target !== remindBtn) { remindMenu.hidden = true; remindBtn.setAttribute('aria-expanded', 'false'); } });
    remindMenu.addEventListener('keydown', function (e) { if (e.key === 'Escape') { remindMenu.hidden = true; remindBtn.setAttribute('aria-expanded', 'false'); remindBtn.focus(); } });
    updateRemindBtn();
  }
  // ← / → (and Home / End) move between the To do / Missed / Completed tabs
  ui.tabs.forEach(function (tab, i) {
    tab.addEventListener('keydown', function (e) {
      var k = e.key, n = ui.tabs.length, to = null;
      if (k === 'ArrowRight') to = (i + 1) % n; else if (k === 'ArrowLeft') to = (i - 1 + n) % n; else if (k === 'Home') to = 0; else if (k === 'End') to = n - 1;
      if (to === null) return;
      e.preventDefault();
      activeTab = ui.tabs[to].dataset.tab; render(); ui.tabs[to].focus();
    });
  });

  /* ---------- typing instead of speaking ---------- */

  var typeForm = document.getElementById('type-form'), typeBox = document.getElementById('type-box');

  /* suggestions while typing: commands, and your own task names after "delete", "mark", "find"… */
  var suggestBox = document.getElementById('type-suggest'), suggestions = [], suggestAt = -1;
  var COMMANDS = [
    'add ', 'add … tomorrow at 9 am', 'add … every day at 7 am', 'add … before monday',
    'delete ', 'mark … as done', 'mark … as not done', 'rename … to …', 'move … to tomorrow',
    'find ', 'find tasks for tomorrow', "find today's tasks", 'find late tasks', 'find completed tasks',
    "what's next?", 'what should i do today?', 'plan tomorrow', 'when am i free today?', 'which time is good for …',
    'show my tasks', 'show missed tasks', 'show completed tasks', 'clear search', 'undo',
    'how am i doing?', 'any clashes?', 'stop reminders', 'turn on reminders', 'remind me 30 minutes before',
    'holiday on … ', 'every sunday off', 'when is my next holiday?', 'help'
  ];
  var TASK_VERBS = /^(delete|remove|mark|complete|finish|done with|reopen|rename|move|edit|change|update|find|search for|search|where is|did i)\s+(.*)$/i;
  function buildSuggestions(text) {
    var t = text.toLowerCase().replace(/\s+/g, ' ');
    if (!t.trim()) return [];
    var out = [];
    var m = t.match(TASK_VERBS);
    if (m) {
      // "delete g" -> "delete Gym", "mark mi" -> "mark Buy milk as done"
      var verb = m[1], rest = m[2].trim();
      var tasks = store.ordered(new Date()).filter(function (x) { return /^(?:reopen|mark)$/.test(verb) || !x.completed; });
      tasks.filter(function (x) { return !rest || x.title.toLowerCase().indexOf(rest) >= 0 || x.title.toLowerCase().split(' ').some(function (w) { return w.indexOf(rest) === 0; }); })
        .slice(0, 5).forEach(function (x) {
          var name = x.title.toLowerCase();
          out.push(verb === 'mark' ? 'mark ' + name + (x.completed ? ' as not done' : ' as done')
            : verb === 'rename' ? 'rename ' + name + ' to '
            : verb === 'move' ? 'move ' + name + ' to tomorrow'
            : verb === 'did i' ? 'did i ' + name + '?'
            : verb + ' ' + name);
        });
    }
    COMMANDS.forEach(function (c) { if (out.length < 6 && c.indexOf(t) === 0 && c !== t) out.push(c); });
    if (out.length < 3) COMMANDS.forEach(function (c) { if (out.length < 6 && c.indexOf(t) > 0 && out.indexOf(c) < 0 && t.length >= 3) out.push(c); });
    return out.slice(0, 6);
  }
  function showSuggestions() {
    if (!suggestBox) return;
    suggestions = buildSuggestions(typeBox.value);
    suggestAt = -1;
    suggestBox.innerHTML = '';
    suggestions.forEach(function (s, i) {
      var li = document.createElement('li');
      li.id = 'sugg-' + i; li.setAttribute('role', 'option'); li.textContent = s;
      li.addEventListener('mousedown', function (e) { e.preventDefault(); acceptSuggestion(i, true); });
      suggestBox.appendChild(li);
    });
    suggestBox.hidden = !suggestions.length;
    typeBox.setAttribute('aria-expanded', suggestions.length ? 'true' : 'false');
  }
  function hideSuggestions() { if (suggestBox) { suggestBox.hidden = true; typeBox.setAttribute('aria-expanded', 'false'); typeBox.removeAttribute('aria-activedescendant'); } suggestAt = -1; }
  function highlightSuggestion(i) {
    suggestAt = i;
    Array.prototype.forEach.call(suggestBox.children, function (li, j) { li.setAttribute('aria-selected', j === i ? 'true' : 'false'); });
    if (i >= 0) typeBox.setAttribute('aria-activedescendant', 'sugg-' + i); else typeBox.removeAttribute('aria-activedescendant');
  }
  /** Puts a suggestion in the box; one without "…" or a trailing space can be sent right away. */
  function acceptSuggestion(i, clicked) {
    var s = suggestions[i];
    if (!s) return;
    var blank = s.indexOf('…');
    typeBox.value = blank >= 0 ? s.slice(0, blank) : s;
    typeBox.focus();
    if (blank >= 0) typeBox.setSelectionRange(blank, blank);
    hideSuggestions();
    if (clicked && blank < 0 && !/ $/.test(s)) typeForm.requestSubmit();
    else showSuggestions();
  }
  Array.prototype.forEach.call(document.querySelectorAll('#chat-starters .starter'), function (st) {
    st.addEventListener('click', function () { typeBox.value = st.textContent; typeForm.requestSubmit ? typeForm.requestSubmit() : typeForm.dispatchEvent(new Event('submit', { cancelable: true })); });
  });
  if (typeBox) {
    typeBox.addEventListener('input', showSuggestions);
    typeBox.addEventListener('blur', function () { setTimeout(hideSuggestions, 150); });
    typeBox.addEventListener('keydown', function (e) {
      if (!suggestBox || suggestBox.hidden) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); highlightSuggestion((suggestAt + 1) % suggestions.length); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); highlightSuggestion((suggestAt - 1 + suggestions.length) % suggestions.length); }
      else if (e.key === 'Tab' && suggestions.length) { e.preventDefault(); acceptSuggestion(suggestAt >= 0 ? suggestAt : 0, false); }
      else if (e.key === 'Enter' && suggestAt >= 0) { e.preventDefault(); acceptSuggestion(suggestAt, true); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hideSuggestions(); }
    });
  }

  if (typeForm) {
    typeForm.addEventListener('submit', function (e) {
      e.preventDefault();
      hideSuggestions();
      var text = typeBox.value.trim();
      if (!text) return;
      typeBox.value = '';
      // the box says "Add new task": plain words are a new task; commands, questions and answers go as they are
      var t = nlu.fixTypos(text);
      var intent = (nlu.parseCommand(t, new Date()) || {}).intent;
      var ad = document.getElementById('add-date'), at = document.getElementById('add-time');
      var picked = !!((ad && ad.value) || (at && at.value));
      var hasVerb = /^(?:add|create|new|make|remind)\b/i.test(t);
      if ((intent === 'unknown' || picked) && !assistant.hasPending() && !hasVerb) t = 'add ' + t;
      if (picked && /^(?:add|create|new|make|remind)\b/i.test(t)) {
        // the picked date and time go with the words: "add pay bill on December 12 at 5:30 pm"
        if (ad.value) { var dd = new Date(ad.value + 'T00:00'); t += ' on ' + dd.toLocaleDateString('en-US', { month: 'long', day: 'numeric' }) + (dd.getFullYear() !== new Date().getFullYear() ? ' ' + dd.getFullYear() : ''); }
        if (at.value) { var hm = at.value.split(':'), hh = +hm[0]; t += ' at ' + ((hh % 12) || 12) + ':' + hm[1] + (hh >= 12 ? ' pm' : ' am'); }
        ad.value = ''; at.value = '';
      }
      inputSource = 'typed';
      onFinalSpeech(t);   // spelling mistakes fixed, then understood exactly like speech
      typeBox.focus();
    });
  }

  function fmtStamp(iso) {
    var d = new Date(iso);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ', ' + nlu.formatTime(d);
  }

  function locale() { return lang() === 'hi' ? 'hi-IN' : lang() === 'gu' ? 'gu-IN' : 'en-US'; }
  function shortDate(d, withYear) {
    var o = { weekday: 'short', month: 'short', day: 'numeric' };      // "Mon, Dec 14": the day name with the date
    if (withYear) o.year = 'numeric';
    return new Date(d).toLocaleDateString(locale(), o);
  }
  function dayName(wd, long) { return new Date(2026, 0, 4 + wd).toLocaleDateString(locale(), { weekday: long ? 'long' : 'short' }); } // Jan 4 2026 = Sunday
  function ordinal(n) { return n === -1 ? 'last' : n + (['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th'); }
  // "10 AM – 7 PM" / "6 PM"
  function clock(task) {
    if (!task.due || !task.dueHasTime) return '';
    return nlu.formatTime(new Date(task.due)) + (task.dueEnd ? ' – ' + nlu.formatTime(new Date(task.dueEnd)) : '');
  }
  function skipped(task, d) {
    var key = d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
    if ((task.skipDates || []).indexOf(key) >= 0 || (task.offDays || []).indexOf(d.getDay()) >= 0) return true;
    return (task.offNth || []).some(function (r) { return nlu.isNthWeekday(d, r.n, r.wd); });
  }
  /** The next day a repeating task really happens (holidays and days off skipped). */
  function nextRun(task) {
    var d = new Date(task.due), guard = 0;
    while (skipped(task, d) && ++guard < 400) {
      var n = nlu.nextOccurrence(d.toISOString(), task.repeat, d, task.repeatDays, { nth: task.repeatNth, monthDay: task.monthDay });
      if (!n) break;
      d = n;
    }
    return d;
  }
  function dueState(dueIso, hasTime, now) {
    var d = new Date(dueIso);
    var endOfDue = hasTime ? d : new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    if (endOfDue < now) return 'overdue';
    return nlu.startOfDay(d).getTime() === nlu.startOfDay(now).getTime() ? 'today' : '';
  }

  function taskItem(task, number, now) {
    var li = document.createElement('li');
    li.className = 'task' + (task.completed ? ' completed' : '');
    li.dataset.id = task.id;
    if (lastResult.highlightIds.indexOf(task.id) >= 0) li.classList.add('highlight');
    if (lastResult.changedId === task.id) li.classList.add('flash');

    var num = document.createElement('span'); num.className = 'num'; num.textContent = number; num.title = 'Say “task number ' + number + '”';
    var check = document.createElement('button');
    check.type = 'button'; check.className = 'check';
    // the tile shows what kind of task it is; hover (or done) shows the tick
    var KIND_ICON = {
      repeat: '<path d="M17 3l3 3-3 3"/><path d="M4 11V9a3 3 0 0 1 3-3h13"/><path d="M7 21l-3-3 3-3"/><path d="M20 13v2a3 3 0 0 1-3 3H4"/>',
      time: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
      date: '<rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
      goal: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1" fill="currentColor"/>',
      none: '<path d="M4 13l2.5-7.5h11L20 13v5.5H4z"/><path d="M4 13h4.5l1 2h5l1-2H20"/>'
    };
    var kind = task.repeat ? 'repeat' : task.goal ? 'goal' : task.due && task.dueHasTime ? 'time' : task.due ? 'date' : 'none';
    check.innerHTML = '<svg class="kind" viewBox="0 0 24 24" aria-hidden="true">' + KIND_ICON[kind] + '</svg>' + ICON_CHECK.replace('<svg ', '<svg class="tick" ');
    check.setAttribute('aria-label', (task.completed ? 'Mark not done: ' : 'Mark done: ') + task.title);
    check.title = task.completed ? 'Mark as not done' : 'Mark as done';
    check.addEventListener('click', function () { runManual({ type: 'toggle', id: task.id }); });
    var body = document.createElement('div'); body.className = 'body';

    // title + badges (Routine / Goal / Deadline / Today / Overdue)
    var head = document.createElement('div'); head.className = 'head';
    var h = document.createElement('p'); h.className = 'title'; h.textContent = task.title;
    h.tabIndex = 0; h.setAttribute('role', 'button'); h.title = 'Click to rename';
    h.setAttribute('aria-label', 'Rename ' + task.title);
    h.addEventListener('click', function () { renameInline(h, task); });
    h.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); renameInline(h, task); } });
    var badges = document.createElement('div'); badges.className = 'badges';
    function badge(key, cls) { var b = document.createElement('span'); b.className = 'badge ' + cls; b.textContent = L(key); badges.appendChild(b); }
    var state = '';
    if (!task.completed && task.due) state = dueState(task.repeat ? nextRun(task).toISOString() : task.due, task.dueHasTime, now);
    if (task.repeat) badge('badge_repeat', 'repeat');
    // holiday coming: "Holiday today" / "Holiday tomorrow"
    var nextOff = task.repeat && !task.completed ? assistant.upcomingOff(task, 1)[0] : null;
    if (nextOff && /^today/.test(nextOff.label)) badge('badge_offToday', 'goal');
    else if (nextOff && /^tomorrow/.test(nextOff.label)) badge('badge_offTomorrow', 'goal');
    else if (task.goal) badge('badge_goal', 'goal');
    else if (task.deadline) badge('badge_deadline', 'deadline');
    var missedN = (task.missedDates || []).length;
    if (task.missed && !task.completed) badge('badge_missed', 'overdue');
    else if (state === 'overdue') badge('badge_late', 'overdue');
    else if (state === 'today') badge('badge_today', 'today');
    if (missedN && !task.completed) { var mb = document.createElement('span'); mb.className = 'badge overdue'; mb.textContent = missedN + (missedN === 1 ? ' missed day' : ' missed days'); badges.appendChild(mb); }
    if (task.completed && task.completedLate) badge('badge_doneLate', 'deadline');
    // Edit / Delete by hand (mouse or keyboard)
    var tools = document.createElement('div'); tools.className = 'tools';
    var editB = document.createElement('button'); editB.type = 'button'; editB.className = 'tool'; editB.innerHTML = ICON_EDIT + '<span class="tl">Edit</span>';
    editB.setAttribute('aria-label', 'Edit ' + task.title); editB.title = 'Edit';
    editB.addEventListener('click', function () { openEdit(task.id); });
    var delB = document.createElement('button'); delB.type = 'button'; delB.className = 'tool danger'; delB.innerHTML = ICON_TRASH + '<span class="tl">Delete</span>';
    delB.setAttribute('aria-label', 'Delete ' + task.title); delB.title = 'Delete';
    delB.addEventListener('click', function () { runManual({ type: 'delete', id: task.id }); });
    var moreB = document.createElement('button'); moreB.type = 'button'; moreB.className = 'tool more';
    moreB.innerHTML = '<span class="tl">' + (expanded.indexOf(task.id) >= 0 ? 'Hide details' : 'More details') + '</span>';
    var isOpen = expanded.indexOf(task.id) >= 0;
    moreB.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    moreB.setAttribute('aria-label', (isOpen ? 'Hide details of ' : 'Show details of ') + task.title); moreB.title = 'Details';
    moreB.addEventListener('click', function () {
      var i = expanded.indexOf(task.id);
      if (i >= 0) expanded.splice(i, 1); else expanded = [task.id];   // opening one closes the one opened before
      render();
      var again = document.querySelector('.task[data-id="' + task.id + '"] .tool.more'); if (again) again.focus();
    });
    tools.appendChild(editB); tools.appendChild(delB);
    var side = document.createElement('div'); side.className = 'side';

    head.appendChild(h); head.appendChild(side);
    body.appendChild(head);
    // bottom line: time / repeat chips and More details on the left, Edit · Delete on the right
    var chips = document.createElement('div'); chips.className = 'chips';
    var foot = document.createElement('div'); foot.className = 'card-foot';
    foot.appendChild(chips); foot.appendChild(tools);
    body.appendChild(foot);

    // labelled rows
    var dl = document.createElement('dl'); dl.className = 'rows';
    function row(key, value, cls) {
      if (!value) return;
      var dt = document.createElement('dt'); dt.textContent = L(key);
      var dd = document.createElement('dd');
      if (cls) dd.className = cls;
      if (typeof value === 'string') dd.textContent = value; else dd.appendChild(value);
      dl.appendChild(dt); dl.appendChild(dd);
    }
    var uiLang = lang() === 'mix' ? 'en' : lang();
    if (task.repeat) {
      // "Every day · 10 AM – 7 PM" — never "Today" for a routine
      // "Every day at 6 AM", "Weekdays (Mon–Fri), 10 AM – 7 PM", "Every Sunday · Any time"
      var rt = VT.i18n.repeatText(task, uiLang, true);
      var whenRow = !task.dueHasTime ? rt + ' · ' + L('anyTime')
        : uiLang === 'en' ? rt + (task.dueEnd ? ', ' + clock(task) : ' at ' + clock(task))
        : rt + ' · ' + clock(task);
      row('row_when', whenRow);
      if (!task.completed) {
        var nx = nextRun(task);
        // "Mon, Dec 7 · 10 AM": the day name and the date, then the time
        row('row_next', shortDate(nx) + (task.dueHasTime ? ' · ' + nlu.formatTime(nx) : ''), state);
      }
    } else if (task.due) {
      var whenTxt = cap(VT.i18n.formatDue(task.due, task.dueHasTime, now, lang())) + (task.dueEnd && task.dueHasTime ? ' – ' + nlu.formatTime(new Date(task.dueEnd)) : '');
      if (task.deadline) {
        // "Before Monday (Dec 7)"
        var dayTxt = VT.i18n.formatDue(task.due, task.dueHasTime, now, lang());
        whenTxt = uiLang === 'en' ? L(task.deadline === 'before' ? 'before' : 'by') + ' ' + dayTxt + (/\d/.test(dayTxt) ? '' : ' (' + shortDate(task.due) + ')')
          : dayTxt + ' ' + L(task.deadline === 'before' ? 'before' : 'by');
      }
      row('row_when', whenTxt, task.completed ? '' : state);
    } else row('row_when', L('noDate'), 'sub');

    if (task.goal) {
      var left = Math.max(0, Math.round((nlu.startOfDay(new Date(task.due)) - nlu.startOfDay(now)) / 86400000));
      row('row_goal', cap(L('daysLeft', { n: left })), left <= 3 && !task.completed ? 'today' : '');
    }

    // breaks live inside their task: "Lunch break · 1 PM – 1:30 PM"
    var kids = store.all().filter(function (k) { return k.parentId === task.id; });
    if (kids.length) {
      var ul = document.createElement('ul');
      kids.sort(function (a, b) { return a.due < b.due ? -1 : 1; }).forEach(function (k) {
        var item = document.createElement('li'); item.textContent = k.title + ' · ' + clock(k); ul.appendChild(item);
      });
      row('row_breaks', ul);
    }

    if (task.repeat) {
      // regular days off ("Sun, 2nd & 4th Sat") and upcoming one-time holidays ("Dec 25, Jan 1")
      var off = (task.offDays || []).map(function (wd) { return dayName(wd); })
        .concat((task.offNth || []).map(function (r) { return r.n.map(ordinal).join(' & ') + ' ' + dayName(r.wd); }));
      // days off as small chips: [Sun] [2nd & 4th Sat]
      var offBox = document.createElement('span'); offBox.className = 'val-chips';
      off.forEach(function (o) { var c = document.createElement('span'); c.className = 'val-chip'; c.textContent = o; offBox.appendChild(c); });
      if (off.length) row('row_off', offBox);
      if (nextOff) row('row_nextOff', uiLang === 'en' ? cap(nextOff.label) : shortDate(nextOff.date) + ' (' + dayName(nextOff.date.getDay()) + ')', /^(?:today|tomorrow)/.test(nextOff.label) ? 'holiday' : '');
      var today0 = nlu.startOfDay(now);
      var hol = (task.skipDates || []).map(function (k) { var p = k.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); })
        .filter(function (d) { return d >= today0; }).sort(function (a, b) { return a - b; });
      row('row_holidays', hol.slice(0, 4).map(function (d) { return shortDate(d); }).join(', ') + (hol.length > 4 ? ' +' + (hol.length - 4) : ''));
      if (task.repeatUntil) row('row_ends', shortDate(task.repeatUntil, true));
    }
    if (missedN) {
      // "3 days · Dec 1, Dec 2, Dec 3" (the latest few)
      var md = task.missedDates.map(function (k) { var p = k.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }).sort(function (a, b) { return a - b; });
      row('row_missed', L('missedDays', { n: missedN }) + ' · ' + md.slice(-5).map(function (d) { return shortDate(d); }).join(', ') + (md.length > 5 ? ' …' : ''), 'overdue');
    }
    if (task.missed && task.missedAt) row('row_missed', fmtStamp(task.missedAt), 'overdue');
    if (task.description) row('row_note', task.description);
    // click the "When" value to change the time
    var whenDd = dl.querySelector('dd');
    if (whenDd) { whenDd.classList.add('editable'); whenDd.title = 'Click to change the time'; whenDd.addEventListener('click', function () { openEdit(task.id, 'date'); }); }
    var extendB = null;
    if (task.missed && !task.completed) {
      extendB = document.createElement('button'); extendB.type = 'button'; extendB.className = 'extend';
      extendB.textContent = '+2 days to finish';
      extendB.addEventListener('click', function () { runManual({ type: 'extend', id: task.id, days: 2 }); });
    }
    // the chips: when, repeat, breaks, note (the full rows open with ▾)
    var chip = function (text, cls, title) { var c = document.createElement('span'); c.className = 'mchip ' + (cls || ''); c.textContent = text; if (title) c.title = title; chips.appendChild(c); };
    var whenFirst = dl.querySelector('dd');
    if (whenFirst) {
      chip(whenFirst.textContent, 'when ' + (whenFirst.className.indexOf('overdue') >= 0 ? 'late' : whenFirst.className.indexOf('today') >= 0 ? 'today' : ''), 'Click to change the time');
      // the time chip opens the form at the date (mouse or Enter)
      var wc = chips.lastChild;
      wc.tabIndex = 0; wc.setAttribute('role', 'button'); wc.setAttribute('aria-label', 'Change the time of ' + task.title);
      wc.addEventListener('click', function () { openEdit(task.id, 'date'); });
      wc.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); openEdit(task.id, 'date'); } });
    }
    // a holiday today: say so instead of the time
    if (nextOff && /^today/.test(nextOff.label) && chips.lastChild) {
      chips.lastChild.textContent = 'Holiday today' + (nextOff.reason && nextOff.reason !== 'holiday' ? ' (' + nextOff.reason + ')' : '');
      chips.lastChild.className = 'mchip when holiday';
    }
    // breaks: "On lunch break · until 1:30 PM", then "Next: Tea break 4 PM", then "Breaks done for today"
    var kids = store.all().filter(function (k) { return k.parentId === task.id; });
    if (kids.length) {
      var todayKids = task.completed || (nextOff && /^today/.test(nextOff.label)) ? [] : kids.map(function (k) {
        var at = assistant.occurrenceOn ? assistant.occurrenceOn(k, now) : null;
        return at ? { k: k, s: at.getTime(), e: at.getTime() + (k.dueEnd ? new Date(k.dueEnd) - new Date(k.due) : 15 * 60000) } : null;
      }).filter(Boolean).sort(function (a, b) { return a.s - b.s; });
      var nowMs = now.getTime(), on = todayKids.filter(function (x) { return x.s <= nowMs && nowMs < x.e; })[0];
      var next = todayKids.filter(function (x) { return x.s > nowMs; })[0];
      if (on) chip('On ' + on.k.title.toLowerCase() + ' · until ' + nlu.formatTime(new Date(on.e)), 'onbreak', 'Break now');
      else if (next) chip('Next: ' + next.k.title + ' ' + nlu.formatTime(new Date(next.s)), '', 'Next break');
      else if (todayKids.length) chip('Breaks done for today', '', 'Breaks');
      else chip(kids.length === 1 ? '1 break' : kids.length + ' breaks', '', 'Breaks');
    }
    if (task.repeat && task.repeat !== 'dates' && task.repeatUntil && !task.completed) chip('Until ' + shortDate(task.repeatUntil), 'until', 'Last day it repeats');
    if (task.description) chip('Note', 'note', task.description);
    tools.insertBefore(moreB, tools.firstChild);
    chips.appendChild(badges);   // status badges sit with the time chip, one row   // card actions at the bottom: More Details · Edit · Delete
    var details = document.createElement('div'); details.className = 'details';
    details.hidden = !isOpen;
    details.appendChild(dl);
    if (extendB) body.appendChild(extendB);
    body.appendChild(details);

    var ts = document.createElement('p'); ts.className = 'stamp';
    ts.textContent = L('created') + ' ' + fmtStamp(task.createdAt) + (task.updatedAt !== task.createdAt ? ' · ' + L('updated') + ' ' + fmtStamp(task.updatedAt) : '') +
      (task.completed && task.completedAt ? ' · ' + L('done') + ' ' + fmtStamp(task.completedAt) : '');
    details.appendChild(ts);
    li.appendChild(num); li.appendChild(check); li.appendChild(body);
    return li;
  }

  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

  var activeTab = 'todo', lastFilterKey = '', expanded = [];
  /* ---------- the simple list: checkbox, name (click to edit), × ---------- */
  /** The small time pill: Today / Tomorrow + time; later days show the day and date ("Tue, Jan 12 · 4:30 PM").
   *  Repeating tasks show their next day, the time and the repeat ("Mon, Dec 7 · 10 AM – 7 PM · Every day"). */
  function simpleWhen(task, now) {
    if (!task.due) return task.repeat ? VT.i18n.repeatText(task, 'en', true) : '';
    var d = task.repeat && !task.completed ? nextRun(task) : new Date(task.due);
    var t0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()), d0 = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    var days = Math.round((d0 - t0) / 864e5);
    var day = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days === -1 ? 'Yesterday'
      : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) + (d.getFullYear() !== now.getFullYear() ? ', ' + d.getFullYear() : '');
    var parts = [day];
    if (task.dueHasTime) parts.push(task.repeat ? clockAt(task, d) : clock(task));
    if (task.repeat) parts.push(VT.i18n.repeatText(task, 'en', true));
    return parts.join(' · ');
  }
  /** "10 AM – 7 PM" for a repeating task on day d. */
  function clockAt(task, d) {
    var st = new Date(task.due), s1 = new Date(d); s1.setHours(st.getHours(), st.getMinutes(), 0, 0);
    if (!task.dueEnd) return nlu.formatTime(s1);
    var len = new Date(task.dueEnd) - st;
    return nlu.formatTime(s1) + ' – ' + nlu.formatTime(new Date(s1.getTime() + len));
  }
  var showDone = false, showMissed = false;
  var SECTION_NAMES = { late: 'Late', missed: 'Missed', today: 'Today', tomorrow: 'Tomorrow', upcoming: 'Upcoming', goal: 'Goals', someday: 'Someday' };
  var SECTION_ORDER = ['late', 'missed', 'today', 'tomorrow', 'upcoming', 'goal', 'someday'];
  var LATE_LIMIT = 18 * 3600e3;                 // 18 hours after its time (or end time, or the end of its day): missed
  function lateLimitOf(t) {
    if (!t || !t.due) return null;
    var d = new Date(t.due), end;
    if (t.dueHasTime && !t.dueEnd) return new Date(d.getTime() + LATE_LIMIT);       // one time ("gym at 7")
    if (t.dueHasTime) end = new Date(d.getTime() + (((new Date(t.dueEnd).getHours() * 60 + new Date(t.dueEnd).getMinutes()) - (d.getHours() * 60 + d.getMinutes()) + 1440) % 1440) * 60e3);
    else end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    return new Date(end.getTime() + LATE_LIMIT);
  }
  // missed days of a routine: this month (it starts again each month), and month by month for its history
  function missedInMonth(t, now) {
    var pre = now.getFullYear() + '-' + (now.getMonth() + 1) + '-';
    return (t.missedDates || []).filter(function (k) { return k.indexOf(pre) === 0; }).length;
  }
  function missedByMonth(t) {
    var by = {};
    (t.missedDates || []).forEach(function (k) { var p = k.split('-'), m = p[0] + '-' + p[1]; by[m] = (by[m] || 0) + 1; });
    return Object.keys(by).sort(function (a, b) { var x = a.split('-'), y = b.split('-'); return (y[0] - x[0]) || (y[1] - x[1]); }).map(function (m) {
      var p = m.split('-'), d = new Date(+p[0], +p[1] - 1, 1), thisYear = +p[0] === new Date().getFullYear();
      return { label: d.toLocaleDateString('en-US', thisYear ? { month: 'short' } : { month: 'short', year: 'numeric' }), n: by[m] };
    });
  }
  // logged in, tapped before the end time: "Work ends at 7 PM. Log out early?"
  function logoutMenu(anchor, task, endD) {
    closeStatusMenu();
    var m = document.createElement('div'); m.className = 'status-menu makeup-menu logout-menu'; m.setAttribute('role', 'dialog');
    var head = document.createElement('p'); head.className = 'sm-head';
    head.textContent = '"' + task.title + '" runs until ' + clockOf(endD) + '. End it now?';
    m.appendChild(head);
    var sub = document.createElement('p'); sub.className = 'sm-sub'; sub.textContent = 'Ending early counts as complete, with short time (yellow).'; m.appendChild(sub);
    var row = document.createElement('div'); row.className = 'mu-acts';
    var yes = document.createElement('button'); yes.type = 'button'; yes.className = 'btn primary lo-yes'; yes.textContent = 'End now';
    yes.addEventListener('click', function () { closeStatusMenu(); runManual({ type: 'logout', id: task.id }); });
    var no = document.createElement('button'); no.type = 'button'; no.className = 'btn ghost lo-no'; no.textContent = 'Not now';
    no.addEventListener('click', function () { closeStatusMenu(); anchor.focus(); });
    row.appendChild(yes); row.appendChild(no); m.appendChild(row);
    document.body.appendChild(m);
    var r = anchor.getBoundingClientRect();
    m.style.left = Math.min(window.innerWidth - m.offsetWidth - 8, Math.max(8, r.left - 6)) + 'px';
    var top = r.bottom + 6;
    if (top + m.offsetHeight > window.innerHeight - 8) top = Math.max(8, r.top - m.offsetHeight - 6);
    m.style.top = top + 'px';
    no.focus();                                    // the safe choice has the focus
    m.addEventListener('keydown', function (e) { if (e.key === 'Escape') { closeStatusMenu(); anchor.focus(); } });
  }
  // "3 missed days" on a goal: ask, then add them after its last day
  function makeUpMenu(anchor, task, n) {
    closeStatusMenu();
    var m = document.createElement('div'); m.className = 'status-menu makeup-menu'; m.setAttribute('role', 'dialog');
    var head = document.createElement('p'); head.className = 'sm-head';
    head.textContent = n + (n === 1 ? ' missed day' : ' missed days') + '. Add ' + n + ' extra ' + (n === 1 ? 'day' : 'days') + ' to complete the goal?';
    m.appendChild(head);
    var end = new Date(task.repeatUntil).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    var sub = document.createElement('p'); sub.className = 'sm-sub'; sub.textContent = 'Now it ends ' + end + '.'; m.appendChild(sub);
    var row = document.createElement('div'); row.className = 'mu-acts';
    var yes = document.createElement('button'); yes.type = 'button'; yes.className = 'btn primary mu-add'; yes.textContent = '+ Add ' + n + (n === 1 ? ' day' : ' days');
    yes.addEventListener('click', function () { closeStatusMenu(); runManual({ type: 'makeUp', id: task.id }); });
    var no = document.createElement('button'); no.type = 'button'; no.className = 'btn ghost mu-no'; no.textContent = 'Not now';
    no.addEventListener('click', function () { closeStatusMenu(); });
    row.appendChild(yes); row.appendChild(no); m.appendChild(row);
    document.body.appendChild(m);
    var r = anchor.getBoundingClientRect();
    m.style.left = Math.min(window.innerWidth - m.offsetWidth - 8, Math.max(8, r.left - 6)) + 'px';
    var top = r.bottom + 6;
    if (top + m.offsetHeight > window.innerHeight - 8) top = Math.max(8, r.top - m.offsetHeight - 6);
    m.style.top = top + 'px';
    yes.focus();
    m.addEventListener('keydown', function (e) { if (e.key === 'Escape') { closeStatusMenu(); anchor.focus(); } });
  }
  // missed days of a goal with an end that are not yet added back to its end
  function makeUpOf(t) {
    if (!t || !t.repeat || !t.repeatUntil || t.repeat === 'dates') return 0;
    var from = new Date(t.createdAt || t.due || Date.now()), until = new Date(t.repeatUntil);
    var span = Math.round((new Date(until.getFullYear(), until.getMonth(), until.getDate()) - new Date(from.getFullYear(), from.getMonth(), from.getDate())) / 864e5) + 1;
    if (span < 3) return 0;                                           // a 1 or 2 day thing: no extra days
    var done = t.madeUpDates || [];
    return (t.missedDates || []).filter(function (k) { return done.indexOf(k) < 0; }).length;
  }
  function syncMakeUp(t) {
    var bar = document.getElementById('makeup-bar'); if (!bar) return;
    var n = makeUpOf(t);
    bar.hidden = !n;
    if (!n) return;
    var end = new Date(t.repeatUntil).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    document.getElementById('makeup-text').textContent = n + (n === 1 ? ' missed day' : ' missed days') + ' · the goal ends ' + end;
    var b = document.getElementById('makeup-btn');
    b.textContent = '+ Add ' + n + (n === 1 ? ' day' : ' days') + ' to the end';
    b.onclick = function () { var id = t.id; runManual({ type: 'makeUp', id: id }); editDlg.close(); openEdit(id); };
  }
  function clockOf(d) { return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(':00 ', ' ').replace(/\s(?=[AP]M)/, '\u00a0'); }
  /** One row: round checkbox, name (click to edit), a small time pill; details and delete on hover. */
  function simpleRow(task, number, now, asNext) {
    var full = taskItem(task, number, now);                 // the full card, so every detail is the same as before
    var t00 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var doneTodayRoutine = !asNext && !!(task.repeat && !task.completed && task.lastDoneAt && new Date(task.lastDoneAt).getTime() >= t00);
    var li = document.createElement('li'); li.className = 'srow' + (task.completed || doneTodayRoutine ? ' done' : '') + (task.missed ? ' late' : '');
    li.dataset.id = task.id; li.dataset.key = task.id + (asNext ? ':next' : '');
    if (lastResult.changedId === task.id) li.classList.add('flash');
    if (lastResult.highlightIds.indexOf(task.id) >= 0) li.classList.add('highlight');
    var line = document.createElement('div'); line.className = 'sline';
    var cb = document.createElement('input'); cb.type = 'checkbox'; cb.className = 'scheck'; cb.checked = !!task.completed || doneTodayRoutine;
    if (task.completed || doneTodayRoutine) { cb.dataset.done = '1'; cb.title = 'Done. To undo, open the task and use "Mark as not done".'; }
    cb.setAttribute('aria-label', (task.completed || doneTodayRoutine ? 'Done: ' : 'Mark done: ') + task.title);
    // status from the time: done on time (✓ green) · done 15+ min late (✓ orange) · 15+ min past and not done (Late)
    // · the day has passed and not done (✕ Missed)
    var GRACE = 15 * 60e3, dueD = task.due ? new Date(task.due) : null;
    // a time range (10 AM – 7 PM) is late only after its end
    var endD = dueD && task.dueEnd && task.dueHasTime ? new Date(dueD.getTime() + (((new Date(task.dueEnd).getHours() * 60 + new Date(task.dueEnd).getMinutes()) - (dueD.getHours() * 60 + dueD.getMinutes()) + 1440) % 1440) * 60e3) : dueD;
    var day0 = function (d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
    var doneLate = !!(task.completed && !task.onTime && (task.lateDone || (dueD && task.completedAt &&
      (task.dueHasTime ? new Date(task.completedAt) - endD > GRACE : day0(new Date(task.completedAt)) > day0(dueD)))));
    // a shift (start and end time, like 10 AM - 7 PM): log in from the start, log out from the end
    var isShift = !!(dueD && task.dueHasTime && task.dueEnd) && !asNext;
    var loginD = task.loginAt ? new Date(task.loginAt) : null;
    var loggedIn = isShift && !task.completed && !doneTodayRoutine && !!loginD && day0(loginD) === day0(dueD);
    // a shift with no login by its end: absent = missed (red ✕); during the shift no red !, a late login is still possible
    var absent = isShift && !task.completed && !doneTodayRoutine && !loggedIn && now >= endD;
    var limitD = lateLimitOf(task), pastLimit = !!(limitD && now >= limitD && !task.repeat);
    var missedNow = !task.completed && !loggedIn && (absent || task.missed || !!(dueD && !task.repeat && day0(dueD) < day0(now)) || pastLimit);
    // one time, no end ("gym at 7"): no red "late"; after 15 minutes the circle asks Complete, Done (late) or Missed (for 18 hours)
    var single = !!(dueD && task.dueHasTime && !task.dueEnd) && !asNext;
    var lateNow = !task.completed && !missedNow && !loggedIn && !isShift && !single && !!(dueD && task.dueHasTime && now - endD > GRACE);
    var choose = single && !task.completed && !doneTodayRoutine && !missedNow && now - dueD > GRACE;
    var passed = (missedNow || lateNow || choose) && !doneTodayRoutine && !asNext;
    if (loggedIn) { li.classList.add('is-in'); if (task.loginLate) li.classList.add('in-late'); }
    if (doneTodayRoutine && task.lastDoneLate) li.classList.add('done-late');
    if (asNext) {                                  // the next one of a routine already done today: shown, not tickable yet
      cb.disabled = true; li.classList.add('is-next');
      cb.title = 'The next one: it can be ticked on its day';
    }
    if (missedNow) li.classList.add('is-missed'); else if (lateNow) li.classList.add('is-late');
    if (doneLate) li.classList.add('done-late');
    // too early: it can be ticked from its time (a date-only task from its day; no date: any time)
    var startAt = dueD ? (task.dueHasTime ? dueD : new Date(day0(dueD))) : null;
    var tooEarly = !task.completed && !doneTodayRoutine && !asNext && startAt && now < startAt;
    cb.addEventListener('click', function (e) {
      if (cb.dataset.done === '1') {                         // done stays done: un-done only from Edit
        e.preventDefault();
        showReply('"' + task.title + '" is done. To mark it not done, open it and use "Mark as not done".', 'hint');
        return;
      }
      if (tooEarly) {
        e.preventDefault();
        var when0 = simpleWhen(task, new Date());
        showReply('Not yet: "' + task.title + '" is ' + (when0 ? when0.replace(/^(Today|Tomorrow)/, function (m) { return m.toLowerCase(); }).replace(' · ', ' at ').split(' · ')[0] : 'later') + '. You can tick it off from then.', 'error');
        li.classList.remove('nope'); void li.offsetWidth; li.classList.add('nope');
        return;
      }
      if (isShift && !passed && !doneTodayRoutine) {          // a shift: log in, then log out at its end
        e.preventDefault();
        if (!loggedIn) { runManual({ type: 'login', id: task.id }); return; }
        if (now < endD) { logoutMenu(cb, task, endD); return; }     // before the end: ask first (log out early = short time)
        runManual({ type: 'logout', id: task.id });
        return;
      }
      if (!passed) return;                                   // due now: a plain tick
      e.preventDefault();
      if (missedNow && pastLimit) {                           // more than 18 hours: it stays missed
        showReply('"' + task.title + '" was missed. It stays as missed.', 'hint');
        li.classList.remove('nope'); void li.offsetWidth; li.classList.add('nope');
        return;
      }
      if (choose) { statusMenu(cb, task, false, 'choose'); return; }
      statusMenu(cb, task, missedNow && !(task.repeat && absent));   // a routine shift missed: Done (late) or Missed
    });
    if (tooEarly) cb.title = 'Not yet: it can be ticked from ' + (task.dueHasTime ? 'its time' : 'its day');
    else if (loggedIn) cb.title = 'Started at ' + clockOf(loginD) + ': it ends by itself at ' + clockOf(endD) + ' (tap only to end early)';
    else if (isShift && !task.completed && !doneTodayRoutine && !passed) cb.title = 'Tap to start';
    if (loggedIn) cb.setAttribute('aria-label', 'Started: ' + task.title);
    cb.addEventListener('change', function () {
      if (tooEarly) { cb.checked = false; return; }
      if (!passed) runManual({ type: 'toggle', id: task.id });
    });
    var body = document.createElement('div'); body.className = 'sbody';
    // the name and its time together: one line, one click (opens Edit, where everything can change)
    var main = document.createElement('div'); main.className = 'smain'; main.tabIndex = 0; main.setAttribute('role', 'button');
    main.title = 'Edit';
    main.addEventListener('click', function () { openEdit(task.id); });
    main.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); openEdit(task.id); } });
    var name = document.createElement('span'); name.className = 'sname'; name.textContent = task.title;
    main.appendChild(name);
    body.appendChild(main);
    var wasShift = !!(dueD && task.dueHasTime && task.dueEnd);
    var st = absent ? ['Missed', 'st-missed'] : task.completed ? (wasShift ? (doneLate ? [task.lateWhy === 'short' ? 'Complete (short time)' : 'Complete (late)', 'st-late'] : ['Complete', 'st-done']) : doneLate ? ['Done late', 'st-late'] : null) : loggedIn ? (task.loginLate ? ['Started late', 'st-late'] : null) : missedNow ? ['Missed', 'st-missed'] : lateNow ? ['Late', 'st-due'] : null;
    if (st) { var sw = document.createElement('span'); sw.className = 'sstatus ' + st[1]; sw.textContent = st[0]; body.appendChild(sw); }
    if (task.description) { var note = document.createElement('span'); note.className = 'snote'; note.textContent = task.description; body.appendChild(note); }
    var meta = document.createElement('div'); meta.className = 'smeta';
    var w = simpleWhen(task, now);
    var when = document.createElement('span'); when.className = 'swhen' + (w ? '' : ' none');
    when.textContent = w || 'Set date';
    main.setAttribute('aria-label', 'Edit ' + task.title + (w ? ', ' + w : ''));
    if (!task.completed && !asNext && full.querySelector('.badge.overdue')) when.classList.add('overdue');
    var grp = store.groupOf(task, now);
    when.classList.add('g-' + grp);
    when.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M9 3v4M15 3v4"/></svg>';
    var wt = document.createElement('span'); wt.textContent = w || 'Set date'; when.appendChild(wt);
    if (!w) when.classList.add('none');
    if (loggedIn) { when.textContent = 'Started ' + clockOf(loginD) + ' · ends ' + clockOf(endD); when.classList.add('logged-in'); }
    if (doneTodayRoutine) {
      when.textContent = (wasShift ? 'Complete today' : 'Done today') + (task.lastDoneLate ? (task.lastDoneWhy === 'short' ? ' (short time)' : ' (late)') : ''); when.classList.add('routine-next');
      var off = full.querySelector('.badge.goal');
      if (off && /holiday/i.test(off.textContent)) { var ht = document.createElement('span'); ht.className = 'stag goal hol-next'; ht.textContent = off.textContent; main.appendChild(when); main.appendChild(ht); }
    }
    if (w) main.appendChild(when);
    var holTag = main.querySelector('.hol-next'); if (holTag) main.appendChild(holTag);   // "Done today" first, then "Holiday tomorrow"
    if (task.repeat) { var rp = document.createElement('span'); rp.className = 'srepeat'; rp.title = 'Repeats'; rp.textContent = '↻'; meta.appendChild(rp); }
    Array.prototype.forEach.call(full.querySelectorAll('.badge'), function (bd) {
      if (/\b(?:today|repeat|overdue)\b/.test(bd.className) || /late|missed/i.test(bd.textContent)) return;   // the section, ↻ and the status word already say these
      if (asNext && /holiday/i.test(bd.textContent)) return;           // shown with "Done today" instead
      var tag = document.createElement('span'); tag.className = 'stag ' + bd.className.replace('badge', '').trim(); tag.textContent = bd.textContent;
      meta.appendChild(tag);
    });
    var noEnd = !!(task.repeat && !task.repeatUntil);
    var md = noEnd ? missedInMonth(task, now) : (task.missedDates || []).length;
    var mu = asNext ? 0 : makeUpOf(task);
    if (md && !task.completed) {
      // a goal with an end: the missed days can be added back to its end (click: asks first)
      var mt = document.createElement(mu ? 'button' : 'span'); mt.className = 'stag overdue' + (mu ? ' smakeup' : '');
      mt.textContent = md + (noEnd ? ' missed this month' : md === 1 ? ' missed day' : ' missed days') + (mu ? ' ＋' : '');
      if (mu) {
        mt.type = 'button'; mt.title = 'Add extra days to complete the goal';
        mt.addEventListener('click', function (e) { e.stopPropagation(); makeUpMenu(mt, task, mu); });
      }
      meta.appendChild(mt);
    }
    if (meta.childNodes.length) body.appendChild(meta);
    var more = document.createElement('button'); more.type = 'button'; more.className = 'smore';
    var rowKey = task.id + (asNext ? ':next' : '');                      // the same task twice (done today + next): each row on its own
    var isOpen = expanded.indexOf(rowKey) >= 0;
    // "More": the full details on the row (When, Next, Days off, Breaks, Holidays, tags, missed days, created)
    more.textContent = isOpen ? 'Less' : 'More…'; more.title = isOpen ? 'Hide details' : 'Show details';
    more.setAttribute('aria-expanded', String(isOpen)); more.setAttribute('aria-label', (isOpen ? 'Hide details of ' : 'Show details of ') + task.title);
    more.addEventListener('click', function () {
      var k = expanded.indexOf(rowKey);
      if (k >= 0) expanded.splice(k, 1); else expanded = [rowKey];
      render();
    });
    var x = document.createElement('button'); x.type = 'button'; x.className = 'sdel';
    x.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>';
    x.setAttribute('aria-label', 'Delete ' + task.title); x.title = 'Delete';
    x.addEventListener('click', function () { runManual({ type: 'delete', id: task.id }); });
    // More and delete together in one small pill on the card
    var acts = document.createElement('div'); acts.className = 'sactions';
    acts.appendChild(more); acts.appendChild(x);
    var yellow = task.completed ? doneLate : doneTodayRoutine && task.lastDoneLate;
    var why = task.completed ? task.lateWhy : task.lastDoneWhy;
    var tipText = asNext ? 'Next one: tick it on its day'
      : task.completed || doneTodayRoutine ? 'Complete' + (yellow ? (why === 'short' ? ' · short time' : ' · late') : '')
      : loggedIn ? 'Started ' + clockOf(loginD) + (task.loginLate ? ' (late)' : '') + ' · ends ' + clockOf(endD)
      : absent ? 'Missed · not started' : missedNow ? 'Missed · not completed' : choose ? 'Tap: complete, late or missed' : lateNow ? 'Late · tap to choose' : tooEarly ? 'Not yet'
      : isShift ? (now - dueD > GRACE ? 'Tap to start (late)' : 'Tap to start') : 'Tap when done';
    var tip = document.createElement('span'); tip.className = 'stip'; tip.setAttribute('aria-hidden', 'true'); tip.textContent = tipText;
    if (window.matchMedia && window.matchMedia('(hover: hover)').matches) cb.removeAttribute('title');   // one label on hover, not two
    line.appendChild(cb); line.appendChild(tip); line.appendChild(body); line.appendChild(acts);
    li.appendChild(line);
    // a click anywhere on the card opens Edit (the circle, More…, delete and the open details keep their own job)
    li.addEventListener('click', function (e) {
      if (e.target.closest('.scheck, .smore, .sdel, .sdetails, .extend, .status-menu, .smakeup')) return;
      if (e.target.closest('.smain')) return;              // (the name already opens Edit)
      openEdit(task.id);
    });
    var ext = full.querySelector('.extend');
    if (ext) li.appendChild(ext);
    if (isOpen) {
      var det = full.querySelector('.details');
      if (det) {
        det.hidden = false; det.className = 'sdetails';
        var hist = missedByMonth(task);
        if (hist.length) {
          var hl = document.createElement('p'); hl.className = 'smissed-hist';
          var hb = document.createElement('b'); hb.textContent = 'Missed by month: '; hl.appendChild(hb);
          hl.appendChild(document.createTextNode(hist.map(function (h) { return h.label + ' ' + h.n + (h.n === 1 ? ' day' : ' days'); }).join(' · ')));
          det.appendChild(hl);
        }
        // the tags (Holiday today, Goal, Completed late…) sit at the top of the details
        var tags = full.querySelectorAll('.badge');
        if (tags.length) {
          var tg = document.createElement('div'); tg.className = 'stags';
          Array.prototype.forEach.call(tags, function (bd) { var t = document.createElement('span'); t.className = 'stag ' + bd.className.replace('badge', '').trim(); t.textContent = bd.textContent; tg.appendChild(t); });
          det.insertBefore(tg, det.firstChild);
        }
        li.appendChild(det);
      }
    }
    return li;
  }
  /** The little menu on a task whose time has passed: Done, Missed, or more time. */
  function statusMenu(anchor, task, isMissed, mode) {
    if (isMissed === undefined) isMissed = task.missed;
    closeStatusMenu();
    var m = document.createElement('div'); m.className = 'status-menu'; m.setAttribute('role', 'menu');
    var items = mode === 'choose' ? [['ontime', '✓', 'Complete'], ['late', '✓', 'Done (late)'], ['miss', '✕', 'Missed']]
      : isMissed ? [['late', '✓', 'Done (late)']]
      : [['done', '✓', 'Done'], ['miss', '✕', 'Missed']];
    var head = document.createElement('p'); head.className = 'sm-head';
    head.textContent = mode === 'choose' ? 'Mark "' + task.title + '" as:' : isMissed ? 'Missed: did you do it after all?' : 'Time is up: did you do it?';
    m.appendChild(head);
    items.forEach(function (it) {
      if (!it) return;
      if (it[0] === 'sep') { var hr = document.createElement('p'); hr.className = 'sm-sub'; hr.textContent = 'Give more time'; m.appendChild(hr); return; }
      var b = document.createElement('button'); b.type = 'button'; b.className = 'sm-item sm-' + it[0]; b.setAttribute('role', 'menuitem');
      b.innerHTML = '<span class="sm-ic"></span><span></span>'; b.firstChild.textContent = it[1]; b.lastChild.textContent = it[2];
      b.addEventListener('click', function () {
        closeStatusMenu();
        if (it[0] === 'done') runManual({ type: 'done', id: task.id });
        else if (it[0] === 'ontime') runManual({ type: 'done', id: task.id, onTime: true });
        else if (it[0] === 'late') runManual({ type: 'done', id: task.id, late: true });
        else if (it[0] === 'miss') runManual({ type: 'miss', id: task.id });
        else runManual({ type: 'extend', id: task.id, days: it[0] === 'ext7' ? 7 : it[0] === 'ext2' ? 2 : 1 });
      });
      m.appendChild(b);
    });
    document.body.appendChild(m);
    var r = anchor.getBoundingClientRect();
    m.style.left = Math.min(window.innerWidth - m.offsetWidth - 8, Math.max(8, r.left - 6)) + 'px';
    var top = r.bottom + 6;
    if (top + m.offsetHeight > window.innerHeight - 8) top = Math.max(8, r.top - m.offsetHeight - 6);
    m.style.top = top + 'px';
    var first = m.querySelector('button'); if (first) first.focus();
    m.addEventListener('keydown', function (e) { if (e.key === 'Escape') { closeStatusMenu(); anchor.focus(); } });
  }
  function closeStatusMenu() { var old = document.querySelector('.status-menu'); if (old) old.remove(); }
  document.addEventListener('mousedown', function (e) { if (!e.target.closest('.status-menu') && !e.target.closest('.scheck') && !e.target.closest('.smakeup')) closeStatusMenu(); }, true);

  function renderSimple() {
    var list = document.getElementById('simple-list');
    if (!list || document.querySelector('#simple-list input.rename, #done-simple input.rename')) return;   // editing a name: wait
    var now = new Date(), view = assistant.getView();
    var ordered = store.ordered(now), numberOf = {};
    ordered.forEach(function (t, i) { numberOf[t.id] = i + 1; });
    var all = ordered.filter(function (t) { return !t.draft; });
    var visible = view.resultIds ? all.filter(function (t) { return view.resultIds.indexOf(t.id) >= 0; }) : all;
    var t0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var routineDone = function (t) { return t.repeat && !t.completed && t.lastDoneAt && new Date(t.lastDoneAt).getTime() >= t0; };
    var open = visible.filter(function (t) { return !t.completed && !routineDone(t); }), done = visible.filter(function (t) { return t.completed; });
    var doneToday = done.filter(function (t) { return t.completedAt && new Date(t.completedAt).getTime() >= t0; });
    var doneOlder = done.filter(function (t) { return doneToday.indexOf(t) < 0; });
    function sectionOfDone(t) {
      if (!t.due) return 'someday';
      var d = new Date(t.due), k = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      return k <= t0 ? 'today' : k === t0 + 864e5 ? 'tomorrow' : 'upcoming';
    }
    // sections: Past due, Overdue, Today, Tomorrow, Upcoming, Goals, Someday (each with + to add there)
    var groups = {};
    // late or missed today stays under Today; once its day is over it leaves the list ("Show late & missed")
    var pastOpen = [];
    open.forEach(function (t) {
      var g = store.groupOf(t, now); if (g === 'done') g = 'today';
      if (g === 'late' || g === 'missed') {
        var dd0 = t.due ? new Date(t.due) : null, dk = dd0 ? new Date(dd0.getFullYear(), dd0.getMonth(), dd0.getDate()).getTime() : null;
        if (dk === null || dk < t0) { pastOpen.push(t); return; }
        g = dk === t0 ? 'today' : dk === t0 + 864e5 ? 'tomorrow' : 'upcoming';
      }
      (groups[g] = groups[g] || []).push(t);
    });
    var doneIn = {};
    doneToday.forEach(function (t) { var g = sectionOfDone(t); (doneIn[g] = doneIn[g] || []).push(t); });
    visible.filter(routineDone).forEach(function (t) { (doneIn.today = doneIn.today || []).push(t); });   // today's routine, done
    var nextOf = {};
    visible.filter(routineDone).forEach(function (t) {                       // …and its next one where it belongs (Mon, Dec 7 → Upcoming)
      var nr = nextRun(t), k = new Date(nr.getFullYear(), nr.getMonth(), nr.getDate()).getTime();
      var g = k === t0 ? 'today' : k === t0 + 864e5 ? 'tomorrow' : 'upcoming';
      (groups[g] = groups[g] || []).push(t); nextOf[t.id] = true;
    });
    list.innerHTML = '';
    SECTION_ORDER.forEach(function (g) {
      var items = groups[g], finished = doneIn[g] || [];
      if (!items && !finished.length) return;                           // only sections that have tasks; nearest first
      // each section is a column on a wide screen: heading + its rows
      var box = document.createElement('li'); box.className = 'sgroup g-' + g;
      var head = document.createElement('div'); head.className = 'ssec s-' + g;
      var h = document.createElement('h2'); h.textContent = SECTION_NAMES[g];
      if (g === 'today' || g === 'tomorrow') {
        var dd = new Date(now); if (g === 'tomorrow') dd.setDate(dd.getDate() + 1);
        var sub = document.createElement('span'); sub.className = 'ssec-date';
        sub.textContent = dd.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
        h.appendChild(sub);
      }
      // "2 – 1 left": all the tasks of the section, and how many are not done yet
      var total = (items ? items.length : 0) + finished.length, leftN = items ? items.length : 0;
      var n = document.createElement('span'); n.className = 'ssec-n' + (leftN ? '' : ' all-done');
      n.textContent = total + ' – ' + (leftN ? leftN + ' left' : 'all done');
      n.title = total + (total === 1 ? ' task' : ' tasks') + ', ' + (leftN ? leftN + ' left to do' : 'all done');
      head.appendChild(h); head.appendChild(n);
      if (g !== 'late' && g !== 'missed') {
        var plus = document.createElement('button'); plus.type = 'button'; plus.className = 'sec-add'; plus.textContent = '+';
        plus.title = 'Add to ' + SECTION_NAMES[g]; plus.setAttribute('aria-label', 'Add a task to ' + SECTION_NAMES[g]);
        plus.addEventListener('click', function () { addInSection(g); });
        head.appendChild(plus);
      }
      box.appendChild(head);
      var rows = document.createElement('ul'); rows.className = 'sgroup-rows';
      (items || []).forEach(function (t) { rows.appendChild(simpleRow(t, numberOf[t.id], now, !!nextOf[t.id])); });
      finished.forEach(function (t) { rows.appendChild(simpleRow(t, numberOf[t.id], now)); });
      if (!items && !finished.length) { var none = document.createElement('li'); none.className = 'snone'; none.textContent = 'Nothing yet'; rows.appendChild(none); }
      box.appendChild(rows);
      list.appendChild(box);
    });
    // completed: hidden until asked
    var dl = document.getElementById('done-simple'), sd = document.getElementById('show-done');
    dl.innerHTML = '';
    var openDone = showDone || view.filter === 'completed';
    doneOlder.forEach(function (t) { dl.appendChild(simpleRow(t, numberOf[t.id], now)); });
    sd.hidden = !doneOlder.length;
    sd.textContent = (openDone ? 'Hide completed' : 'Show completed') + ' (' + doneOlder.length + ')';
    dl.hidden = !openDone || !doneOlder.length;
    var ml = document.getElementById('missed-simple'), sm = document.getElementById('show-missed');
    if (ml && sm) {
      ml.innerHTML = '';
      var openMissed = showMissed || view.filter === 'missed' || view.filter === 'late' || view.filter === 'overdue';
      pastOpen.forEach(function (t) { ml.appendChild(simpleRow(t, numberOf[t.id], now)); });
      sm.hidden = !pastOpen.length;
      sm.textContent = (openMissed ? 'Hide late & missed' : 'Show late & missed') + ' (' + pastOpen.length + ')';
      ml.hidden = !openMissed || !pastOpen.length;
    }
    var left = all.filter(function (t) { return !t.completed; }).length;
    var cnt = document.getElementById('simple-count'); if (cnt) cnt.textContent = left;
    var dueToday = (groups.today || []).length, late = pastOpen.length;
    var sum = document.getElementById('simple-sum');
    var todayTxt = now.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
    if (sum) { sum.textContent = ''; sum.hidden = true; }      // no line under the title: Today shows its date, each section its count
    var empty = document.getElementById('simple-empty');
    empty.hidden = visible.length > 0;
    empty.innerHTML = view.resultIds ? 'Nothing matches.' : 'No tasks yet. Type or say one, or <button type="button" class="empty-add" id="empty-add">add a task</button> with date and time.';
    var ea = document.getElementById('empty-add'); if (ea) ea.onclick = function () { openAdd(); };
  }
  /** "+" next to a section: the Add Task form with that day already chosen. */
  function addInSection(g) {
    openAdd();
    if (g === 'today' || g === 'tomorrow') W.mode = g;
    else if (g === 'upcoming') { W.mode = 'dates'; W.dates = []; W.howLong = 'once'; W.view = new Date(); }
    whenDraw(); renderExtras();
  }

  function render() { if (assistant.repairRoutines) assistant.repairRoutines(); renderBoard(); renderSimple(); }
  function renderBoard() {
    // renaming a task right now: don't redraw under the cursor (the list refreshes every 30 seconds)
    if (document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('rename')) return;
    var now = new Date();
    var view = assistant.getView();
    var ordered = store.ordered(now);
    var numberOf = {};
    ordered.forEach(function (t, i) { numberOf[t.id] = i + 1; });

    var visible = view.resultIds ? ordered.filter(function (t) { return view.resultIds.indexOf(t.id) >= 0; }) : ordered;
    var pending = visible.filter(function (t) { return !t.completed && !t.missed; });
    // Missed: one-time tasks that were missed, and routines with missed days (the same card, with its "Missed" row)
    var missed = visible.filter(function (t) { return !t.completed && (t.missed || (t.missedDates && t.missedDates.length)); });
    var done = visible.filter(function (t) { return t.completed; });

    // which tab: follows "show missed / completed / to do", and a search jumps to the first tab with results
    var filterKey = view.filter + '|' + (view.resultIds ? view.query + view.resultIds.join() : '');
    if (filterKey !== lastFilterKey) {
      lastFilterKey = filterKey;
      if (view.filter === 'pending') activeTab = 'todo';
      else if (view.filter === 'missed') activeTab = 'missed';
      else if (view.filter === 'completed') activeTab = 'done';
      else if (view.resultIds) activeTab = pending.length ? 'todo' : missed.length ? 'missed' : done.length ? 'done' : 'todo';
    }

    function fill(list, tasks, grouped) {
      list.innerHTML = '';
      var lastGroup = null;
      tasks.forEach(function (t) {
        if (grouped) {
          // section headings: Today, Routine, Upcoming, Goals, No date
          var g = store.groupOf(t, now);
          if (g !== lastGroup) {
            lastGroup = g;
            var gh = document.createElement('li');
            gh.className = 'group-head'; gh.setAttribute('role', 'presentation');
            gh.innerHTML = '<span></span><span class="n"></span>';
            var dd0 = new Date(now); if (g === 'tomorrow') dd0.setDate(dd0.getDate() + 1);
            gh.firstChild.textContent = L('grp_' + g) + (g === 'today' || g === 'tomorrow' ? ' · ' + dd0.toLocaleDateString(locale(), { weekday: 'short', month: 'short', day: 'numeric' }) : '');
            gh.classList.add('g-' + g);
            gh.lastChild.textContent = '· ' + tasks.filter(function (x) { return store.groupOf(x, now) === g; }).length;
            list.appendChild(gh);
          }
        }
        var item = taskItem(t, numberOf[t.id], now);
        item.classList.add('g-' + (grouped ? store.groupOf(t, now) : t.completed ? 'done' : 'missed'));
        if (grouped) {
          // the section name on the card itself, so cards can sit side by side
          var gt = document.createElement('span'); gt.className = 'grp-tag';
          gt.textContent = L('grp_' + store.groupOf(t, now));
          item.appendChild(gt);
        }
        list.appendChild(item);
      });
    }
    fill(ui.pendingList, pending, true);
    fill(ui.missedList, missed, false);
    fill(ui.doneList, done, false);
    ui.pendingEmpty.hidden = pending.length > 0;
    ui.missedEmpty.hidden = missed.length > 0;
    ui.doneEmpty.hidden = done.length > 0;
    ui.pendingEmpty.textContent = view.resultIds ? L('pendingNoMatch') : L('pendingEmpty');
    ui.missedEmpty.textContent = view.resultIds ? L('missedNoMatch') : L('missedEmpty');
    ui.doneEmpty.textContent = view.resultIds ? L('doneNoMatch') : L('doneEmpty');
    ui.pendingCount.textContent = pending.length;
    ui.missedCount.textContent = missed.length;
    ui.doneCount.textContent = done.length;

    ui.pendingCol.hidden = activeTab !== 'todo';
    ui.missedCol.hidden = activeTab !== 'missed';
    ui.doneCol.hidden = activeTab !== 'done';
    ui.tabs.forEach(function (tab) {
      var on = tab.dataset.tab === activeTab;
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
      tab.classList.toggle('active', on);
      tab.tabIndex = on ? 0 : -1;
    });

    if (view.resultIds) {
      ui.searchText.textContent = L('searchShowing', { n: view.resultIds.length, q: view.query });
      ui.searchBanner.hidden = false;
    } else ui.searchBanner.hidden = true;

    // header: "Friday, December 5" and "2 of 5 done today"
    var bd = document.getElementById('board-date');
    if (bd) bd.textContent = now.toLocaleDateString(locale(), { weekday: 'long', month: 'long', day: 'numeric' });
    var day0p = nlu.startOfDay(now).getTime();
    var dueToday = store.ordered(now).filter(function (t) { return t.due && (store.groupOf(t, now) === 'today' || store.groupOf(t, now) === 'late'); });
    var doneToday = store.all().filter(function (t) {
      if (t.parentId) return false;
      var at = t.completed && t.completedAt ? new Date(t.completedAt).getTime() : t.lastDoneAt ? new Date(t.lastDoneAt).getTime() : 0;
      return at >= day0p;
    });
    var totalToday = dueToday.length + doneToday.length, prog = document.getElementById('today-progress');
    if (prog) {
      prog.hidden = !totalToday;
      document.getElementById('today-bar').style.width = (totalToday ? Math.round(doneToday.length / totalToday * 100) : 0) + '%';
      document.getElementById('today-text').textContent = doneToday.length + ' of ' + totalToday + ' done today';
    }
    var all = store.ordered(now);   // breaks are counted with their task
    var today = nlu.startOfDay(now).getTime();
    var open = all.filter(function (t) { return !t.completed && !t.missed; });
    ui.statPending.textContent = open.length;
    ui.statDone.textContent = all.filter(function (t) { return t.completed; }).length;
    ui.statMissed.textContent = all.filter(function (t) { return !t.completed && (t.missed || (t.missedDates && t.missedDates.length)); }).length;
    ui.statToday.textContent = open.filter(function (t) {
      return t.due && nlu.startOfDay(t.repeat ? nextRun(t) : new Date(t.due)).getTime() === today;
    }).length;
    ui.statOverdue.textContent = open.filter(function (t) {
      return t.due && dueState(t.repeat ? nextRun(t).toISOString() : t.due, t.dueHasTime, now) === 'overdue';
    }).length;
  }

  /* ---------- waveform ---------- */

  var waveRunning = false;
  function drawWave() {
    if (waveRunning) return;
    waveRunning = true;
    var canvas = ui.wave, ctx = canvas.getContext('2d');
    var bars = 18, t0 = performance.now();
    function frame(t) {
      var w = canvas.width, h = canvas.height;
      ctx.clearRect(0, 0, w, h);
      var color = getComputedStyle(document.documentElement).getPropertyValue(speaking ? '--accent-2' : '--accent').trim() || '#5b5bd6';
      ctx.fillStyle = color;
      var gap = 5, bw = (w - gap * (bars - 1)) / bars;
      if (analyser && !speaking) {
        analyser.getByteFrequencyData(waveData);
        var sum = 0;
        for (var k = 0; k < waveData.length; k++) sum += waveData[k];
        peakLevel = Math.max(peakLevel, sum / waveData.length / 255);
      }
      for (var i = 0; i < bars; i++) {
        var level;
        if (!wantListening) level = 0.04;
        else if (speaking) level = 0.15 + 0.35 * Math.abs(Math.sin((t - t0) / 180 + i * 0.6));
        else if (analyser) level = Math.max(0.05, waveData[Math.floor(i * waveData.length / bars / 1.6)] / 255);
        else level = 0.08 + 0.12 * Math.abs(Math.sin((t - t0) / 300 + i * 0.5));
        var bh = Math.max(4, level * h);
        var x = i * (bw + gap), y = (h - bh) / 2;
        ctx.globalAlpha = wantListening ? 0.9 : 0.35;
        roundRect(ctx, x, y, bw, bh, Math.min(bw / 2, 4));
      }
      if (wantListening || speaking) requestAnimationFrame(frame);
      else { waveRunning = false; ctx.clearRect(0, 0, w, h); idleWave(); }
    }
    requestAnimationFrame(frame);
  }
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); ctx.fill();
  }
  function idleWave() {
    var canvas = ui.wave, ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--border').trim() || '#ddd';
    var bars = 18, gap = 5, bw = (canvas.width - gap * (bars - 1)) / bars;
    for (var i = 0; i < bars; i++) roundRect(ctx, i * (bw + gap), canvas.height / 2 - 2, bw, 4, 2);
  }

  /* ---------- unsupported browsers ---------- */

  function showUnsupported() {
    ui.mic.disabled = true;
    setStatus('unsupported', 'Voice not supported');
    showBanner('<strong>Voice recognition isn’t available in this browser.</strong> This app is controlled entirely by voice, so please open it in ' +
      '<em>Google Chrome</em> or <em>Microsoft Edge</em> (desktop or Android). Your saved tasks are still shown below.', true);
    showReply('Voice recognition is not supported in this browser. Please use Chrome or Edge.', 'error');
  }

  /* ---------- keyboard: start/stop listening only ---------- */

  ui.tabs.forEach(function (tab) {
    tab.addEventListener('click', function () { activeTab = tab.dataset.tab; render(); });
  });

  // Time's up: ask "Did you do it?" for a task whose time is over (checked every 30 seconds, never mid-conversation)
  function checkIn() {
    if (speaking || holdTimer || assistant.hasPending()) { render(); return; }
    var res = assistant.checkDue();
    render();
    if (!res) return;
    logHist('reminder', { say: res.say });
    showReply(res.say, res.kind);
    addLog('', res.say);
    lastResult = { highlightIds: res.highlightIds || [], changedId: res.changedId || null };
    render();
    popup(res);
    speak(res.say, null, res.replyLang);
  }
  // every 30 seconds (VT_SETTINGS.checkMs: 0 turns the timed reminders off, for tests)
  var checkMs = window.VT_SETTINGS && typeof window.VT_SETTINGS.checkMs === 'number' ? window.VT_SETTINGS.checkMs : 30000;
  if (checkMs > 0) setInterval(checkIn, checkMs);

  /* ---------- pop-ups: reminders and "did you finish it?" as cards, and as system notifications in the background ---------- */

  function toastBoxEl() { return document.getElementById('toasts'); }
  var ICON_BELL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>';
  var ICON_ASK = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14"/><path d="M12 17h.01"/></svg>';
  var ICON_SUN = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  /** Shows a reply as a pop-up card. "Did you finish …?" gets Done / Missed / Later; a yes/no question gets Yes / No. */
  function popup(res) {
    var toastBox = toastBoxEl();
    if (!toastBox || !res || !res.say) return;
    var asking = res.awaiting === 'checkIn', confirm = !asking && res.awaiting;
    var el = document.createElement('div');
    el.className = 'toast ' + (asking ? 'ask' : /^Good morning/.test(res.say) ? 'brief' : 'remind');
    el.setAttribute('role', asking || confirm ? 'alertdialog' : 'status');
    var title = asking ? 'Did you finish it?' : res.undoable ? 'Deleted' : /^Good morning/.test(res.say) ? 'Today' : /holiday/i.test(res.say) ? 'Holiday' : 'Reminder';
    el.innerHTML = '<span class="t-icon">' + (asking ? ICON_ASK : /^Good morning/.test(res.say) ? ICON_SUN : ICON_BELL) + '</span>' +
      '<div class="t-body"><p class="t-title"></p><p class="t-text"></p><div class="t-actions"></div></div>' +
      '<button type="button" class="t-close" aria-label="Close">×</button>';
    el.querySelector('.t-title').textContent = title;
    el.querySelector('.t-text').textContent = res.say;
    var actions = el.querySelector('.t-actions');
    var answer = function (label, said, cls) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 't-btn ' + (cls || ''); b.textContent = label;
      b.addEventListener('click', function () { closeToast(el); onFinalSpeech(said); });
      actions.appendChild(b);
    };
    if (asking) { answer('Done', 'yes', 'primary'); answer('Missed', 'missed'); answer('Later', 'later'); }
    else if (confirm) { answer('Yes', 'yes', 'primary'); answer('No', 'no'); }
    else if (res.undoable) answer('Undo', 'undo', 'primary');
    else if (res.remindTitle) answer("Don't remind me about this", "don't remind me about " + res.remindTitle);
    else if (res.reminder) answer('Stop reminders', 'stop reminders');
    else actions.remove();
    el.querySelector('.t-close').addEventListener('click', function () { closeToast(el); });
    toastBox.appendChild(el);
    requestAnimationFrame(function () { el.classList.add('show'); });
    // a plain reminder goes away by itself; a question stays until it is answered (by voice or a button)
    if (!asking && !confirm) setTimeout(function () { closeToast(el); }, res.undoable ? 8000 : 12000);
    while (toastBox.children.length > 3) toastBox.removeChild(toastBox.firstChild);
    if (res.alarm) playChime();                    // the task's alarm sound
    if (!res.undoable) systemNotify(title, res.say);
  }
  function playChime() {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      var ctx = new Ctx(), t0 = ctx.currentTime;
      [0, 0.35, 0.7].forEach(function (off, i) {
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'sine'; o.frequency.value = i === 2 ? 1046 : 880;
        g.gain.setValueAtTime(0.0001, t0 + off);
        g.gain.exponentialRampToValueAtTime(0.35, t0 + off + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + off + 0.3);
        o.connect(g); g.connect(ctx.destination);
        o.start(t0 + off); o.stop(t0 + off + 0.32);
      });
      setTimeout(function () { try { ctx.close(); } catch (e) { /* ignore */ } }, 1500);
    } catch (e) { /* no sound available */ }
  }
  function closeToast(el) {
    if (!el || !el.parentNode) return;
    el.classList.remove('show');
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 250);
  }
  /** Questions answered by voice: their cards close. */
  function closeAnsweredToasts() {
    var toastBox = toastBoxEl();
    if (!toastBox) return;
    Array.prototype.slice.call(toastBox.querySelectorAll('.toast.ask, .toast[role="alertdialog"]')).forEach(closeToast);
  }
  /** A Windows / phone notification when the app is in the background (if allowed). */
  function systemNotify(title, text) {
    try {
      if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
      var n = new Notification('Voice Todo · ' + title, { body: text, tag: 'voice-todo-' + title, renotify: true });
      n.onclick = function () { window.focus(); n.close(); };
    } catch (e) { /* not available */ }
  }
  function askNotifyPermission() {
    try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); } catch (e) { /* ignore */ }
  }
  if (checkMs > 0) setTimeout(checkIn, 1500);

  /*
   * Tap Space (or the mic) to start / stop listening. Hold it while you talk (push-to-talk): only that moment is
   * heard, so people talking nearby and a noisy room between commands are never picked up, and what you said is
   * acted on the moment you let go.
   */
  var HOLD_MS = 450, pressAt = 0, pressWasListening = false;
  function pressStart() {
    if (pressAt || ui.mic.disabled) return;
    pressAt = Date.now();
    pressWasListening = wantListening;
    if (!wantListening) startListening();
  }
  function pressEnd() {
    if (!pressAt) return;
    var held = Date.now() - pressAt;
    pressAt = 0;
    if (held >= HOLD_MS) flushNow(!pressWasListening);   // push-to-talk: act now
    else if (pressWasListening) stopListening(false);   // a tap while listening: stop
  }

  // how the focus got there: a click / tap, or the Tab key
  var focusByPointer = true;
  document.addEventListener('pointerdown', function () { focusByPointer = true; }, true);
  document.addEventListener('keydown', function (e) { if (e.key === 'Tab') focusByPointer = false; }, true);

  // typing in a box, a button with focus, or the Edit form open: keys belong to them, not to the mic
  function keysBusy(e) {
    var el = e.target;
    if (editDlg && editDlg.open) return true;
    if (!el || el === ui.mic) return false;
    if (/^(?:INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable) return true;
    // a button or task name reached with Tab takes Space / Enter; one just clicked with the mouse doesn't
    return (/^(?:BUTTON|A)$/.test(el.tagName) || el.getAttribute('role') === 'button') && !focusByPointer;
  }
  document.addEventListener('keydown', function (e) {
    if (keysBusy(e)) {
      if (e.key === 'Escape' && e.target === typeBox) { typeBox.blur(); }
      return;
    }
    if (e.key === '/' && typeBox) { e.preventDefault(); typeBox.focus(); return; }
    if (e.code === 'Space' || e.key === ' ') {
      e.preventDefault();
      if (!e.repeat) { lastKeyToggle = Date.now(); pressStart(); }
    } else if (e.key === 'Escape' && wantListening) {
      e.preventDefault();
      stopListening(false);
    }
  });
  document.addEventListener('keyup', function (e) {
    if (keysBusy(e) && !pressAt) return;
    if (e.code === 'Space' || e.key === ' ') { e.preventDefault(); pressEnd(); }
  });

  ui.mic.addEventListener('pointerdown', function (e) { if (e.button === 0) { ui.mic.setPointerCapture && ui.mic.setPointerCapture(e.pointerId); pressStart(); } });
  ui.mic.addEventListener('pointerup', pressEnd);
  ui.mic.addEventListener('pointercancel', pressEnd);
  ui.mic.addEventListener('click', function (e) {
    if (e.detail > 0) return;                                          // a mouse / touch press, handled above
    if (Date.now() - lastKeyToggle < 700) return;                      // keyboard-triggered click already handled
    toggleListening();                                                 // Enter on the focused button
  });

  /* ---------- language switching ---------- */

  function applyUiLanguage() {
    var l = lang();
    document.documentElement.lang = l;
    Array.prototype.forEach.call(document.querySelectorAll('[data-i18n]'), function (el) {
      if (el === ui.reply && hasReplied) return;
      if (el === ui.heard && !ui.heard.classList.contains('placeholder')) return;
      el.textContent = L(el.getAttribute('data-i18n'));
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-i18n-html]'), function (el) {
      el.innerHTML = L(el.getAttribute('data-i18n-html'));
    });
    ui.examples.innerHTML = '';
    L('examples').forEach(function (ex) { var li = document.createElement('li'); li.textContent = ex; ui.examples.appendChild(li); });
    ui.log.setAttribute('data-empty', L('noCommands'));
    Array.prototype.forEach.call(document.querySelectorAll('#lang-switch button'), function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.lang === l));
      if (b.dataset.lang === l) { var cur = document.getElementById('lang-current'); if (cur) cur.textContent = b.querySelector('span') ? b.querySelector('span').textContent : b.textContent; }
    });
    var st = ui.status.dataset.state;
    if (ui.status.dataset.reason === 'blocked') setStatus('error', L('micBlocked'), 'blocked');
    else if (STATUS_KEY[st]) setStatus(st);
    updateVoiceNote();
  }

  function setLanguage(l) {
    if (!LANGS[l]) return;
    assistant.setLang(l);
    try { if (storage) storage.setItem(LANG_KEY, l); } catch (e) { /* ignore */ }
    applyUiLanguage();
    render();
    // the recogniser listens in one language at a time: rebuild it for the new one
    var old = recognition;
    recognition = null;
    if (old) {
      old.onend = old.onresult = old.onerror = old.onstart = null;
      try { old.abort(); } catch (e) { /* ignore */ }
    }
    recognizing = false;
    if (wantListening && !speaking) scheduleRestart();
  }

  Array.prototype.forEach.call(document.querySelectorAll('#lang-switch button'), function (b) {
    b.addEventListener('click', function () {
      if (b.dataset.lang === lang()) return;
      assistant.cancelPending();
      setLanguage(b.dataset.lang);
      showReply(lang() === 'mix' ? VT.i18n.t('en', 'langSwitchedMix') : VT.i18n.t('en', 'langSwitched').replace('English', VT.i18n.LANGS[lang()].name + ' (replies in English)'), 'info');
    });
  });

  /* ---------- boot ---------- */

  window.addEventListener('storage', function (e) {
    if (e.key === VT.store.KEY) { store.reload(); render(); }
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && wantListening) stopListening(false);
  });
  setInterval(render, 60000);

  applyUiLanguage();
  render();
  idleWave();
  if (!SpeechRecognition) showUnsupported();
  else {
    if (!storage) showBanner('<strong>Tasks can’t be saved.</strong> Your browser is blocking local storage (private mode or site-data settings), so tasks will be lost when you refresh.', false);
    if (!synth) showBanner('<strong>Spoken replies aren’t available in this browser.</strong> The assistant’s answers will be shown as text only.', false);
    watchPermission();
  }
})();
