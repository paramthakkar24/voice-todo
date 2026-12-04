'use strict';
// Mix mode: Hindi + English + Gujarati in any combination, replies follow the spoken language.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createStore } = require('../js/store.js');
const { createAssistant } = require('../js/assistant.js');

const NOW = new Date(2026, 11, 3, 10, 0, 0);

function setup() {
  const data = {};
  const store = createStore({ getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } });
  const bot = createAssistant({ store, now: () => NOW, askSchedule: false, lang: 'mix', replies: 'spoken' });
  return { store, bot, say: (t) => bot.handle(t), titles: () => store.all().map((t) => t.title) };
}

test('small talk in any language, reply in the same language', () => {
  const { say } = setup();
  let r = say('good morning kese ho');
  assert.equal(r.replyLang, 'hi');
  assert.match(r.say, /सुप्रभात! मैं बढ़िया हूं/);
  r = say('Good morning, how are you?');
  assert.equal(r.replyLang, 'en');
  assert.match(r.say, /Good morning! I'm doing well/);
  r = say('કેમ છો');
  assert.match(r.say, /હું મજામાં છું/);
  r = say('केम छो'); // Gujarati heard by the Hindi recogniser
  assert.equal(r.replyLang, 'gu');
  r = say('kem cho');
  assert.equal(r.replyLang, 'gu');
  r = say('नमस्ते');
  assert.match(r.say, /^नमस्ते!/);
});

test('Hinglish in English letters: add, list, update, complete, delete', () => {
  const { say, store, titles } = setup();
  let r = say('kal shaam 5 baje meeting add karo');
  assert.equal(r.kind, 'success', r.say);
  assert.equal(r.replyLang, 'hi');
  assert.match(r.say, /"Meeting" जोड़ दिया, समय कल शाम 5 बजे/);
  say('doodh lene ka task add karo');
  assert.deepEqual(titles(), ['Meeting', 'Doodh lena']);
  r = say('saare task dikhao');
  assert.match(r.say, /2 टास्क बाकी/);
  r = say('meeting ko 11 baje kar do');
  assert.equal(new Date(store.all()[0].due).getHours(), 11);
  r = say('meeting wala task pura ho gaya');
  assert.equal(store.all()[0].completed, true);
  r = say('doodh wala task delete karo');           // a clear name: deleted at once
  assert.equal(r.kind, 'success');
  assert.deepEqual(titles(), ['Meeting']);
});

test('Hindi + English in one sentence (Devanagari and Latin mixed)', () => {
  const { say, titles, store } = setup();
  say('dentist appointment add कर दो tomorrow 4 pm');
  assert.deepEqual(titles(), ['Dentist appointment']);
  assert.equal(new Date(store.all()[0].due).getHours(), 16);
  let r = say('dentist वाला task complete करो');
  assert.equal(r.kind, 'success', r.say);
  r = say('ऐड अ टास्क टू कॉल मॉम टुमारो'); // English spoken, written in Devanagari
  assert.equal(r.kind, 'success', r.say);
  assert.equal(new Date(store.all()[1].due).getDate(), 4);
});

test('Gujarati heard by the Hindi recogniser (Devanagari letters) is understood', () => {
  const { say, titles, store } = setup();
  let r = say('आवतीकाले सांजे 5 वाग्ये दूध लेवानुं टास्क उमेरो');
  assert.equal(r.replyLang, 'gu');
  assert.match(r.say, /"દૂધ લેવાનું" ઉમેરી દીધું, સમય આવતીકાલે સાંજે 5 વાગ્યે/);
  r = say('मारा बधा टास्क बतावो');
  assert.match(r.say, /તમારા 1 ટાસ્ક બાકી છે/);
  r = say('दूध वाळुं टास्क काढी नाखो');               // a clear name: deleted at once
  assert.equal(r.kind, 'success');
  assert.deepEqual(titles(), []);
  assert.equal(store.all().length, 0);
});

test('one task, three scripts: added in English, found in Hindi, completed in Gujarati', () => {
  const { say, store } = setup();
  say('add a task for the team meeting');
  let r = say('मीटिंग वाला टास्क ढूंढो');
  assert.match(r.say, /1 टास्क मिले/);
  r = say('મીટિંગ વાળું ટાસ્ક પૂરું થઈ ગયું');
  assert.equal(r.kind, 'success', r.say);
  assert.equal(store.all()[0].completed, true);
});

test('plain English still works and replies in English in mix mode', () => {
  const { say, titles } = setup();
  let r = say('Create a task to complete my assignment.');
  assert.equal(r.replyLang, 'en');
  assert.match(r.say, /"Complete my assignment" is on your list/);
  r = say('Delete my assignment task');
  r = say('yes');
  assert.deepEqual(titles(), []);
});

test('screenshot case: "रिमूव पेंडिंग एड" removes the pending task "Ad" (and replies in English)', () => {
  const { createStore: cs } = require('../js/store.js');
  const data = {};
  const store = cs({ getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } });
  const bot = createAssistant({ store, now: () => NOW, askSchedule: false, lang: 'mix' }); // default: English replies
  store.add({ title: 'Ad' }, NOW);
  store.add({ title: 'Buy milk' }, NOW);
  let r = bot.handle('रिमूव पेंडिंग एड');
  assert.equal(r.kind, 'confirm', r.say);
  assert.equal(r.say, 'Should I delete "Ad"?');
  r = bot.handle('हां');
  assert.equal(r.say, 'Done, "Ad" is deleted.');
  assert.deepEqual(store.all().map((t) => t.title), ['Buy milk']);

  r = bot.handle('remove pending buy milk');
  assert.equal(r.kind, 'confirm');
  bot.handle('no');
  r = bot.handle('kal shaam 5 baje meeting add karo');
  assert.equal(r.say, 'Done! "Meeting" is on your list for tomorrow at 5 PM.');
  r = bot.handle('good morning kese ho');
  assert.match(r.say, /^Good morning! I'm doing well/);
  r = bot.handle('ऐड करो एड'); // "add ad" — a junk title, so it asks for the name
  assert.match(r.say, /What's the task?/);
});

test('Mix mode = English (India) recognizer output: English, Hinglish and Gujarati in English letters', () => {
  const { createStore: cs } = require('../js/store.js');
  const data = {};
  const store = cs({ getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } });
  const bot = createAssistant({ store, now: () => NOW, askSchedule: false, lang: 'mix' }); // English replies (app default)
  const titles = () => store.all().map((t) => t.title);

  let r = bot.handle('Add a task to call the bank tomorrow');
  assert.equal(r.say, 'Done! "Call the bank" is on your list for tomorrow.');
  r = bot.handle('aavtikale saanje 5 vagye doodh levanu task umero');
  assert.equal(r.say, 'Done! "Doodh levanu" is on your list for tomorrow at 5 PM.');
  r = bot.handle('kal subah 10 baje meeting add karo');
  assert.equal(r.say, 'Done! "Meeting" is on your list for tomorrow at 10 AM.');
  r = bot.handle('mara badha task batavo');
  assert.match(r.say, /^You have 3 to do/);
  r = bot.handle('meeting valu task puru thai gayu');
  assert.match(r.say, /"Meeting" is done/);
  r = bot.handle('doodh valu task kadhi nakho');
  assert.equal(r.say, 'Deleted "Doodh levanu". Say "undo" if you didn\'t mean that.');
  r = bot.handle('delete the bank task');
  assert.equal(r.say, 'Deleted "Call the bank". Say "undo" if you didn\'t mean that.');
  assert.deepEqual(titles(), ['Meeting']);
  r = bot.handle('remove');            // command word alone must not become a task; offers the last one, confirmed
  assert.equal(r.say, 'Should I delete "Meeting"?');
  r = bot.handle('na');
  assert.deepEqual(titles(), ['Meeting']);
});

test('Hindi recognizer writing "yes" as "एस"/"यस" still confirms', () => {
  const { createStore: cs } = require('../js/store.js');
  const data = {};
  const store = cs({ getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } });
  const bot = createAssistant({ store, now: () => NOW, askSchedule: false, lang: 'hi' });
  store.add({ title: 'Ad' }, NOW);
  bot.handle('रिमूव लास्ट');                       // "the last one": it asks
  const r = bot.handle('एस डिलीट');
  assert.equal(r.say, 'Done, "Ad" is deleted.');
});

