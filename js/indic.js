/*
 * indic.js — understanding Hindi (hi) and Gujarati (gu) voice commands.
 *
 * Hindi and Gujarati put the verb at the end ("दूध लेने का टास्क जोड़ो",
 * "દૂધ લેવાનું ટાસ્ક ઉમેરો"), so the command is decided by the LAST action
 * phrase in the sentence; the words before it (or after it, for verb-first
 * sentences) are the task. Recognisers also mix in English words written in
 * either script ("ऐड करो", "ડિલીટ"), so those are keywords too.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.VT = root.VT || {}).indic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEV = /[ऀ-ॿ]/, GUJ = /[઀-૿]/;

  function detect(text) {
    if (GUJ.test(text || '')) return 'gu';
    if (DEV.test(text || '')) return 'hi';
    return null;
  }

  /*
   * The Hindi recogniser often writes English words in Devanagari ("ऐड अ टास्क टू
   * बाय मिल्क टुमारो"). Small grammar / time words are mapped back to English so
   * the English date parser and filler lists recognise them.
   */
  var DEV_EN = {
    'टू': 'to', 'एट': 'at', 'ऑन': 'on', 'द': 'the', 'दि': 'the', 'अ': 'a', 'ए': 'a', 'माय': 'my', 'ऑल': 'all', 'मी': 'me',
    'शो': 'show', 'मार्क': 'mark', 'ऐज': 'as', 'एज': 'as', 'फॉर': 'for', 'नॉट': 'not', 'कॉल्ड': 'called',
    'कंप्लीटेड': 'completed', 'कम्प्लीटेड': 'completed', 'पीएम': 'pm', 'एएम': 'am',
    'टुमारो': 'tomorrow', 'टुमॉरो': 'tomorrow', 'टुमोरो': 'tomorrow', 'टुडे': 'today', 'नेक्स्ट': 'next', 'टुनाइट': 'tonight',
    'मंडे': 'monday', 'ट्यूसडे': 'tuesday', 'वेडनेसडे': 'wednesday', 'थर्सडे': 'thursday', 'फ्राइडे': 'friday',
    'सैटरडे': 'saturday', 'संडे': 'sunday', 'मॉर्निंग': 'morning', 'इवनिंग': 'evening', 'आफ्टरनून': 'afternoon',
    'मोर्निंग': 'morning', 'गुड': 'good', 'नाइट': 'night', 'हेलो': 'hello', 'हैलो': 'hello', 'हाय': 'hi', 'हाउ': 'how',
    'आर': 'are', 'यू': 'you', 'थैंक': 'thank', 'थैंक्स': 'thanks'
  };

  /*
   * Gujarati and Devanagari letters sit at the same positions in Unicode
   * (Gujarati = Devanagari + 0x180). The Hindi recogniser writes Gujarati speech
   * in Devanagari ("दूध लेवानुं टास्क उमेरो"), so it can be shifted back exactly.
   */
  function shiftScript(text, from, to) {
    return String(text || '').replace(/[ऀ-ॿ઀-૿]/g, function (ch) {
      var c = ch.charCodeAt(0);
      if (c >= from && c <= from + 0x7F) {
        var mapped = String.fromCharCode(c - from + to);
        return /\p{L}|\p{M}|\p{N}/u.test(mapped) ? mapped : ch;
      }
      return ch;
    });
  }
  function devToGuj(t) { return shiftScript(t, 0x0900, 0x0A80); }
  function gujToDev(t) { return shiftScript(t, 0x0A80, 0x0900); }

  // words that only Gujarati uses, as the Hindi recogniser writes them
  var GU_IN_DEV = /(?:^|\s)(?:उमेर\S*|काढी|काढो|नाखो|नांखो|बतावो|देखाडो|शोधो|शोधी|पूरुं|थई|गयुं|छे|आवतीकाले|काले|वाग्ये|वागे|सांजे|सवारे|बपोरे|रात्रे|मारा|मारुं|मारी|बधा|बधुं|वाळुं|वाळा|वाळी|केम|छो|शुं|करी|नाख\S*|\S+वानुं|\S+नुं|हटावो|लखो|बनावो|कमाडो|अधूरुं|बाकीमां|मने|तमारा)(?=\s|$)/u;
  function looksGujarati(t) { return GU_IN_DEV.test(normalizeBase(t)); }

  /* ------------------------------------------------------------------ */
  /* small talk: "good morning kese ho", "नमस्ते कैसे हो", "કેમ છો"        */
  /* ------------------------------------------------------------------ */

  var ST_GREET = {}, ST_HOW = {}, ST_FILL = {}, ST_GU = {}, ST_HI = {};
  'good morning afternoon evening night hello hi hey hii namaste namaskar gm सुप्रभात शुभ प्रभात संध्या रात्रि नमस्ते नमस्कार सुबह सवार'.split(' ').forEach(function (w) { ST_GREET[w] = 1; });
  'how kese kaise kaisa kaisi kesa kya haal hal chal chale majama majame kem कैसे कैसा कैसी केसे क्या हाल चाल चाले मजामां मजा केम'.split(' ').forEach(function (w) { ST_HOW[w] = 1; });
  'are you ho hai hain aap tum ji sir bhai dost assistant doing there everyone all buddy friend हो है हैं आप तुम जी भाई दोस्त छो छे शुं shu cho kem tame tamne बधा तमे'.split(' ').forEach(function (w) { ST_FILL[w] = 1; });
  'kem cho majama majame shu chale tame केम छो मजामां मजा शुं चाले छे तमे'.split(' ').forEach(function (w) { ST_GU[w] = 1; });
  'kese kaise kaisa kaisi kesa kya haal aap tum कैसे कैसा कैसी केसे क्या हाल आप तुम नमस्ते'.split(' ').forEach(function (w) { ST_HI[w] = 1; });

  function smallTalk(raw) {
    var t = normalize(gujToDev(raw)).replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ');
    var words = tidy(t).split(' ').filter(Boolean);
    if (!words.length || words.length > 8) return null;
    var greet = false, how = false;
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      if (ST_GREET[w]) greet = true;
      else if (ST_HOW[w]) how = true;
      else if (!ST_FILL[w]) return null;
    }
    if (!greet && !how) return null;
    var tod = /(?:^|\s)(?:morning|सुप्रभात|प्रभात|सुबह|सवार|gm)(?=\s|$)/.test(t) ? 'morning'
      : /(?:^|\s)afternoon(?=\s|$)/.test(t) ? 'afternoon'
      : /(?:^|\s)(?:evening|संध्या)(?=\s|$)/.test(t) ? 'evening'
      : /(?:^|\s)(?:night|रात्रि)(?=\s|$)/.test(t) ? 'night' : null;
    var gu = words.some(function (w) { return ST_GU[w]; }) || /[઀-૿]/.test(raw);
    var hi = words.some(function (w) { return ST_HI[w]; }) || /[ऀ-ॿ]/.test(raw);
    return { intent: 'greet', tod: tod, how: how, spokenLang: gu ? 'gu' : hi ? 'hi' : 'en' };
  }
  function devEnglish(t) {
    return t.replace(/(^|\s)पी\s*एम(?=\s|$)/gu, '$1pm').replace(/(^|\s)ए\s*एम(?=\s|$)/gu, '$1am')
      .split(' ').map(function (w) { return Object.prototype.hasOwnProperty.call(DEV_EN, w) ? DEV_EN[w] : w; }).join(' ');
  }

  /* Make spellings comparable: NFC, native digits -> ASCII, drop nukta, chandrabindu -> anusvara. */
  function normalize(text) {
    return devEnglish(normalizeBase(text));
  }
  function normalizeBase(text) {
    return String(text == null ? '' : text).normalize('NFC')
      .replace(/[०-९]/g, function (d) { return String(d.charCodeAt(0) - 0x0966); })
      .replace(/[૦-૯]/g, function (d) { return String(d.charCodeAt(0) - 0x0AE6); })
      .replace(/़/g, '')
      .replace(/ँ/g, 'ं')
      .replace(/ઁ/g, 'ં')
      .replace(/[।॥|]/g, ' ')
      .replace(/(\d):(\d)/g, '$1\u0000$2')
      .replace(/[?!,.;:"“”]+/g, ' ')
      .replace(/\u0000/g, ':')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function tidy(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }
  function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function alt(list) {
    return list.map(normalize).filter(Boolean)
      .sort(function (a, b) { return b.length - a.length; })
      .map(function (s) { return esc(s).replace(/ /g, '\\s+'); })
      .join('|');
  }
  function phraseRe(list, flags) { return new RegExp('(?:^|\\s)(' + alt(list) + ')(?=\\s|$)', flags || 'u'); }
  function exactRe(list) { return new RegExp('^(?:' + alt(list) + ')$', 'u'); }

  /* ------------------------------------------------------------------ */
  /* Hinglish written in English letters ("meeting wala task delete karo") */
  /* ------------------------------------------------------------------ */

  var ROMAN = {};
  ('karo:करो kro:करो kar:कर karna:करना kardo:कर_दो kariye:कीजिए kijiye:कीजिए kijie:कीजिए karein:करें karen:करें ' +
   'dijiye:दीजिए dijie:दीजिए do:दो de:दे dena:देना lo:लो le:ले ' +
   'jodo:जोडो jod:जोड jodiye:जोडिए jodna:जोडना hatao:हटाओ hata:हटा hatado:हटा_दो hatana:हटाना mitao:मिटाओ mita:मिटा ' +
   'nikalo:निकालो nikal:निकाल banao:बनाओ bana:बना likho:लिखो likh:लिख yaad:याद dilana:दिलाना dilao:दिलाओ dila:दिला ' +
   'rakhna:रखना rakho:रखो rakh:रख pura:पूरा poora:पूरा puri:पूरी poori:पूरी pure:पूरे poore:पूरे ho:हो gaya:गया ' +
   'gayi:गई gai:गई gaye:गए hua:हुआ hui:हुई hue:हुए chuka:चुका chuke:चुके liya:लिया diya:दिया khatam:खत्म khatm:खत्म ' +
   'adhura:अधूरा adhoora:अधूरा adhure:अधूरे baaki:बाकी baki:बाकी abhi:अभी nahi:नहीं nahin:नहीं nhi:नहीं ' +
   'wapas:वापस vapas:वापस dobara:दोबारा phir:फिर se:से kholo:खोलो dhundo:ढूंढो dhoondo:ढूंढो dhundho:ढूंढो ' +
   'dhoondho:ढूंढो dhoondh:ढूंढ dhundh:ढूंढ dhund:ढूंढ khojo:खोजो khoj:खोज kahan:कहां dikhao:दिखाओ dikha:दिखा ' +
   'dikhana:दिखाना batao:बताओ bata:बता sunao:सुनाओ suna:सुना padho:पढो badlo:बदलो badal:बदल ' +
   'ka:का ki:की ke:के ko:को mein:में me:में mai:में hai:है hain:हैं wala:वाला waala:वाला vala:वाला wali:वाली ' +
   'waali:वाली wale:वाले waale:वाले mera:मेरा meri:मेरी mere:मेरे mujhe:मुझे ek:एक naya:नया nayi:नई naye:नए ' +
   'kaam:काम naam:नाम samay:समय vivaran:विवरण saare:सारे sare:सारे saari:सारी sabhi:सभी sab:सब kya:क्या kaun:कौन ' +
   'kitne:कितने ise:इसे isko:इसको usko:उसको yeh:यह vo:वो wo:वो woh:वो pehla:पहला pahla:पहला pehli:पहली dusra:दूसरा ' +
   'doosra:दूसरा dusri:दूसरी teesra:तीसरा tisra:तीसरा aakhri:आखिरी akhri:आखिरी aaj:आज kal:कल parso:परसों ' +
   'parson:परसों subah:सुबह subh:सुबह dopahar:दोपहर shaam:शाम sham:शाम raat:रात baje:बजे bje:बजे saade:साढे ' +
   'sade:साढे saadhe:साढे sawa:सवा paune:पौने dedh:डेढ dhai:ढाई dhaai:ढाई agle:अगले hafte:हफ्ते mahine:महीने ' +
   'din:दिन ghante:घंटे ghanta:घंटा baad:बाद tak:तक liye:लिए somvar:सोमवार somwar:सोमवार mangalvar:मंगलवार ' +
   'mangalwar:मंगलवार budhvar:बुधवार budhwar:बुधवार guruvar:गुरुवार guruwar:गुरुवार shukravar:शुक्रवार ' +
   'shukrawar:शुक्रवार shanivar:शनिवार shaniwar:शनिवार ravivar:रविवार raviwar:रविवार itwar:इतवार teen:तीन ' +
   'chaar:चार paanch:पांच panch:पांच chhe:छह saat:सात aath:आठ nau:नौ gyarah:ग्यारह barah:बारह ' +
   'haan:हां han:हां haa:हां ha:हां ji:जी theek:ठीक thik:ठीक sahi:सही rehne:रहने rahne:रहने chhodo:छोडो ' +
   'chodo:छोडो mat:मत madad:मदद band:बंद suno:सुनो sunna:सुनना ' +
   // Gujarati in English letters
   'umero:उमेरो umeri:उमेरी umerjo:उमेरजो umeravu:उमेरवुं kadhi:काढी kaadhi:काढी kadho:काढो kaadho:काढो nakho:नाखो ' +
   'naakho:नाखो nakhi:नाखी batavo:बतावो bataavo:बतावो batavi:बतावी dekhado:देखाडो shodho:शोधो shodhi:शोधी puru:पूरुं ' +
   'purun:पूरुं poorun:पूरुं thai:थई thayu:थयुं gayu:गयुं gayun:गयुं aavtikale:आवतीकाले avtikale:आवतीकाले kale:काले ' +
   'saanje:सांजे sanje:सांजे savare:सवारे bapore:बपोरे ratre:रात्रे raate:राते vagye:वाग्ये vaagye:वाग्ये vage:वागे ' +
   'mara:मारा maru:मारुं mari:मारी badha:बधा badhu:बधुं valu:वाळुं vaalu:वाळुं vali:वाळी levanu:लेवानुं ' +
   'javanu:जवानुं karvanu:करवानुं kari:करी chhe:छे kem:केम cho:छो majama:मजामां nu:नुं hatavo:हटावो navu:नवुं ' +
   'tame:तमे somvare:सोमवारे mangalvare:मंगळवारे budhvare:बुधवारे guruvare:गुरुवारे shukravare:शुक्रवारे ' +
   'shanivare:शनिवारे ravivare:रविवारे aavjo:आवजो aabhar:आभार na:ना').split(' ').forEach(function (pair) {
    var i = pair.indexOf(':');
    ROMAN[pair.slice(0, i)] = pair.slice(i + 1).replace(/_/g, ' ');
  });
  // words that only appear in romanised Hindi, not in English sentences
  var HINGLISH_STRONG = /(?:^|\s)(?:karo|kro|kardo|jodo|hatao|hatado|mitao|nikalo|banao|likho|wala|waala|wali|waali|wale|waale|baje|bje|dikhao|batao|sunao|dhundo|dhoondo|dhundho|dhoondho|khojo|badlo|haan|nahi|nahin|nhi|kijiye|dijiye|mujhe|kariye|chhodo|rehne|gaya|gayi|hatana|umero|umeri|kadhi|kaadhi|nakho|naakho|batavo|shodho|vagye|vaagye|levanu|javanu|karvanu|aavtikale|avtikale|chhe|kem|majama|badha|hatavo|valu|vaalu)(?=\s|$)/i;
  var HINGLISH_WEAK = /(?:^|\s)(?:kar|ka|ki|ke|ko|hai|hain|mein|mera|meri|mere|kaam|naam|kya|aaj|kal|parso|parson|shaam|subah|raat|dopahar|yaad|dilana|abhi|baaki|baki|pura|poora|hua|liya|diya|dena|sab|saare|sare|ise|isko|dusra|pehla|ho|ji|theek|thik)(?=\s|$)/gi;

  function isHinglish(text) {
    var t = String(text || '').toLowerCase();
    if (detect(t)) return false;
    if (HINGLISH_STRONG.test(t)) return true;
    return (t.match(HINGLISH_WEAK) || []).length >= 2;
  }

  /** "meeting wala task delete karo" -> "meeting वाला task delete करो" (English words stay as they are) */
  function romanToDev(text) {
    return String(text || '').toLowerCase().replace(/[.,!?]/g, ' ').split(/\s+/).filter(Boolean).map(function (w) {
      return Object.prototype.hasOwnProperty.call(ROMAN, w) ? ROMAN[w] : w;
    }).join(' ');
  }

  /** Undo romanToDev for a title: "Doodh લેવાનું" -> "Doodh levanu" (keep the user's own letters). */
  function devToRoman(title, original, capitalize) {
    var back = {};
    String(original || '').toLowerCase().replace(/[.,!?]/g, ' ').split(/\s+/).forEach(function (w) {
      if (Object.prototype.hasOwnProperty.call(ROMAN, w)) back[normalize(ROMAN[w])] = w;
    });
    var out = String(title || '').split(' ').map(function (w) {
      var d = normalize(gujToDev(w));
      return Object.prototype.hasOwnProperty.call(back, d) ? back[d] : w;
    }).join(' ');
    return out && capitalize ? out.charAt(0).toUpperCase() + out.slice(1) : out;
  }

  // "delete करो", "ऐड कर दो", "update kar do" -> just the action word
  var EN_VERB = '(?:add|delete|remove|update|change|edit|search|find|complete|done|create|show|list|cancel|clear|rename|' +
    'ऐड|एड|डिलीट|रिमूव|अपडेट|चेंज|एडिट|सर्च|फाइंड|कंप्लीट|कम्प्लीट|डन|क्रिएट|लिस्ट|कैंसिल|रिनेम|शिफ्ट|सेट|सेव|नोट|' +
    'એડ|ડિલીટ|રિમૂવ|અપડેટ|ચેન્જ|એડિટ|સર્ચ|કમ્પ્લીટ|ડન|ક્રિએટ|સેટ|સેવ)';
  var VERB_AUX = new RegExp('(^|\\s)(' + EN_VERB + ')\\s+(?:कर\\s+दो|करो|कर\\s+दीजिए|कीजिए|करें|कर\\s+दें|कर\\s+देना|करना|कर|' +
    'કરી\\s+દો|કરો|કરજો|કરવું|કરી\\s+નાખો)(?=\\s|$)', 'gu');
  function collapseVerbs(t) { return t.replace(VERB_AUX, '$1$2'); }

  /* ------------------------------------------------------------------ */
  /* numbers & ordinals                                                  */
  /* ------------------------------------------------------------------ */

  var NUM = {};
  [['एक', 1], ['दो', 2], ['तीन', 3], ['चार', 4], ['पांच', 5], ['छह', 6], ['छः', 6], ['छे', 6], ['सात', 7], ['आठ', 8],
   ['नौ', 9], ['दस', 10], ['ग्यारह', 11], ['बारह', 12],
   ['એક', 1], ['બે', 2], ['ત્રણ', 3], ['ચાર', 4], ['પાંચ', 5], ['છ', 6], ['સાત', 7], ['આઠ', 8], ['નવ', 9], ['દસ', 10],
   ['અગિયાર', 11], ['બાર', 12]].forEach(function (p) { NUM[normalize(p[0])] = p[1]; });
  var NUM_ALT = alt(Object.keys(NUM));
  function num(w) { w = normalize(w); return /^\d+$/.test(w) ? parseInt(w, 10) : (NUM[w] || NaN); }

  var ORD = {};
  [['पहला', 1], ['पहली', 1], ['पहले', 1], ['फर्स्ट', 1], ['दूसरा', 2], ['दूसरी', 2], ['दूसरे', 2], ['सेकंड', 2],
   ['तीसरा', 3], ['तीसरी', 3], ['तीसरे', 3], ['चौथा', 4], ['चौथी', 4], ['चौथे', 4], ['पांचवा', 5], ['पांचवां', 5],
   ['पांचवी', 5], ['पांचवीं', 5], ['आखिरी', -1], ['अंतिम', -1], ['लास्ट', -1],
   ['પહેલું', 1], ['પહેલો', 1], ['પહેલી', 1], ['પહેલા', 1], ['ફર્સ્ટ', 1], ['બીજું', 2], ['બીજો', 2], ['બીજી', 2], ['બીજા', 2],
   ['સેકન્ડ', 2], ['ત્રીજું', 3], ['ત્રીજો', 3], ['ત્રીજી', 3], ['ત્રીજા', 3], ['ચોથું', 4], ['ચોથો', 4], ['ચોથી', 4], ['ચોથા', 4],
   ['પાંચમું', 5], ['પાંચમો', 5], ['પાંચમી', 5], ['છેલ્લું', -1], ['છેલ્લો', -1], ['છેલ્લી', -1], ['છેલ્લા', -1]
  ].forEach(function (p) { ORD[normalize(p[0])] = p[1]; });

  /* ------------------------------------------------------------------ */
  /* filler words at the edges of a task name                            */
  /* ------------------------------------------------------------------ */

  var LEAD = {
    hi: ['कृपया', 'प्लीज', 'please', 'जरा', 'मुझे', 'मुझको', 'मेरे लिए', 'एक', 'नया', 'नई', 'नए', 'मेरा', 'मेरी', 'मेरे',
      'वो', 'वह', 'उस', 'इस', 'टास्क', 'task', 'काम', 'कि', 'की', 'के', 'का', 'को', 'जिसका नाम', 'नाम', 'बस', 'और', 'अब',
      'फिर', 'ओके', 'ठीक है', 'सारे', 'सभी', 'a', 'an', 'the', 'my', 'to', 'for', 'called', 'named', 'me', 'all', 'new'],
    gu: ['કૃપા કરીને', 'પ્લીઝ', 'please', 'જરા', 'મને', 'મારા માટે', 'એક', 'નવું', 'નવો', 'નવી', 'મારું', 'મારી', 'મારો',
      'મારા', 'તે', 'એ', 'આ', 'ટાસ્ક', 'task', 'કામ', 'કે', 'જેનું નામ', 'નામ', 'હવે', 'પછી', 'ઓકે', 'અને', 'બધા']
  };
  var TRAIL = {
    hi: ['का', 'की', 'के', 'को', 'वाला', 'वाली', 'वाले', 'टास्क', 'task', 'काम', 'है', 'हैं', 'था', 'थी', 'लिस्ट में',
      'सूची में', 'में', 'से', 'ना', 'न', 'भी', 'प्लीज', 'please', 'नाम का', 'नाम की', 'नाम से', 'नाम', 'जी', 'पर', 'तो',
      'तक', 'से पहले', 'के लिए', 'यार', 'भाई'],
    gu: ['નું', 'ની', 'નો', 'ના', 'ને', 'નુ', 'વાળું', 'વાળી', 'વાળો', 'વાળા', 'ટાસ્ક', 'task', 'કામ', 'છે', 'હતું',
      'લિસ્ટમાં', 'યાદીમાં', 'માં', 'પ્લીઝ', 'please', 'નામનું', 'નામની', 'નામનો', 'નામ', 'જી', 'પર', 'તો', 'થી',
      'સુધી', 'પહેલાં', 'માટે', 'ના રોજ', 'ટાસ્કને', 'ટાસ્કનું', 'ટાસ્કની', 'ટાસ્કનો', 'ટાસ્કના', 'કામને', 'કામનું', 'કામની',
      'વાળાને', 'વાળુંને']
  };
  var LEAD_RE = { hi: new RegExp('^(?:' + alt(LEAD.hi) + ')(?:\\s+|$)', 'u'), gu: new RegExp('^(?:' + alt(LEAD.gu) + ')(?:\\s+|$)', 'u') };
  var TRAIL_RE = { hi: new RegExp('(?:^|\\s+)(?:' + alt(TRAIL.hi) + ')$', 'u'), gu: new RegExp('(?:^|\\s+)(?:' + alt(TRAIL.gu) + ')$', 'u') };

  function cleanEdges(s, lang) {
    lang = lang || detect(s) || 'hi';
    var t = normalize(s), prev;
    do {
      prev = t;
      t = tidy(t.replace(LEAD_RE[lang], '').replace(TRAIL_RE[lang], ''));
    } while (t !== prev && t);
    return t;
  }

  var PRONOUN_RE = exactRe(['इसे', 'इसको', 'उसे', 'उसको', 'यह', 'ये', 'वो', 'वह', 'यही', 'वही', 'इसी', 'उसी', 'इसका', 'उसका',
    'यह वाला', 'वो वाला', 'आને', 'આને', 'એને', 'તેને', 'આ', 'તે', 'એ', 'એનું', 'આનું', 'તેનું', 'આ વાળું', 'એ વાળું']);
  function isPronoun(t) { return PRONOUN_RE.test(normalize(t)); }

  function targetOf(s, lang) {
    var raw = normalize(s);
    var stripped = tidy(raw.replace(new RegExp('\\s+(?:' + alt(['वाला', 'वाली', 'वाले', 'टास्क', 'काम', 'को', 'ને', 'વાળું', 'વાળો', 'વાળી', 'વાળા', 'ટાસ્ક', 'કામ', 'ટાસ્કને']) + ')$', 'u'), ''));
    if (isPronoun(raw) || isPronoun(stripped)) return 'it';
    return cleanEdges(raw, lang);
  }

  /** "दूसरा वाला", "नंबर 2", "છેલ્લું" -> 2 / 2 / -1 ; otherwise 0 */
  function parseIndex(t) {
    var s = normalize(t), prev;
    var drop = new RegExp('(?:^|\\s+)(?:' + alt(['वाला', 'वाली', 'वाले', 'टास्क', 'काम', 'वाला टास्क', 'को', 'વાળું', 'વાળો', 'વાળી', 'વાળા', 'ટાસ્ક', 'કામ', 'ને', 'task', 'one']) + ')$', 'u');
    do { prev = s; s = tidy(s.replace(drop, '').replace(/^(?:टास्क|ટાસ્ક|task)\s+/u, '')); } while (s !== prev);
    if (Object.prototype.hasOwnProperty.call(ORD, s)) return ORD[s];
    var m = s.match(new RegExp('^(?:नंबर|નંબર|number|no)\\s*(\\d+|' + NUM_ALT + ')$', 'u'));
    if (m) return num(m[1]) || 0;
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    return 0;
  }

  /* ------------------------------------------------------------------ */
  /* yes / no                                                            */
  /* ------------------------------------------------------------------ */

  var YES_FIRST = new RegExp('^(?:' + alt(['हां', 'हा', 'जी', 'जी हां', 'ठीक', 'सही', 'बिल्कुल', 'ओके', 'यस', 'एस', 'येस', 'हां जी', 'जरूर', 'yes', 'ok', 'okay',
    'હા', 'હાં', 'જી', 'બરાબર', 'ઠીક', 'ચોક્કસ', 'ઓકે', 'યસ', 'હો', 'જરૂર']) + ')(?:\\s|$)', 'u');
  var YES_EXACT = exactRe(['हटा दो', 'हटाओ', 'डिलीट करो', 'डिलीट कर दो', 'जोड़ दो', 'जोड़ो', 'ऐड करो', 'ऐड कर दो', 'कर दो', 'करो',
    'કાઢી નાખો', 'કાઢી નાંખો', 'ઉમેરી દો', 'ઉમેરો', 'કરી દો', 'કરો', 'ડિલીટ કરો']);
  var NO_FIRST = new RegExp('^(?:' + alt(['नहीं', 'नही', 'ना', 'मत', 'नो', 'रहने', 'छोड़ो', 'रुको',
    'ના', 'નહીં', 'નહિ', 'નો', 'રહેવા', 'છોડો', 'રોકો', 'જવા']) + ')(?:\\s|$)', 'u');
  var NO_ANY = new RegExp('(?:^|\\s)(?:' + alt(['नहीं', 'नही', 'मत', 'रहने दो', 'छोड़ो', 'कैंसिल', 'रद्द',
    'નહીં', 'નહિ', 'નથી', 'રહેવા દો', 'જવા દો', 'કેન્સલ', 'રદ']) + ')(?=\\s|$)', 'u');

  function words(t) { return tidy(t).split(' ').filter(Boolean).length; }
  function isNo(text) {
    var t = normalize(text);
    return words(t) <= 6 && (NO_FIRST.test(t) || NO_ANY.test(t));
  }
  function isYes(text) {
    var t = normalize(text).replace(TRAIL_RE.hi, '').replace(TRAIL_RE.gu, '');
    if (words(t) > 6 || isNo(text)) return false;
    return YES_FIRST.test(t) || YES_EXACT.test(t);
  }

  /* ------------------------------------------------------------------ */
  /* dates & times                                                       */
  /* ------------------------------------------------------------------ */

  function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  function addDays(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function ymd(d) { return { y: d.getFullYear(), m: d.getMonth(), d: d.getDate() }; }

  var WEEK_HI = ['रविवार', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'];
  var WEEK_GU = ['રવિ', 'સોમ', 'મંગળ', 'બુધ', 'ગુરુ', 'શુક્ર', 'શનિ'];
  var MONTHS = [
    ['जनवरी', 'જાન્યુઆરી'], ['फरवरी', 'ફેબ્રુઆરી'], ['मार्च', 'માર્ચ'], ['अप्रैल', 'એપ્રિલ'], ['मई', 'મે'], ['जून', 'જૂન'],
    ['जुलाई', 'જુલાઈ'], ['अगस्त', 'ઓગસ્ટ', 'ઑગસ્ટ'], ['सितंबर', 'सितम्बर', 'સપ્ટેમ્બર'], ['अक्टूबर', 'अक्तूबर', 'ઓક્ટોબર', 'ઑક્ટોબર'],
    ['नवंबर', 'नवम्बर', 'નવેમ્બર'], ['दिसंबर', 'दिसम्बर', 'ડિસેમ્બર']];
  var MONTH_OF = {};
  MONTHS.forEach(function (names, i) { names.forEach(function (n) { MONTH_OF[normalize(n)] = i; }); });
  var MONTH_ALT = alt(Object.keys(MONTH_OF));

  // period word -> [default hour, isPM]
  var PERIOD = {};
  [['सुबह', 9, false], ['सवेरे', 9, false], ['दोपहर', 14, true], ['शाम', 18, true], ['रात', 20, true],
   ['સવારે', 9, false], ['સવાર', 9, false], ['બપોરે', 14, true], ['બપોર', 14, true], ['સાંજે', 18, true], ['સાંજ', 18, true],
   ['રાત્રે', 20, true], ['રાતે', 20, true], ['રાત', 20, true]].forEach(function (p) { PERIOD[normalize(p[0])] = { h: p[1], pm: p[2] }; });
  var PERIOD_ALT = alt(Object.keys(PERIOD));

  /**
   * Finds Hindi/Gujarati date & time phrases. Returns { found, date, time, rest }
   * (same shape as the English extractor in nlu.js).
   */
  function extractDateTime(input, now) {
    now = now || new Date();
    var text = ' ' + normalize(input) + ' ';
    var today = startOfDay(now);
    var date = null, time = null, period = null, found = false;

    function take(src, fn) {
      var m = text.match(new RegExp(src, 'u'));
      if (!m) return false;
      if (fn(m) === false) return false;
      text = text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length);
      found = true;
      return true;
    }
    var POST = '(?:\\s(?:को|तक|से\\sपहले|के\\sलिए|वाले|वाला|पर|ના\\sરોજ|સુધી|પહેલાં|માટે|વાળું|પર))?';

    // relative: "2 दिन में", "एक घंटे बाद", "બે દિવસમાં", "1 કલાક પછી"
    take('\\s(\\d+|' + NUM_ALT + '|आधे|અડધા)\\s(मिनट|घंटे|घंटा|दिन|हफ्ते|हफ्ता|सप्ताह|महीने|महीना|મિનિટ|કલાક|દિવસ|અઠવાડિય[ાુેં]+|મહિન[ાે])\\s?(?:में|बाद|के\\sबाद|માં|પછી|બાદ)(?=\\s)', function (m) {
      var n = /आधे|અડધા/.test(m[1]) ? 0.5 : num(m[1]);
      if (isNaN(n)) return false;
      var u = m[2];
      if (/मिनट|મિનિટ/.test(u) || /घंट|કલાક/.test(u)) {
        var at = new Date(now.getTime() + n * (/मिनट|મિનિટ/.test(u) ? 1 : 60) * 60000);
        date = ymd(at); time = { h: at.getHours(), min: at.getMinutes() };
      } else if (/दिन|દિવસ/.test(u)) date = ymd(addDays(today, n));
      else if (/हफ्त|सप्ताह|અઠવાડ/.test(u)) date = ymd(addDays(today, 7 * n));
      else { var mo = new Date(today); mo.setMonth(mo.getMonth() + n); date = ymd(mo); }
    });

    if (!date) take('\\s(?:परसों|પરમ\\sદિવસે|પરમદિવસે|પરમ\\sદિવસ|પરમ)' + POST + '(?=\\s)', function () { date = ymd(addDays(today, 2)); });
    if (!date) take('\\s(?:आने\\sवाला\\s|आने\\sवाले\\s)?(?:कल|આવતીકાલે|આવતી\\sકાલે|આવતીકાલ|કાલે|કાલ)' + POST + '(?=\\s)', function () { date = ymd(addDays(today, 1)); });
    if (!date) take('\\s(?:आज|આજે|આજ)' + POST + '(?=\\s)', function () { date = ymd(today); });
    if (!date) take('\\s(?:अगले|आने\\sवाले)\\s(?:हफ्ते|सप्ताह)' + POST + '(?=\\s)|\\sઆવતા\\sઅઠવાડિય[ાેું]+' + POST + '(?=\\s)', function () { date = ymd(addDays(today, 7)); });
    if (!date) take('\\s(?:अगले\\sमहीने|આવતા\\sમહિને)' + POST + '(?=\\s)', function () { var mo = new Date(today); mo.setMonth(mo.getMonth() + 1); date = ymd(mo); });
    if (!date) take('\\s(?:(?:अगले|आने\\sवाले|इस)\\s)?(' + WEEK_HI.join('|') + '|बृहस्पतिवार|वीरवार|इतवार)(?:\\s(?:को|के\\sदिन))?' + POST + '(?=\\s)', function (m) {
      var w = m[1] === 'बृहस्पतिवार' || m[1] === 'वीरवार' ? 4 : m[1] === 'इतवार' ? 0 : WEEK_HI.indexOf(m[1]);
      date = ymd(addDays(today, (w - today.getDay() + 7) % 7 || 7));
    });
    if (!date) take('\\s(?:(?:આવતા|આવતી|આવતે|આ)\\s)?(' + WEEK_GU.join('|') + ')વાર(?:ે|\\sના\\sરોજ|ના\\sદિવસે)?' + POST + '(?=\\s)', function (m) {
      var w = WEEK_GU.indexOf(m[1]);
      date = ymd(addDays(today, (w - today.getDay() + 7) % 7 || 7));
    });
    if (!date) take('\\s(\\d{1,2})\\s(' + MONTH_ALT + ')(?:ે|ના)?(?:\\s(\\d{4}))?(?:\\s?(?:को|ના\\sરોજ|એ|ના))?' + POST + '(?=\\s)', function (m) {
      var d = parseInt(m[1], 10), mi = MONTH_OF[m[2]];
      if (!(d >= 1 && d <= 31) || mi == null) return false;
      var y = m[3] ? parseInt(m[3], 10) : today.getFullYear();
      var c = new Date(y, mi, d);
      if (!m[3] && c < today) c = new Date(y + 1, mi, d);
      date = ymd(c);
    });

    // time with period: "शाम 5 बजे", "સાંજે સાડા પાંચ વાગ્યે"
    var FRAC = '(साढे|सवा|पौने|डेढ|ढाई|સાડા|સવા|પોણા|દોઢ|અઢી)';
    var CLOCK = '(?:बजे|बज|वाग्ये|વાગ્યે|વાગે|વાગ્યા|વાગ્યાથી)';
    take('\\s(?:(' + PERIOD_ALT + ')\\s(?:के\\s|को\\s|में\\s)?)?' + FRAC + '?\\s?(\\d{1,2}|' + NUM_ALT + ')?(?::(\\d{2}))?\\s?' + CLOCK + '(?:\\s(?:तक|से\\sपहले|पर|सुधी|સુધી|પહેલાં))?(?=\\s)', function (m) {
      var frac = m[2], h = m[3] != null ? num(m[3]) : NaN, mi = m[4] ? parseInt(m[4], 10) : 0;
      if (frac === 'डेढ' || frac === 'દોઢ') { h = 1; mi = 30; }
      else if (frac === 'ढाई' || frac === 'અઢી') { h = 2; mi = 30; }
      else if (isNaN(h)) return false;
      else if (frac === 'साढे' || frac === 'સાડા') mi = 30;
      else if (frac === 'सवा' || frac === 'સવા') mi = 15;
      else if (frac === 'पौने' || frac === 'પોણા') { h = h - 1; mi = 45; }
      if (h < 0 || h > 23 || mi > 59) return false;
      time = { h: h, min: mi };
      if (m[1]) period = m[1];
    });
    // a period word on its own ("कल शाम", "આજે રાત્રે")
    take('\\s(' + PERIOD_ALT + ')(?:\\s(?:को|में|के\\sसमय))?(?=\\s)', function (m) { if (period) return false; period = m[1]; });

    if (time) {
      var pd = period ? PERIOD[period] : null;
      if (pd && pd.pm && time.h < 12) {
        if (!(PERIOD[period].h === 20 && time.h < 5)) time.h += 12; // "रात 2 बजे" stays 2 AM
      } else if (!pd && time.h >= 1 && time.h <= 6) time.h += 12;     // "5 बजे" -> 5 PM
    } else if (period) {
      time = { h: PERIOD[period].h, min: 0 };
      if (!date) date = ymd(today);
    }

    return { found: found, date: date, time: time, rest: text };
  }

  /* ------------------------------------------------------------------ */
  /* commands                                                            */
  /* ------------------------------------------------------------------ */

  var KW = {
    hi: {
      uncomplete: ['पेंडिंग करो', 'पेंडिंग कर दो', 'पेंडिंग मार्क करो', 'अधूरा करो', 'अधूरा कर दो', 'अधूरा मार्क करो',
        'अधूरा है', 'अभी बाकी है', 'नहीं हुआ', 'नहीं हुआ है', 'दोबारा खोलो', 'फिर से खोलो', 'वापस पेंडिंग करो', 'अनडन करो'],
      complete: ['पूरा हो गया', 'पूरी हो गई', 'पूरे हो गए', 'पूरा हुआ', 'पूरी हुई', 'पूरा कर दिया', 'पूरा कर लिया', 'पूरी कर ली',
        'पूरी कर दी', 'पूरा करो', 'पूरा कर दो', 'पूरी करो', 'पूरी कर दो', 'पूरा मार्क करो', 'पूरा मार्क कर दो', 'पूर्ण करो',
        'हो गया', 'हो गई', 'हो चुका', 'कर लिया', 'कर दिया', 'खत्म हो गया', 'खत्म', 'समाप्त', 'कंप्लीट करो', 'कंप्लीट कर दो',
        'कंप्लीट हो गया', 'कंप्लीट', 'कम्प्लीट', 'complete', 'completed', 'mark done', 'mark as done', 'mark complete', 'mark completed', 'डन करो', 'डन कर दो', 'डन', 'done', 'मार्क डन करो', 'टिक करो'],
      delete: ['हटाओ', 'हटा दो', 'हटा दीजिए', 'हटाइए', 'हटाएं', 'हटा दें', 'हटा', 'मिटाओ', 'मिटा दो', 'डिलीट करो', 'डिलीट कर दो',
        'डिलीट', 'delete', 'रिमूव करो', 'रिमूव कर दो', 'रिमूव', 'remove', 'निकालो', 'निकाल दो', 'कैंसिल करो', 'कैंसिल कर दो',
        'रद्द करो', 'रद्द कर दो', 'कैंसिल', 'cancel', 'clear'],
      create: ['जोड़ो', 'जोड़ दो', 'जोड़ें', 'जोड़िए', 'जोड़ दीजिए', 'जोड़ना', 'जोड़ लो', 'ऐड करो', 'ऐड कर दो', 'ऐड कीजिए', 'ऐड', 'एड करो',
        'एड कर दो', 'एड', 'add करो', 'add कर दो', 'add', 'बनाओ', 'बना दो', 'बनाइए', 'लिखो', 'लिख लो', 'लिख दो', 'लिख लीजिए',
        'नोट करो', 'नोट कर लो', 'सेव करो', 'याद दिलाना', 'याद दिलाओ', 'याद दिला देना', 'याद रखना', 'याद रखो', 'रिमाइंड करना',
        'रिमाइंडर लगाओ', 'क्रिएट करो', 'क्रिएट', 'create', 'नया टास्क', 'new task', 'सेव', 'नोट', 'save', 'note'],
      search: ['ढूंढो', 'ढूंढ दो', 'ढूंढिए', 'ढूंढना', 'खोजो', 'खोज दो', 'खोजिए', 'सर्च करो', 'सर्च कर दो', 'सर्च', 'search करो',
        'search', 'फाइंड करो', 'फाइंड', 'find', 'कहां है', 'है क्या', 'हैं क्या', 'मिला क्या'],
      list: ['दिखाओ', 'दिखा दो', 'दिखाइए', 'दिखाएं', 'बताओ', 'बता दो', 'बताइए', 'सुनाओ', 'सुना दो', 'पढ़ो', 'पढ़कर सुनाओ',
        'लिस्ट करो', 'लिस्ट', 'show', 'list', 'क्या क्या है', 'क्या क्या हैं', 'क्या हैं', 'कौन से हैं', 'कितने हैं'],
      update: ['बदलो', 'बदल दो', 'बदलिए', 'बदल दीजिए', 'बदलें', 'अपडेट करो', 'अपडेट कर दो', 'अपडेट', 'update', 'एडिट करो',
        'एडिट', 'edit', 'चेंज करो', 'चेंज कर दो', 'चेंज', 'change', 'कर दो', 'करो', 'कर दीजिए', 'कीजिए', 'रख दो', 'रखो',
        'सेट करो', 'सेट कर दो', 'शिफ्ट करो', 'शिफ्ट कर दो', 'आगे बढ़ा दो', 'टाल दो', 'नाम बदलो', 'नाम बदल दो', 'सेट', 'शिफ्ट', 'रिनेम', 'rename']
    },
    gu: {
      uncomplete: ['પેન્ડિંગ કરો', 'પેન્ડિંગ કરી દો', 'અધૂરું કરો', 'અધૂરું છે', 'હજી બાકી છે', 'નથી થયું', 'ફરી ખોલો', 'ફરીથી ખોલો'],
      complete: ['પૂરું થઈ ગયું', 'પૂરું થયું', 'પૂરું કરો', 'પૂરું કરી દો', 'પૂરું કર્યું', 'પૂરું કરી દીધું', 'પૂરું કરી લીધું',
        'પૂર્ણ કરો', 'પૂર્ણ થયું', 'થઈ ગયું', 'થઈ ગઈ', 'કરી લીધું', 'કરી દીધું', 'પતી ગયું', 'પતાવી દીધું', 'પૂરી થઈ ગઈ',
        'કમ્પ્લીટ કરો', 'કમ્પ્લીટ', 'કંપ્લીટ', 'કમ્પલીટ', 'complete', 'completed', 'ડન', 'done', 'ડન કરો', 'mark done', 'mark as done'],
      delete: ['કાઢી નાખો', 'કાઢી નાંખો', 'કાઢી દો', 'કાઢો', 'હટાવો', 'હટાવી દો', 'હટાવી નાખો', 'ભૂંસી નાખો', 'ડિલીટ કરો',
        'ડિલીટ કરી દો', 'ડિલીટ', 'delete', 'રિમૂવ કરો', 'રિમૂવ', 'remove', 'રદ કરો', 'રદ કરી દો', 'કેન્સલ કરો', 'cancel', 'clear'],
      create: ['ઉમેરો', 'ઉમેરી દો', 'ઉમેરજો', 'ઉમેરવું', 'ઉમેરી લો', 'એડ કરો', 'એડ કરી દો', 'એડ', 'ઍડ', 'add', 'બનાવો',
        'બનાવી દો', 'લખો', 'લખી લો', 'લખી દો', 'નોંધો', 'નોંધી લો', 'નોટ કરો', 'યાદ અપાવજો', 'યાદ કરાવજો', 'યાદ અપાવો',
        'યાદ રાખજો', 'યાદ રાખો', 'ક્રિએટ કરો', 'ક્રિએટ', 'create', 'નવું ટાસ્ક', 'નવો ટાસ્ક', 'new task', 'સેવ કરો'],
      search: ['શોધો', 'શોધી આપો', 'શોધી દો', 'શોધ', 'સર્ચ કરો', 'સર્ચ', 'search', 'ક્યાં છે', 'છે કે નહીં', 'મળે છે'],
      list: ['બતાવો', 'બતાવી દો', 'બતાવજો', 'દેખાડો', 'દેખાડી દો', 'સંભળાવો', 'વાંચો', 'વાંચી સંભળાવો', 'show', 'list',
        'શું શું છે', 'શું છે', 'કેટલા છે', 'કયા છે'],
      update: ['બદલો', 'બદલી દો', 'બદલી નાખો', 'બદલજો', 'અપડેટ કરો', 'અપડેટ', 'update', 'એડિટ કરો', 'એડિટ', 'edit',
        'ચેન્જ કરો', 'ચેન્જ', 'change', 'કરી દો', 'કરો', 'કરજો', 'રાખો', 'રાખી દો', 'સેટ કરો', 'સેટ કરી દો', 'શિફ્ટ કરો',
        'આગળ કરો', 'નામ બદલો', 'સેટ', 'rename']
    }
  };
  var PRIORITY = ['uncomplete', 'complete', 'delete', 'create', 'search', 'list', 'update'];
  var KW_RE = {};
  ['hi', 'gu'].forEach(function (lang) {
    KW_RE[lang] = PRIORITY.map(function (intent) {
      return { intent: intent, re: new RegExp('(?:^|\\s)(' + alt(KW[lang][intent]) + ')(?=\\s|$)', 'gu') };
    });
  });

  /** The action phrase that ends last in the sentence (Hindi/Gujarati put the verb last). */
  function lastKeyword(text, lang) {
    var best = null;
    KW_RE[lang].forEach(function (entry, pri) {
      entry.re.lastIndex = 0;
      var m;
      while ((m = entry.re.exec(text))) {
        var start = m.index + m[0].length - m[1].length, end = start + m[1].length;
        var c = { intent: entry.intent, start: start, end: end, len: m[1].length, pri: pri };
        if (!best || end > best.end || (end === best.end && (c.len > best.len || (c.len === best.len && pri < best.pri)))) best = c;
        entry.re.lastIndex = m.index + 1;
      }
    });
    return best;
  }

  var LEAD_VERBS = {
    create: ['add', 'create', 'ऐड', 'एड', 'क्रिएट', 'એડ', 'ઍડ', 'ક્રિએટ'],
    delete: ['delete', 'remove', 'cancel', 'डिलीट', 'रिमूव', 'कैंसिल', 'ડિલીટ', 'રિમૂવ', 'કેન્સલ'],
    complete: ['complete', 'finish', 'mark done', 'mark as done', 'कंप्लीट', 'कम्प्लीट', 'कमप्लीट', 'કમ્પ્લીટ', 'કંપ્લીટ'],
    update: ['update', 'change', 'edit', 'rename', 'अपडेट', 'चेंज', 'एडिट', 'रिनेम', 'અપડેટ', 'ચેન્જ', 'એડિટ'],
    search: ['search', 'find', 'सर्च', 'फाइंड', 'સર્ચ'],
    list: ['show', 'list', 'लिस्ट']
  };
  var LEAD_RE_LIST = Object.keys(LEAD_VERBS).map(function (intent) {
    return { intent: intent, re: new RegExp('^(' + alt(LEAD_VERBS[intent]) + ')(?=\\s|$)', 'u') };
  });
  function leadingVerb(text) {
    for (var i = 0; i < LEAD_RE_LIST.length; i++) {
      var m = text.match(LEAD_RE_LIST[i].re);
      if (m) return { intent: LEAD_RE_LIST[i].intent, start: 0, end: m[1].length, len: m[1].length, pri: 0 };
    }
    return null;
  }

  var EXACT = {
    help: exactRe(['मदद', 'मदद करो', 'हेल्प', 'help', 'क्या बोल सकते हैं', 'मैं क्या बोल सकता हूं', 'મદદ', 'મદદ કરો', 'હેલ્પ', 'હું શું બોલી શકું']),
    stop: exactRe(['सुनना बंद करो', 'बंद करो', 'बंद कर दो', 'माइक बंद करो', 'रुको', 'रुक जाओ', 'स्टॉप', 'बस', 'बस करो', 'stop', 'अलविदा', 'बाय',
      'સાંભળવાનું બંધ કરો', 'બંધ કરો', 'બંધ કરી દો', 'માઈક બંધ કરો', 'રોકો', 'રોકાઈ જાઓ', 'સ્ટોપ', 'બસ', 'આવજો']),
    clearSearch: exactRe(['सर्च हटाओ', 'सर्च बंद करो', 'खोज हटाओ', 'सर्च क्लियर करो', 'क्लियर सर्च', 'सब कुछ दिखाओ', 'सब दिखाओ',
      'સર્ચ હટાવો', 'સર્ચ બંધ કરો', 'શોધ હટાવો', 'બધું બતાવો', 'સર્ચ ક્લિયર કરો']),
    thanks: exactRe(['धन्यवाद', 'शुक्रिया', 'थैंक यू', 'थैंक्स', 'આભાર', 'થેંક યુ', 'થેન્ક્સ', 'ધન્યવાદ']),
    greet: exactRe(['नमस्ते', 'नमस्कार', 'हेलो', 'हाय', 'નમસ્તે', 'નમસ્કાર', 'હેલો', 'હાય', 'કેમ છો']),
    cancel: exactRe(['रहने दो', 'छोड़ो', 'कैंसिल', 'रद्द करो', 'कोई बात नहीं', 'રહેવા દો', 'જવા દો', 'કેન્સલ', 'કંઈ નહીં', 'રદ કરો'])
  };

  var LIST_WORDS = new RegExp('(?:^|\\s)(?:' + alt(['सारे', 'सारी', 'सभी', 'सब', 'मेरे', 'मेरी', 'मेरा', 'टास्क', 'टास्क्स', 'काम',
    'कामों', 'लिस्ट', 'सूची', 'क्या', 'कौन से', 'कौनसे', 'कितने', 'हैं', 'है', 'को', 'पेंडिंग', 'बाकी', 'अधूरे', 'अधूरा', 'पूरे',
    'पूरा', 'पूरी', 'हुए', 'हुआ', 'कंप्लीटेड', 'कंप्लीट', 'हो', 'चुके', 'गए', 'वाले', 'all', 'my', 'tasks', 'task', 'pending',
    'completed', 'done', 'में', 'और', 'कौन', 'से', 'me', 'show', 'list', 'the', 'of', 'please',
    'બધા', 'બધાં', 'બધું', 'મારા', 'મારાં', 'મારું', 'ટાસ્ક', 'કામ', 'લિસ્ટ', 'યાદી', 'શું', 'કયા', 'કેટલા', 'છે', 'ને',
    'પેન્ડિંગ', 'બાકી', 'અધૂરા', 'અધૂરાં', 'પૂરા', 'પૂરાં', 'થયેલા', 'થઈ', 'ગયેલા', 'કમ્પ્લીટ', 'પૂર્ણ', 'અને']) + ')(?=\\s|$)', 'gu');
  var DONE_WORDS = phraseRe(['पूरे', 'पूरा', 'पूरी', 'हो चुके', 'कंप्लीटेड', 'कंप्लीट', 'completed', 'done', 'પૂરા', 'પૂરાં', 'પૂર્ણ', 'કમ્પ્લીટ', 'થયેલા', 'થઈ ગયેલા']);
  var OPEN_WORDS = phraseRe(['पेंडिंग', 'बाकी', 'अधूरे', 'अधूरा', 'pending', 'પેન્ડિંગ', 'બાકી', 'અધૂરા', 'અધૂરાં']);
  var QUESTION = phraseRe(['क्या', 'कौन से', 'कौनसे', 'कितने', 'શું', 'કયા', 'કેટલા']);

  function listFilter(t) {
    var done = DONE_WORDS.test(t), open = OPEN_WORDS.test(t);
    return done && !open ? 'completed' : open && !done ? 'pending' : 'all';
  }
  function withoutListWords(t) { return tidy(t.replace(LIST_WORDS, ' ').replace(LIST_WORDS, ' ')); }

  var DESC_RE = {
    hi: /(?:^|\s)(?:और\s)?(?:विवरण|डिस्क्रिप्शन|डिटेल्स|डिटेल|description)\s*(?:है|में|:)?\s+(.+)$/u,
    gu: /(?:^|\s)(?:અને\s)?(?:વિગત|ડિસ્ક્રિપ્શન|નોંધ|વર્ણન|description)\s*(?:છે|માં|:)?\s+(.+)$/u
  };
  var FIELD = {
    hi: /^(.+?)\s+(?:का|की|के)\s+(नाम|समय|टाइम|तारीख|डेट|दिन|वक्त|विवरण|डिस्क्रिप्शन|नोट|डिटेल|name|title|time|date|description)(?:\s+(.*))?$/u,
    gu: /^(.+?)\s*(?:નું|ની|ના|નો)\s+(નામ|સમય|ટાઈમ|તારીખ|દિવસ|વખત|વિગત|ડિસ્ક્રિપ્શન|નોંધ|વર્ણન)(?:\s+(.*))?$/u
  };
  var TO = { hi: /^(.+?)\s+को\s+(.+)$/u, gu: /^(.+?)\s*ને\s+(.+)$/u };
  function fieldName(w) {
    if (/^(?:नाम|નામ|name|title)$/.test(w)) return 'title';
    if (/^(?:विवरण|डिस्क्रिप्शन|नोट|डिटेल|વિગત|ડિસ્ક્રિપ્શન|નોંધ|વર્ણન|description)$/.test(w)) return 'description';
    return 'due';
  }

  /** Task title from a create phrase: "दूध खरीदने का टास्क" -> "दूध खरीदना". */
  function titleOf(s, lang) {
    var t = normalize(s);
    if (lang === 'hi') t = t.replace(/(\S{2,})ने\s+(?:का|की|के)(?=\s+(?:टास्क|काम|task)|\s*$)/u, '$1ना')
      .replace(/([a-z]{2,})ne\s+(?:का|की|के)(?=\s+(?:टास्क|काम|task)|\s*$)/u, '$1na');
    // "મીટિંગનું ટાસ્ક" -> "મીટિંગ", but keep verbal nouns like "દૂધ લેવાનું"
    if (lang === 'gu') t = t.replace(/(\S{2,}?)(?:નું|ની|નો|ના)(?=\s+(?:ટાસ્ક|કામ)(?:\s|$))/u, function (m, w) { return /વા$/.test(w) ? m : w; });
    t = cleanEdges(t, lang);
    return /^[a-z]/.test(t) ? t.charAt(0).toUpperCase() + t.slice(1) : t;
  }

  function buildDraft(text, now, extract, lang) {
    lang = detect(text) || lang || 'hi';
    var p = extract(text, now);
    var titleSrc = p.rest, description = '';
    var dm = titleSrc.match(DESC_RE[lang]);
    if (dm) { description = tidy(dm[1]); titleSrc = titleSrc.slice(0, dm.index); }
    return { title: titleOf(titleSrc, lang), description: description, parsed: p };
  }

  /**
   * Parses a Hindi/Gujarati sentence. `extract` is the combined date extractor from nlu.js.
   * Returns the same command shapes as nlu.parseCommand, or {intent:'unknown'}.
   */
  function parse(raw, now, lang, extract) {
    lang = detect(raw) || (lang === 'gu' ? 'gu' : 'hi');
    var text = collapseVerbs(normalize(raw));
    if (!text) return { intent: 'empty' };
    var bare = tidy(text.replace(TRAIL_RE[lang], '').replace(/^(?:प्लीज|कृपया|પ્લીઝ|કૃપા કરીને)\s+/u, ''));
    var k;
    for (k in EXACT) if (EXACT[k].test(text) || EXACT[k].test(bare)) return { intent: k };

    // "क्या बाकी है?", "मेरे कितने टास्क पूरे हुए", "બાકી ટાસ્ક કયા છે"
    if (QUESTION.test(text) && !withoutListWords(text)) return { intent: 'list', filter: listFilter(text) };

    var p = extract(text, now);
    var rest = normalize(p.rest);
    // English word order ("रिमूव पेंडिंग एड", "add करो दूध"): a sentence that STARTS with
    // an action word is decided by that word, not by the last one.
    var hit = leadingVerb(rest) || lastKeyword(rest, lang);
    if (!hit) return { intent: 'unknown', text: raw };

    var before = tidy(rest.slice(0, hit.start)), after = tidy(rest.slice(hit.end));
    var main = before || after;

    switch (hit.intent) {
      case 'create': {
        var titleSrc = before || after, description = '';
        var dm = titleSrc.match(DESC_RE[lang]);
        if (dm) { description = tidy(dm[1]); titleSrc = titleSrc.slice(0, dm.index); }
        if (before && after) {
          var da = after.match(DESC_RE[lang]) || after.match(/^(?:विवरण|डिस्क्रिप्शन|વિગત|ડિસ્ક્રિપ્શન|નોંધ)\s*(.*)$/u);
          if (da) description = tidy(da[1]);
        }
        return { intent: 'create', draft: { title: titleOf(titleSrc, lang), description: description, parsed: p } };
      }
      case 'delete':
      case 'complete':
      case 'uncomplete':
        return { intent: hit.intent, target: targetOf(main, lang) };
      case 'search':
        return { intent: 'search', query: cleanEdges(main, lang) };
      case 'list': {
        var leftover = withoutListWords(tidy(before + ' ' + after));
        if (!leftover) return { intent: 'list', filter: listFilter(text) };
        return { intent: 'search', query: cleanEdges(leftover, lang) };
      }
      case 'update': {
        var src = before || after, target = src, value = '', field = null, m;
        if ((m = src.match(FIELD[lang]))) { target = m[1]; field = fieldName(m[2]); value = m[3] || ''; }
        else if ((m = src.match(TO[lang]))) { target = m[1]; value = m[2]; }
        value = tidy(value.replace(/\s+(?:में|पर|माँ|માં|પર|ના|નું)$/u, ''));
        var split = { target: targetOf(target, lang), value: value, field: field };
        if (p.found) {
          if (!value) { split.field = field || 'due'; split.parsed = p; }
          else if (!field || field === 'due') { split.field = null; split.parsed = { found: true, date: p.date, time: p.time, rest: value }; }
        }
        return { intent: 'update', splits: [split] };
      }
    }
    return { intent: 'unknown', text: raw };
  }

  /* ------------------------------------------------------------------ */
  /* language switching by voice                                         */
  /* ------------------------------------------------------------------ */

  var LANG_WORDS = {
    en: ['english', 'इंग्लिश', 'अंग्रेजी', 'ઇંગ્લિશ', 'ઈંગ્લિશ', 'અંગ્રેજી'],
    hi: ['hindi', 'हिंदी', 'हिन्दी', 'હિન્દી', 'હિંદી'],
    gu: ['gujarati', 'गुजराती', 'ગુજરાતી'],
    mix: ['hinglish', 'mix', 'mixed', 'mix mode', 'mixed mode', 'hindi english', 'hindi and english', 'हिंग्लिश', 'मिक्स', 'मिक्स मोड',
      'हिंदी इंग्लिश', 'हिंदी और इंग्लिश', 'હિંગ્લિશ', 'મિક્સ', 'મિક્સ મોડ']
  };
  var SWITCH_PRE = '(?:(?:switch|change|speak|talk|reply|listen)(?:\\s+(?:the\\s+)?language)?(?:\\s+(?:to|in))?\\s+|(?:भाषा|ભાષા|language)\\s+|स्विच\\s+(?:टू\\s+)?|ચેન્જ\\s+|સ્વિચ\\s+)?';
  var SWITCH_POST = '(?:\\s+(?:language|mode|please|में|मे|माँ|માં|ma|mein|me|भाषा|ભાષા))?(?:\\s+(?:बोलो|बोलिए|बात\\s+करो|करो|कर\\s+दो|बोलना|સમજો|બોલો|વાત\\s+કરો|કરો|કરી\\s+દો|bolo|baat\\s+karo|please))?';
  var SWITCH_RE = {};
  Object.keys(LANG_WORDS).forEach(function (l) {
    SWITCH_RE[l] = new RegExp('^' + SWITCH_PRE + '(?:' + alt(LANG_WORDS[l]) + ')' + SWITCH_POST + '$', 'u');
  });

  function languageSwitch(text) {
    var t = normalize(text);
    for (var l in SWITCH_RE) if (SWITCH_RE[l].test(t)) return l;
    return null;
  }

  return {
    detect: detect, normalize: normalize, cleanEdges: cleanEdges, isPronoun: isPronoun, parseIndex: parseIndex,
    isYes: isYes, isNo: isNo, extractDateTime: extractDateTime, parse: parse, buildDraft: buildDraft,
    languageSwitch: languageSwitch, isHinglish: isHinglish, romanToDev: romanToDev, devToRoman: devToRoman,
    devToGuj: devToGuj, gujToDev: gujToDev, looksGujarati: looksGujarati, smallTalk: smallTalk,
    isRomanIndicWord: function (w) { return Object.prototype.hasOwnProperty.call(ROMAN, String(w).toLowerCase()); }
  };
});
