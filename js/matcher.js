/*
 * matcher.js — fuzzy matching of a spoken task reference ("my assignment task")
 * against saved task titles. Pure functions.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.VT = root.VT || {}).matcher = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var STOP = {};
  ('a an the my our your his her their this that these those task tasks todo todos item items called named ' +
   'titled about for to of on in at and with is it be one reminder reminders ' +
   // Hindi
   'का की के को में है हैं टास्क काम वाला वाली वाले मेरा मेरी मेरे एक से पर ' +
   // Gujarati
   'નું ની ના નો ને માં છે ટાસ્ક કામ વાળું વાળી વાળો વાળા મારું મારી મારો મારા એક થી પર ' +
   // Hinglish in English letters
   'wala waala vala wali waali wale waale ka ki ke ko kaam hai mera meri mere ek').split(' ').forEach(function (w) { STOP[w] = true; });

  /*
   * Cross-script matching: reduce a word to its consonant skeleton so "Meeting",
   * "मीटिंग" and "મીટિંગ" all become "mtng" and can find each other.
   */
  var DEV_SK = {};
  ('क:k ख:k ग:g घ:g ङ:n च:c छ:c ज:j झ:j ञ:n ट:t ठ:t ड:d ढ:d ण:n त:t थ:t द:d ध:d न:n प:p फ:p ब:b भ:b म:m ' +
   'य: र:r ल:l ळ:l व:v श:s ष:s स:s ह: ं:n').split(' ').forEach(function (p) { var i = p.indexOf(':'); DEV_SK[p.slice(0, i)] = p.slice(i + 1); });
  function skeleton(w) {
    var out = '';
    if (/[ऀ-ॿ઀-૿]/.test(w)) {
      for (var i = 0; i < w.length; i++) {
        var c = w.charCodeAt(i);
        var ch = c >= 0x0A80 && c <= 0x0AFF ? String.fromCharCode(c - 0x180) : w[i];
        out += DEV_SK[ch] || '';
      }
    } else {
      out = w.toLowerCase().replace(/ch/g, 'C').replace(/sh/g, 's').replace(/ph/g, 'p').replace(/([kgtdbj])h/g, '$1')
        .replace(/f/g, 'p').replace(/w/g, 'v').replace(/z/g, 'j').replace(/q/g, 'k').replace(/x/g, 'ks').replace(/c/g, 'k')
        .replace(/C/g, 'c').replace(/[aeiouyh]/g, '');
    }
    return out.replace(/(.)\1+/g, '$1');
  }
  function rawSkeleton(w) {
    if (!/[ऀ-ॿ઀-૿]/.test(w)) return w.toLowerCase().replace(/[aeiouyh]/g, '');
    var out = '';
    for (var i = 0; i < w.length; i++) {
      var c = w.charCodeAt(i);
      out += DEV_SK[c >= 0x0A80 && c <= 0x0AFF ? String.fromCharCode(c - 0x180) : w[i]] || '';
    }
    return out;
  }
  function startsWithVowel(w) {
    var c = w.charCodeAt(0);
    if (c >= 0x0A80 && c <= 0x0AFF) c -= 0x180;
    return (c >= 0x0904 && c <= 0x0914) || /^[aeiou]/i.test(w);
  }
  // same idea as nlu.accentKey: consonant sounds only, Indian-English variations merged
  function latinKey(w) {
    w = String(w).toLowerCase().replace(/[^a-z]/g, '').replace(/w$/, '').replace(/ph/g, 'f').replace(/([tdbgk])h/g, '$1')
      .replace(/sh/g, 's').replace(/ch/g, 'C').replace(/ck/g, 'k').replace(/q/g, 'k').replace(/x/g, 'ks').replace(/c/g, 'k')
      .replace(/C/g, 'c').replace(/z/g, 'j').replace(/w/g, 'v').replace(/g(?=n)/g, '');
    return w.charAt(0) + w.slice(1).replace(/[aeiouyh]/g, '').replace(/(.)\1+/g, '$1');
  }
  function scriptOf(w) { return /[ऀ-ॿ]/.test(w) ? 'dev' : /[઀-૿]/.test(w) ? 'gu' : 'lat'; }

  // Gujarati writes postpositions joined to the word: "મીટિંગનું" -> "મીટિંગ"
  var GU_SUFFIX = /(નું|ની|નો|ના|ને|માં|થી|નાં)$/;

  function stem(w) {
    if (w.length > 4 && /ies$/.test(w)) return w.slice(0, -3) + 'y';
    if (w.length > 4 && /(?:ss|x|ch|sh)es$/.test(w)) return w.slice(0, -2);
    if (w.length > 4 && /ed$/.test(w)) return w.slice(0, -2);
    if (w.length > 3 && /s$/.test(w) && !/ss$/.test(w)) return w.slice(0, -1);
    return w;
  }

  function words(s) {
    return String(s || '').normalize('NFC')
      .replace(/़/g, '').replace(/ँ/g, 'ं').replace(/ઁ/g, 'ં')
      .toLowerCase().replace(/'s\b/g, '')
      .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
      .split(/\s+/).filter(Boolean);
  }

  // words the recogniser spells several ways
  var HOMOPHONE = { bye: 'buy', by: 'buy', rite: 'right', rote: 'write', meat: 'meet' };

  function root(w) {
    if (HOMOPHONE[w]) w = HOMOPHONE[w];
    if (/^[a-z]+$/.test(w)) return stem(w);
    if (/[઀-૿]/.test(w) && w.length > 4) return w.replace(GU_SUFFIX, '');
    return w;
  }

  function tokens(s) {
    var all = words(s);
    var t = all.filter(function (w) { return !STOP[w]; });
    // collapse doubled letters so "add"/"ad" and "assignment"/"asignment" compare equal
    return (t.length ? t : all).map(function (w) { return root(w).replace(/(.)\1+/g, '$1'); });
  }

  function oneEditApart(a, b) {
    if (Math.abs(a.length - b.length) > 1) return false;
    var i = 0, j = 0, edits = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++edits > 1) return false;
      if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
    }
    return edits + (a.length - i) + (b.length - j) <= 1;
  }

  function normTitle(s) {
    return words(s).join(' ').replace(/^(?:the|a|an|my)\s+/, '');
  }

  function tokMatch(a, b) {
    if (a === b) return true;
    var min = Math.min(a.length, b.length);
    if (min >= 4 && (a.indexOf(b) === 0 || b.indexOf(a) === 0)) return true;
    if (min >= 5 && oneEditApart(a, b)) return true; // small mishearings of longer words
    // Indian-English spellings: "miting"/"meeting", "asainment"/"assignment" (same consonant sounds)
    if (min >= 3 && Math.max(a.length, b.length) >= 5 && scriptOf(a) === 'lat' && scriptOf(b) === 'lat' && a[0] === b[0]) {
      var ka = latinKey(a), kb = latinKey(b);
      if (ka.length >= 3 && (ka === kb || (ka.length >= 4 && oneEditApart(ka, kb)))) return true;
    }
    if (scriptOf(a) !== scriptOf(b)) {                // same word in another script
      var sa = skeleton(a), sb = skeleton(b);
      // very short words ("एड" / "Ad"): same consonants, same count, and both start
      // with a vowel or both with a consonant ("एड" must not match "દૂધ")
      if (a.length <= 3 && b.length <= 3) {
        return sa.length >= 1 && sa === sb && rawSkeleton(a).length === rawSkeleton(b).length &&
          startsWithVowel(a) === startsWithVowel(b);
      }
      var short = sa.length <= sb.length ? sa : sb, long = short === sa ? sb : sa;
      // English words are stemmed ("meeting" -> "meet"), so allow a short tail
      return short.length >= 2 && long.indexOf(short) === 0 && long.length - short.length <= 2;
    }
    return false;
  }

  function coverage(q, t) {
    if (!q.length || !t.length) return { cov: 0, tcov: 0 };
    var mq = 0, mt = 0, i;
    for (i = 0; i < q.length; i++) if (t.some(function (b) { return tokMatch(q[i], b); })) mq++;
    for (i = 0; i < t.length; i++) if (q.some(function (a) { return tokMatch(a, t[i]); })) mt++;
    return { cov: mq / q.length, tcov: mt / t.length };
  }

  /** Ranked list of {task, score} whose title (or description) matches the query. */
  function rank(query, tasks, opts) {
    opts = opts || {};
    var threshold = opts.threshold || 0.6;
    var q = tokens(query), nq = normTitle(query), out = [];
    if (!q.length) return out;
    tasks.forEach(function (task) {
      var nt = normTitle(task.title);
      var c = coverage(q, tokens(task.title));
      var cov = c.cov;
      var score = c.cov + 0.25 * c.tcov + (nt === nq ? 0.5 : 0);
      if (cov < threshold && nq.length >= 3 && (' ' + nt + ' ').indexOf(' ' + nq + ' ') >= 0) { cov = 1; score = Math.max(score, 1); }
      if (cov < threshold && opts.includeDescription && task.description) {
        var d = coverage(q, tokens(task.description));
        if (d.cov >= threshold) { cov = d.cov; score = d.cov * 0.9; }
      }
      if (cov >= threshold) out.push({ task: task, score: score });
    });
    out.sort(function (a, b) { return b.score - a.score; });
    return out;
  }

  /** Best match(es): several are returned only when they are about equally good. */
  function findBest(query, tasks, opts) {
    var r = rank(query, tasks, opts);
    if (!r.length) return [];
    var top = r[0].score;
    return r.filter(function (x) { return top - x.score < 0.15; }).map(function (x) { return x.task; });
  }

  return { tokens: tokens, normTitle: normTitle, rank: rank, findBest: findBest };
});