test('several tasks at once: "first and second", misheard "first 10 second Bhoot", "both", "1 and 3", "all pending"', () => {
  const { createStore: cs } = require('../js/store.js');
  const mk = () => {
    const data = {};
    const store = cs({ getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } });
    const bot = createAssistant({ store, now: () => NOW, askSchedule: false, lang: 'mix' });
    ['रिमूव पेंडिंग', 'रिमूव', 'Buy milk'].forEach((t) => store.add({ title: t }, NOW));
    return { store, bot, titles: () => store.all().map((t) => t.title) };
  };

  // the screenshot: "remove pending" -> which one? -> "first 10 second Bhoot"
  let { bot, titles } = mk();
  let r = bot.handle('remove pending');
  assert.equal(r.kind, 'clarify');
  r = bot.handle('first 10 second Bhoot');
  assert.equal(r.kind, 'confirm', r.say);
  assert.equal(r.say, 'Should I delete "रिमूव पेंडिंग" and "रिमूव"?');
  r = bot.handle('yes');
  assert.equal(r.say, 'Done, I deleted 2 tasks.');
  assert.deepEqual(titles(), ['Buy milk']);

  ({ bot, titles } = mk());
  bot.handle('delete first and second');
  bot.handle('haan');
  assert.deepEqual(titles(), ['Buy milk']);

  ({ bot, titles } = mk());
  bot.handle('remove task 1 and 3');
  r = bot.handle('no');
  assert.equal(r.say, "Sure, I'll keep them.");
  assert.equal(titles().length, 3);

  ({ bot, titles } = mk());
  bot.handle('remove pending');           // asks which of the 3
  r = bot.handle('all of them');
  assert.match(r.say, /^Should I delete "[^"]+", "[^"]+" and "[^"]+"\?$/);

  ({ bot, titles } = mk());
  r = bot.handle('mark first and second as done');
  assert.match(r.say, /^Nice work! Done: "/);
  r = bot.handle('delete all completed tasks');
  assert.match(r.say, /^Should I delete "[^"]+" and "[^"]+"\?$/);
  bot.handle('yes');
  assert.deepEqual(titles(), ['Buy milk']);

  ({ bot } = mk());
  r = bot.handle('delete both');          // 3 tasks, no context -> ask which two
  assert.match(r.say, /Which two?/);
});

