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
  }

  function showBanner(html, isError) {
    ui.banner.innerHTML = html;
    ui.banner.classList.toggle('error', !!isError);
    ui.banner.hidden = false;
  }
  function hideBanner() { ui.banner.hidden = true; }

  function showHeard(text, interim) {
    ui.heard.textContent = text;
    ui.heard.classList.toggle('interim', !!interim);
    ui.heard.classList.remove('placeholder');
  }

  function showReply(text, kind) {
    hasReplied = true;
    ui.reply.textContent = text;
    ui.replyBubble.dataset.kind = kind || 'info';
  }

  function addLog(you, bot) {
    var li = document.createElement('li');
    var a = document.createElement('div'); a.className = 'you'; a.textContent = you ? '“' + you + '”' : '🔔';
    var b = document.createElement('div'); b.className = 'bot'; b.textContent = bot;
    li.appendChild(a); li.appendChild(b);
    ui.log.insertBefore(li, ui.log.firstChild);
    while (ui.log.children.length > 12) ui.log.removeChild(ui.log.lastChild);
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
  /** The user started talking: stop speaking right away and listen. */
  function interruptSpeech() {
    if (!speaking || !synth) return;
    sayingText = '';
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

  function speak(text, after, sayLang) {
    if (voicePrefs.mute) { if (after) after(); return; }   // "be quiet": replies on screen only
    var sl = sayLang || 'en';
    var voice = voices[sl];
    // no voice for this language (e.g. Gujarati in Chrome): reply as text only
    if (!synth || !text || (!voice && voicesLoaded)) { if (after) after(); return; }
    speaking = true;
    // keep listening while talking, so the user can interrupt ("tomorrow" in the middle of a question)
    if (!bargeIn) pauseRecognition();
    synth.cancel();
    sayingText = text; sayingStart = Date.now(); sayingChar = 0;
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
      if (interim.trim()) {
        showHeard('…', true);   // still talking: wait for the whole sentence before showing it
        if (holdTimer) restartHold(); // still talking: keep waiting
        // "yes" / "no" / "ok" as an answer: act on the live result instead of waiting ~1 s for the final one
        var live = (heldSpeech ? heldSpeech + ' ' : '') + interim.trim();
        clearTimeout(quickTimer);
        if (!finals.length && assistant.hasPending() && LIVE_QUICK.test(live.replace(/[.!?,]+$/, ''))) {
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
        clearTimeout(quickTimer);
        var text = finals.length === 1 ? pickAlternative(finals[0])
          : finals.map(function (f) { return f[0].transcript; }).join(' ');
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
    releaseMic();
    if (!silent) setStatus('idle');
    updateMicButton();
  }

  function toggleListening() {
    if (wantListening) stopListening(false); else startListening();
  }

  /* ---------- handling a finished sentence ---------- */

  function onFinalSpeech(text) {
    closeAnsweredToasts();
    setStatus('processing', L('working'));
    var res = assistant.handle(text);
    var understood = res.understood || text;
    showHeard(understood, false);
    ui.heard.title = understood !== text ? 'Heard: ' + text : '';
    if (res.switchLang) setLanguage(res.switchLang);
    if (res.voice) adjustVoice(res.voice);
    lastResult = { changedId: res.changedId || null, highlightIds: res.highlightIds || [] };
    render();
    showReply(res.say, res.kind);
    addLog(understood, res.say);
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

  function fmtStamp(iso) {
    var d = new Date(iso);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ', ' + nlu.formatTime(d);
  }

  function locale() { return lang() === 'hi' ? 'hi-IN' : lang() === 'gu' ? 'gu-IN' : 'en-US'; }
  function shortDate(d, withYear) {
    var o = { month: 'short', day: 'numeric' };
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
    var check = document.createElement('span'); check.className = 'check'; check.innerHTML = ICON_CHECK;
    var body = document.createElement('div'); body.className = 'body';

    // title + badges (Routine / Goal / Deadline / Today / Overdue)
    var head = document.createElement('div'); head.className = 'head';
    var h = document.createElement('p'); h.className = 'title'; h.textContent = task.title;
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
    if (missedN && !task.completed) { var mb = document.createElement('span'); mb.className = 'badge overdue'; mb.textContent = L('badge_missed') + ' ' + missedN; badges.appendChild(mb); }
    if (task.completed && task.completedLate) badge('badge_doneLate', 'deadline');
    head.appendChild(h); head.appendChild(badges);
    body.appendChild(head);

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
        row('row_next', cap(VT.i18n.formatDue(nx.toISOString(), task.dueHasTime, now, lang())), state);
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
      row('row_off', off.join(', '));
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
    body.appendChild(dl);

    var ts = document.createElement('p'); ts.className = 'stamp';
    ts.textContent = L('created') + ' ' + fmtStamp(task.createdAt) + (task.updatedAt !== task.createdAt ? ' · ' + L('updated') + ' ' + fmtStamp(task.updatedAt) : '') +
      (task.completed && task.completedAt ? ' · ' + L('done') + ' ' + fmtStamp(task.completedAt) : '');
    body.appendChild(ts);
    li.appendChild(num); li.appendChild(check); li.appendChild(body);
    return li;
  }

  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

  var activeTab = 'todo', lastFilterKey = '';
  function render() {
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
            gh.firstChild.textContent = L('grp_' + g);
            gh.lastChild.textContent = '· ' + tasks.filter(function (x) { return store.groupOf(x, now) === g; }).length;
            list.appendChild(gh);
          }
        }
        list.appendChild(taskItem(t, numberOf[t.id], now));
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
    var bars = 32, t0 = performance.now();
    function frame(t) {
      var w = canvas.width, h = canvas.height;
      ctx.clearRect(0, 0, w, h);
      var color = getComputedStyle(document.documentElement).getPropertyValue(speaking ? '--accent-2' : '--accent').trim() || '#5b5bd6';
      ctx.fillStyle = color;
      var gap = 6, bw = (w - gap * (bars - 1)) / bars;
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
    var bars = 32, gap = 6, bw = (canvas.width - gap * (bars - 1)) / bars;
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
    showReply(res.say, res.kind);
    addLog('', res.say);
    lastResult = { highlightIds: res.highlightIds || [], changedId: res.changedId || null };
    render();
    popup(res);
    speak(res.say, null, res.replyLang);
  }
  setInterval(checkIn, (window.VT_SETTINGS && window.VT_SETTINGS.checkMs) || 30000);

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
    var title = asking ? 'Did you finish it?' : /^Good morning/.test(res.say) ? 'Today' : /holiday/i.test(res.say) ? 'Holiday' : 'Reminder';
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
    else if (res.remindTitle) answer("Don't remind me about this", "don't remind me about " + res.remindTitle);
    else if (res.reminder) answer('Stop reminders', 'stop reminders');
    else actions.remove();
    el.querySelector('.t-close').addEventListener('click', function () { closeToast(el); });
    toastBox.appendChild(el);
    requestAnimationFrame(function () { el.classList.add('show'); });
    // a plain reminder goes away by itself; a question stays until it is answered (by voice or a button)
    if (!asking && !confirm) setTimeout(function () { closeToast(el); }, 12000);
    while (toastBox.children.length > 3) toastBox.removeChild(toastBox.firstChild);
    systemNotify(title, res.say);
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
  setTimeout(checkIn, 1500);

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

  document.addEventListener('keydown', function (e) {
    if (e.code === 'Space' || e.key === ' ') {
      e.preventDefault();
      if (!e.repeat) { lastKeyToggle = Date.now(); pressStart(); }
    } else if (e.key === 'Escape' && wantListening) {
      e.preventDefault();
      stopListening(false);
    }
  });
  document.addEventListener('keyup', function (e) {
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
