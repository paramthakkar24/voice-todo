'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createStore } = require('../js/store.js');
const { createAssistant } = require('../js/assistant.js');
const nlu = require('../js/nlu.js');

const NOW = new Date(2026, 11, 3, 10, 0, 0); // Thursday

function setup(lang) {
  const data = {};
  const storage = { getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } };
  const store = createStore(storage);
  const bot = createAssistant({ store, now: () => NOW, lang, replies: 'spoken', askSchedule: false });
  return { store, bot, say: (t) => bot.handle(t), titles: () => store.all().map((t) => t.title) };
}

test('Hindi: create, list, search, update, complete, delete', () => {
  const { say, store, titles } = setup('hi');

  let r = say('कल शाम 5 बजे दूध लेने का टास्क जोड़ो');
  assert.equal(r.kind, 'success');
  assert.match(r.say, /"दूध लेना" जोड़ दिया, समय कल शाम 5 बजे/);
  const t = store.all()[0];
  assert.equal(new Date(t.due).getDate(), 4);
  assert.equal(new Date(t.due).getHours(), 17);

  say('ऐड करो मीटिंग की तैयारी');
  assert.deepEqual(titles(), ['दूध लेना', 'मीटिंग की तैयारी']);

  r = say('मेरे सारे टास्क दिखाओ');
  assert.match(r.say, /आपके 2 टास्क बाकी हैं और 0 पूरे/);

  r = say('दूध वाला टास्क ढूंढो');
  assert.match(r.say, /1 टास्क मिले/);
  assert.equal(r.view.resultIds.length, 1);
  say('सर्च हटाओ');

  r = say('दूध वाले टास्क को 11 बजे कर दो');
  assert.equal(r.kind, 'success', r.say);
  assert.equal(new Date(store.all()[0].due).getHours(), 11);
  assert.equal(new Date(store.all()[0].due).getDate(), 4); // date kept

  r = say('मीटिंग का नाम टीम मीटिंग की तैयारी कर दो');
  assert.equal(r.kind, 'success', r.say);
  assert.ok(titles().includes('टीम मीटिंग की तैयारी'));

  r = say('दूध वाला टास्क पूरा हो गया');
  assert.match(r.say, /पूरा मार्क कर दिया/);
  assert.equal(store.all()[0].completed, true);
  r = say('इसे पेंडिंग करो');
  assert.equal(store.all()[0].completed, false);

  r = say('दूध वाला टास्क हटाओ');                    // a clear name: deleted at once
  assert.equal(r.kind, 'success');
  assert.match(r.say, /हटा दिया/);
  r = say('नहीं');                                     // right after: brought back
  assert.equal(titles().length, 2);
  r = say('दूध वाला टास्क हटाओ');
  assert.match(r.say, /हटा दिया/);
  assert.deepEqual(titles(), ['टीम मीटिंग की तैयारी']);
});

test('Hindi: missing name, duplicate, ambiguity, ordinals, status words', () => {
  const { say, titles, store } = setup('hi');
  let r = say('एक नया टास्क जोड़ो');
  assert.match(r.say, /टास्क का नाम क्या रखूं/);
  r = say('बिजली का बिल भरना');
  assert.match(r.say, /"बिजली का बिल भरना" जोड़ दिया/);

  r = say('बिजली का बिल भरने का टास्क जोड़ो');
  assert.equal(r.kind, 'confirm');
  assert.match(r.say, /पहले से/);
  say('नहीं');
  assert.equal(titles().length, 1);

  say('टीम मीटिंग का टास्क जोड़ो');
  say('क्लाइंट मीटिंग का टास्क जोड़ो');
  r = say('मीटिंग वाला टास्क हटाओ');
  assert.equal(r.kind, 'clarify');
  r = say('दूसरा वाला');                              // picked: deleted, no second question
  assert.equal(r.kind, 'success');
  assert.equal(titles().length, 2);

  r = say('पेंडिंग वाला पूरा कर दो');
  assert.equal(r.kind, 'clarify'); // two pending tasks -> which one?
  r = say('पहला');
  assert.equal(r.kind, 'success');
  assert.equal(store.all().filter((t) => t.completed).length, 1);
});

test('Gujarati: full flow', () => {
  const { say, store, titles } = setup('gu');
  let r = say('આવતીકાલે સાંજે 5 વાગ્યે દૂધ લેવાનું ટાસ્ક ઉમેરો');
  assert.match(r.say, /"દૂધ લેવાનું" ઉમેરી દીધું, સમય આવતીકાલે સાંજે 5 વાગ્યે/);
  say('એડ કરો બેંકમાં જવું');
  r = say('મારા બધા ટાસ્ક બતાવો');
  assert.match(r.say, /તમારા 2 ટાસ્ક બાકી છે/);
  r = say('દૂધ વાળું ટાસ્ક શોધો');
  assert.match(r.say, /1 ટાસ્ક મળ્યા/);
  r = say('દૂધ વાળા ટાસ્કને 11 વાગ્યે કરી દો');
  assert.equal(r.kind, 'success', r.say);
  assert.equal(new Date(store.all()[0].due).getHours(), 11);
  r = say('દૂધ વાળું ટાસ્ક પૂરું થઈ ગયું');
  assert.match(r.say, /પૂરું થયેલું માર્ક કર્યું/);
  r = say('બેંક વાળું ટાસ્ક કાઢી નાખો');               // a clear name: deleted at once
  assert.equal(r.kind, 'success');
  assert.match(r.say, /કાઢી નાખ્યું/);
  assert.deepEqual(titles(), ['દૂધ લેવાનું']);
  r = say('શું બાકી છે');
  assert.match(r.say, /કોઈ ટાસ્ક બાકી નથી/);
});

test('switching language by voice changes replies; English still works in Hindi mode', () => {
  const { bot, say } = setup('en');
  let r = say('switch to Hindi');
  assert.equal(r.switchLang, 'hi');
  assert.equal(bot.getLang(), 'hi');
  assert.match(r.say, /हिंदी/);
  r = say('add a task to buy milk'); // English sentence while in Hindi mode
  assert.match(r.say, /"Buy milk" जोड़ दिया/);
  r = say('ગુજરાતી');
  assert.equal(bot.getLang(), 'gu');
  r = say('इंग्लिश में बोलो');
  assert.equal(bot.getLang(), 'en');
  assert.match(r.say, /English/);
});

test('Hindi/Gujarati dates and numbers', () => {
  const ex = (s) => nlu.extractDateTime(s, NOW);
  let r = ex('परसों सुबह साढ़े नौ बजे डॉक्टर');
  assert.equal(r.date.d, 5);
  assert.deepEqual(r.time, { h: 9, min: 30 });
  r = ex('सोमवार को रात 8 बजे');
  assert.equal(r.date.d, 7);
  assert.equal(r.time.h, 20);
  r = ex('२ दिन में');
  assert.equal(r.date.d, 5);
  r = ex('આવતા સોમવારે બપોરે 2 વાગ્યે');
  assert.equal(r.date.d, 7);
  assert.equal(r.time.h, 14);
  r = ex('15 ડિસેમ્બરે');
  assert.equal(r.date.d, 15);
  r = ex('15 ડિસેમ્બર ના રોજ');
  assert.equal(r.date.d, 15);
});