test('choosing between recogniser guesses uses the conversation', () => {
  const { createStore: cs } = require('../js/store.js');
  const data = {};
  const store = cs({ getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } });
  const bot = createAssistant({ store, now: () => NOW, askSchedule: false, lang: 'mix' });
  store.add({ title: 'Buy milk' }, NOW);
  bot.handle('delete last');                // now waiting for yes/no
  assert.ok(bot.scoreAlternative('yes') > bot.scoreAlternative('yeast'));
  bot.handle('no');
  assert.ok(bot.scoreAlternative('delete buy milk') > bot.scoreAlternative('delete by milk shake now'));
});

test('Indian-English pronunciation: accent spellings of commands, ordinals and task names', () => {
  const { createStore: cs } = require('../js/store.js');
  const data = {};
  const store = cs({ getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } });
  const bot = createAssistant({ store, now: () => NOW, askSchedule: false, lang: 'mix' });
  const titles = () => store.all().map((t) => t.title);

  let r = bot.handle('ad a tusk to bye milk tumaro');
  assert.equal(r.say, 'Done! "Buy milk" is on your list for tomorrow.');
  bot.handle('add a task to attend the meeting');
  bot.handle('add a task to complete my assignment');
  r = bot.handle('apdate miting to 11 am');
  assert.match(r.say, /"Attend the meeting": today at 11 AM/);
  r = bot.handle('mark asainment as dan');
  assert.match(r.say, /"Complete my assignment" is done/);
  r = bot.handle('sarch for miting');
  assert.match(r.say, /I found one/);
  r = bot.handle('dilit the milk tusk');      // "dilit" = delete, "tusk" = task: a clear name, deleted at once
  assert.equal(r.say, 'Deleted "Buy milk". Say "undo" if you didn\'t mean that.');
  bot.handle('add call mom');
  r = bot.handle('rimuv pending');          // 2 pending -> which?
  assert.equal(r.kind, 'clarify');
  r = bot.handle('fast and sekand');
  assert.match(r.say, /^Should I delete "[^"]+" and "[^"]+"\?$/);
  bot.handle('no');
  r = bot.handle('sho me all my tasks');
  assert.match(r.say, /^You have 2 to do and 1 done/);
  // ordinary words are not "corrected"
  bot.handle('add a task to clean the room');
  bot.handle('add a task to buy fast food');
  assert.ok(titles().includes('Clean the room'));
  assert.ok(titles().includes('Buy fast food'));
});
