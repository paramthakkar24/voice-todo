'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createStore } = require('../js/store.js');
const { createAssistant } = require('../js/assistant.js');

const NOW = new Date(2026, 11, 3, 10, 0, 0);

function memoryStorage() {
  const data = {};
  return {
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => { data[k] = String(v); },
    removeItem: (k) => { delete data[k]; },
    _data: data
  };
}

function setup(storage, opts) {
  storage = storage || memoryStorage();
  const store = createStore(storage);
  const bot = createAssistant(Object.assign({ store, now: () => NOW, askSchedule: false }, opts || {}));
  const say = (t) => bot.handle(t);
  const titles = () => store.all().map((t) => t.title);
  return { storage, store, bot, say, titles };
}

test('CREATE / ADD: tasks are really stored with title, due date and timestamps', () => {
  const { say, store } = setup();
  let r = say('Create a task to complete my assignment.');
  assert.equal(r.kind, 'success');
  assert.equal(r.say, 'Done! "Complete my assignment" is on your list.');
  r = say('Add a task to attend a meeting tomorrow.');
  assert.equal(r.say, 'Done! "Attend a meeting" is on your list for tomorrow.'); // has a date: no extra questions
  assert.equal(r.kind, 'success');
  const [a, m] = store.all();
  assert.equal(a.completed, false);
  assert.ok(a.createdAt && a.updatedAt);
  assert.equal(new Date(m.due).getDate(), 4);
});

test('SEARCH: finds tasks by partial name and filters the view', () => {
  const { say } = setup();
  say('add a task to complete my assignment');
  say('add buy groceries with description eggs and spinach');
  let r = say('Search for my assignment task.');
  assert.match(r.say, /I found one:/);
  assert.equal(r.view.resultIds.length, 1);
  r = say('do I have anything about spinach'); // matches description
  assert.match(r.say, /Buy groceries/);
  r = say('find dinosaurs');
  assert.match(r.say, /couldn't find/);
  r = say('clear search');
  assert.equal(r.view.resultIds, null);
});

test('LIST: show me all my tasks', () => {
  const { say } = setup();
  assert.match(say('show me all my tasks').say, /list is empty/);
  say('add task one thing');
  say('add another thing tomorrow');
  const r = say('Show me all my tasks.');
  assert.match(r.say, /You have 2 to do/);
});

test('UPDATE: time, rename, description, clear due date', () => {
  const { say, store } = setup();
  say('Add a task to attend a meeting tomorrow.');
  let r = say('Update my meeting task to 11 AM.');
  assert.equal(r.kind, 'success');
  assert.match(r.say, /tomorrow at 11 AM/);
  let t = store.all()[0];
  assert.equal(new Date(t.due).getDate(), 4); // date kept
  assert.equal(new Date(t.due).getHours(), 11);
  assert.equal(t.dueHasTime, true);

  r = say('rename the meeting to team sync');
  assert.equal(store.all()[0].title, 'Team sync');
  r = say('add a note to team sync saying bring the laptop');
  assert.equal(store.all()[0].description, 'Bring the laptop');
  r = say('move team sync to friday');
  t = store.all()[0];
  assert.equal(new Date(t.due).getDay(), 5);
  assert.equal(new Date(t.due).getHours(), 11); // time kept
  say('remove the due date from team sync');
  assert.equal(store.all()[0].due, null);
  assert.ok(store.all()[0].updatedAt);
});

test('UPDATE: missing value asks a follow-up and applies the answer', () => {
  const { say, store } = setup();
  say('add pay rent');
  let r = say('update pay rent');
  assert.equal(r.kind, 'clarify');
  r = say('next monday at 9 am');
  assert.equal(r.kind, 'success');
  assert.equal(new Date(store.all()[0].due).getDate(), 7);
});

test('COMPLETE / UNCOMPLETE', () => {
  const { say, store } = setup();
  say('Create a task to complete my assignment.');
  let r = say('Mark my assignment as completed.');
  assert.equal(store.all()[0].completed, true);
  assert.ok(store.all()[0].completedAt);
  r = say('mark my assignment as completed');
  assert.match(r.say, /already done/);
  say('mark my assignment as pending');
  assert.equal(store.all()[0].completed, false);
});

test('REMOVE: asks for confirmation; "no" keeps, "yes" deletes', () => {
  const { say, titles } = setup();
  say('Create a task to complete my assignment.');
  let r = say('Delete my assignment task.');
  assert.equal(r.kind, 'confirm');
  assert.equal(titles().length, 1); // not deleted yet
  r = say('no');
  assert.match(r.say, /kept/);
  assert.equal(titles().length, 1);
  say('delete my assignment task');
  r = say('yes');
  assert.match(r.say, /"Complete my assignment" is deleted/);
  assert.equal(titles().length, 0);
});

test('INTERRUPTED: another command during a question runs first, then the question comes back (once)', () => {
  const { say, titles } = setup();
  say('add buy milk');
  say('delete buy milk');
  let r = say('show my tasks');                    // not an answer: do it, then ask again
  assert.equal(r.say, 'You have 1 to do: 1, Buy milk. Now, back to "Buy milk": should I delete "Buy milk"?');
  assert.equal(titles().length, 1);
  r = say('no');
  assert.equal(r.say, 'Okay, I kept it.');
  assert.equal(titles().length, 1);
  say('delete buy milk');
  say('show my tasks');                            // asked again once…
  r = say('what do i have today');                 // …not a second time
  assert.doesNotMatch(r.say, /back to/);
});

test('INTERRUPTED while setting up: "what do I have tomorrow?" is answered, then the breaks question comes back', () => {
  const { say } = setup(null, { askSchedule: true });
  say('add call mom tomorrow at 6 pm'); say('no');
  say('add task job every day 10 am to 7 pm');
  let r = say('no');
  assert.match(r.say, /lunch or tea break/);
  r = say('what do i have tomorrow');
  assert.match(r.say, /Call mom/);
  assert.match(r.say, /Now, back to "Job": .*lunch or tea break\?$/);
  r = say('yes');
  assert.match(r.say, /When should the lunch break be\?/);
});

test('MISSING TASK NAMES: create, delete, update, search all ask for the missing part', () => {
  const { say, titles } = setup();
  let r = say('add a task');
  assert.equal(r.kind, 'clarify');
  assert.match(r.say, /What's the task?/);
  r = say('water the plants');
  assert.match(r.say, /"Water the plants" is on your list/);

  r = say('delete');                    // "delete" alone: the task we just worked on, confirmed first
  assert.equal(r.say, 'Should I delete "Water the plants"?');
  assert.equal(r.kind, 'confirm');
  say('yes');
  assert.equal(titles().length, 0);

  r = say('search for');
  assert.match(r.say, /what should I look for?/);

  r = say('add a task for tomorrow at 5 pm');
  assert.equal(r.kind, 'clarify');
  r = say('gym');
  assert.match(r.say, /"Gym" is on your list for (?:today|tomorrow) at 5 PM/);
});

test('DUPLICATE NAMES: adding asks first; acting on duplicates asks which one', () => {
  const { say, titles, store } = setup();
  say('add a task to call mom');
  let r = say('add a task to call mom');
  assert.equal(r.kind, 'confirm');
  assert.match(r.say, /You already have "Call mom"/);
  r = say('no');
  assert.equal(titles().length, 1);
  say('add call mom tomorrow');
  r = say('yes');
  assert.equal(titles().length, 2);

  r = say('mark call mom as done');
  assert.equal(r.kind, 'clarify');
  assert.match(r.say, /Which one do you mean?/);
  r = say('the second one');
  assert.equal(r.kind, 'success');
  const done = store.all().filter((t) => t.completed);
  assert.equal(done.length, 1);
  assert.ok(done[0].due, 'the second (dated) task was completed');
});

test('AMBIGUOUS COMMANDS: partial matches and unknown phrases ask for clarification', () => {
  const { say, titles } = setup();
  say('add team meeting');
  say('add client meeting');
  let r = say('delete the meeting');
  assert.equal(r.kind, 'clarify');
  assert.match(r.say, /Which one/);
  r = say('client');
  assert.equal(r.kind, 'confirm');
  say('yes');
  assert.deepEqual(titles(), ['Team meeting']);

  r = say('why are elephants purple');             // a question is not a task: it asks first
  assert.equal(r.kind, 'clarify');
  assert.match(r.say, /as a task\?/);
  r = say('no');
  assert.equal(titles().length, 1);
  r = say('buy groceries');                         // said like a person would: just the task, no "add"
  assert.match(r.say, /"Buy groceries" is on your list/);
  assert.equal(titles().length, 2);
  say('delete buy groceries');
  say('yes');

  r = say('team meeting'); // just a task name
  assert.match(r.say, /What would you like to do with "Team meeting"/);
  r = say('mark it as done');
  assert.equal(r.kind, 'success');

  r = say('delete the dinosaur task');
  assert.match(r.say, /couldn't find "dinosaur"/);
});

test('screenshot case: a task called "Ad" can be removed by saying "remove pending" or "remove ad"', () => {
  const { say, store, titles } = setup();
  store.add({ title: 'Ad' }, NOW); // left over from an earlier misheard "ad task"
  let r = say('remove pending');
  assert.equal(r.kind, 'confirm');
  assert.match(r.say, /Should I delete "Ad"/);
  say('yes');
  assert.equal(titles().length, 0);

  store.add({ title: 'Ad' }, NOW);
  say('remove add'); // recognizer may write "add"
  r = say('yes');
  assert.equal(titles().length, 0);
});

test('status references: several pending tasks -> asks which; none -> says so', () => {
  const { say, titles } = setup();
  say('add alpha'); say('add beta');
  let r = say('delete the pending task');
  assert.equal(r.kind, 'clarify');
  say('second'); say('yes');
  assert.deepEqual(titles(), ['Alpha']);
  r = say('delete completed');
  assert.match(r.say, /don't have any done tasks/);
});

test('misheard command words never become task titles', () => {
  const { say, titles } = setup();
  let r = say('ad');
  assert.match(r.say, /What's the task?/);
  r = say('buy milk');
  assert.deepEqual(titles(), ['Buy milk']);
  r = say('add new task');
  assert.equal(r.kind, 'clarify');
});

test('task numbers and pronouns', () => {
  const { say, store } = setup();
  say('add alpha');
  say('add beta');
  say('mark task number 2 as done');
  assert.equal(store.all().find((t) => t.title === 'Beta').completed, true);
  say('add gamma');
  say('delete it');
  say('yes');
  assert.ok(!store.all().some((t) => t.title === 'Gamma'));
});

test('PERSISTENCE: a new store on the same storage (page refresh) sees the tasks', () => {
  const a = setup();
  a.say('add a task to attend a meeting tomorrow at 3 pm');
  a.say('add buy milk');
  a.say('mark buy milk as done');
  const b = setup(a.storage); // simulated reload
  const tasks = b.store.all();
  assert.equal(tasks.length, 2);
  assert.equal(tasks.find((t) => t.title === 'Buy milk').completed, true);
  assert.equal(new Date(tasks.find((t) => t.title === 'Attend a meeting').due).getHours(), 15);
});

test('storage that throws (private mode / quota) does not crash', () => {
  const bad = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  const { say, store } = setup(bad);
  say('add buy milk');
  assert.equal(store.all().length, 1);
  assert.equal(store.isPersistent(), false);
});

const ASK = 'When should I set it for? Today, tomorrow, every day, or every Sunday?';
const MORE = " Anything else you'd like to add?";

test('SETUP: a new task is a draft until you are done; one friendly question for the time', () => {
  const { say, store } = setup(null, { askSchedule: true });
  const titles = () => store.all().map((t) => t.title);

  let r = say('add new task');
  assert.equal(r.say, "Sure! What's the task?");
  r = say('exercise');
  assert.equal(r.say, 'Okay, "Exercise". ' + ASK);
  assert.deepEqual(titles(), []);                  // not on the list yet
  r = say('tomorrow morning 7 baje');
  assert.equal(r.say, 'Got it, tomorrow at 7 AM.' + MORE);
  r = say('no');
  assert.equal(r.say, 'Done! "Exercise" is on your list for tomorrow at 7 AM.');
  assert.deepEqual(titles(), ['Exercise']);

  say('add call mom');
  r = say('kal shaam 5 baje');
  assert.equal(r.say, 'Got it, tomorrow at 5 PM.' + MORE);
  r = say('bas');
  assert.equal(r.say, 'Done! "Call mom" is on your list for tomorrow at 5 PM.');

  say('add walk');
  r = say('આવતીકાલે સાંજે');
  assert.match(r.say, /^Got it, tomorrow at 6 PM\./);
  say('that is it');

  say('add buy milk');
  r = say('no time');                              // no time: added right away
  assert.equal(r.say, 'Done! "Buy milk" is on your list.');

  say('add read');
  r = say('purple');                               // not a time: asks once more
  assert.equal(r.say, "Sorry, I didn't catch that. " + ASK);
  r = say('blue');
  assert.equal(r.say, 'Done! "Read" is on your list.');

  say('add gym');                                  // another command: the task is added first
  r = say('show my tasks');
  assert.match(r.say, /^Done! "Gym" is on your list\. You have 6 to do/);

  say('add yoga');
  r = say('cancel');                               // cancel: not added at all
  assert.equal(r.say, "Okay, I didn't add it.");
  assert.ok(!titles().includes('Yoga'));

  r = say('add pay bills tomorrow');               // a time given: only "anything else?"
  assert.equal(r.say, 'Okay, "Pay bills", tomorrow.' + MORE);
  r = say('nothing');
  assert.equal(r.say, 'Done! "Pay bills" is on your list for tomorrow.');
});

test('SETUP: repeating tasks — any days, monthly dates, 2nd & 4th Saturday; done moves to the next one', () => {
  const { say, store } = setup(null, { askSchedule: true });
  const get = (title) => store.all().find((t) => t.title === title);
  // "no" to each question (a repeating task with no time is asked "What time?") until it is added
  const add = (text) => { const first = say(text); let last = say('no'), n = 0; while (last.awaiting && ++n < 5) last = say('no'); return [first.say, last.say]; };

  let [first, last] = add('add gym every monday and thursday at 6 pm');
  assert.equal(first, 'Okay, "Gym", every Monday and Thursday at 6 PM.' + MORE);
  assert.equal(last, 'Done! "Gym" is on your list, every Monday and Thursday at 6 PM.');
  assert.deepEqual(get('Gym').repeatDays, [1, 4]);
  let r = say('mark gym done');
  assert.equal(r.say, 'Nice work! The next one is Monday at 6 PM.');

  [first, last] = add('add yoga sundays at 7 am');
  assert.match(last, /every Sunday at 7 AM\.$/);
  [first, last] = add('add meeting on monday');    // one day without "every": a one-off date
  assert.equal(get('Meeting').repeat, null);

  [first, last] = add('add pay rent on the 5th of every month');
  assert.match(last, /every month on the 5th\.$/);
  assert.equal(new Date(get('Pay rent').due).getDate(), 5);
  [first, last] = add('add cleaning every 2nd and 4th saturday at 10 am');
  assert.equal(last, 'Done! "Cleaning" is on your list, every 2nd and 4th Saturday of the month at 10 AM.');
  r = say('mark cleaning done');
  assert.equal(r.say, 'Nice work! The next one is December 26 at 10 AM.');
  [first, last] = add('dusra aur chautha shanivar safai add karo');
  assert.match(last, /every 2nd and 4th Saturday/);
  r = say('add review');
  r = say('last friday of the month');
  assert.equal(r.say, 'Got it, every last Friday of the month. What time is "Review"? For example, 10 AM to 7 PM, or say any time.');
  r = say('any time');
  assert.equal(r.say, 'Okay, no fixed time.' + MORE);
  assert.equal(new Date(get('Review') ? get('Review').due : store.get(r.changedId).due).getDate(), 25);
  say('no');
  [first, last] = add('बिल हर महीने 10 तारीख जोड़ो');
  assert.match(last, /every month on the 10th/);

  [first, last] = add('roz subah 7 baje walk add karo 10 din tak');
  assert.match(last, /every day at 7 AM until December 13\.$/);
  store.update(get('Walk').id, { due: new Date(2026, 11, 13, 7).toISOString() }, new Date());
  r = say('mark walk as done');
  assert.equal(r.say, 'Well done! That was the last "Walk".');
  assert.equal(get('Walk').completed, true);
});

test('SETUP: one detail at a time — time range, repeat, how long, note; breaks offered at the end for work/long tasks', () => {
  const { say, store } = setup(null, { askSchedule: true });
  const get = (title) => store.all().find((t) => t.title === title);

  let r = say('add new task job');
  assert.equal(r.say, 'Okay, "Job". ' + ASK);
  r = say('10:00 a.m. to 7:00 p.m.');
  assert.equal(r.say, 'Got it, tomorrow at 10 AM to 7 PM.' + MORE);
  r = say('every day');
  assert.equal(r.say, 'Okay, every day from 10 AM to 7 PM.' + MORE);
  r = say('for a month');
  assert.equal(r.say, 'Okay, until January 2.' + MORE);
  r = say('note carry id card');
  assert.equal(r.say, 'Okay, note added.' + MORE);
  r = say('that is it');
  assert.equal(r.say, "That's a long one! Would you like me to add a lunch or tea break?");
  assert.equal(get('Job'), undefined);             // still a draft
  r = say('launch at 1 and chai at 4');            // accent + Hinglish
  assert.equal(r.say, 'Okay, "Lunch break" at 1 PM to 1:30 PM and "Tea break" at 4 PM to 4:15 PM. ' +
    'Any days off coming up, like a holiday or leave?');
  r = say('25 december and 1 january');            // days off for a repeating job
  assert.equal(r.say, 'Done! "Job" is on your list, every day from 10 AM to 7 PM until January 2. ' +
    'I\'ve also added "Lunch break" at 1 PM to 1:30 PM and "Tea break" at 4 PM to 4:15 PM. ' +
    'I noted your days off: December 25 and January 1, 2027.');
  assert.ok(get('Job').skipDates.includes('2026-12-25'));
  assert.ok(get('Tea break').skipDates.includes('2027-1-1'));
  assert.equal(get('Job').description, 'Carry id card');
  assert.equal(new Date(get('Job').dueEnd).getHours(), 19);
  assert.equal(get('Tea break').parentId, get('Job').id);
  r = say('mark job done');                        // a repeating range keeps its length
  assert.equal(r.say, 'Nice work! The next one is Saturday at 10 AM to 7 PM.');

  // long task (8 hours) gets breaks offered too; a short one just finishes
  say('add study 9 to 5 pm');
  r = say('no');
  assert.match(r.say, /lunch or tea break/);
  r = say('no');
  assert.equal(r.say, 'Done! "Study" is on your list for tomorrow at 9 AM to 5 PM.');
  say('add buy milk tomorrow');
  r = say('bas');
  assert.equal(r.say, 'Done! "Buy milk" is on your list for tomorrow.');

  say('add shift');
  r = say('kal 10 baje se 7 baje tak');
  assert.match(r.say, /tomorrow at 10 AM to 7 PM/);
});

test('MEMORY & HOLIDAYS: "this task" survives a refresh; holidays skip a day for a task and its breaks', () => {
  const data = {};
  const storage = { getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } };
  let store = createStore(storage);
  let bot = createAssistant({ store, now: () => NOW, memory: storage });
  bot.handle('add office every weekday at 9 am to 6 pm');
  bot.handle('no');
  bot.handle('lunch at 1');
  bot.handle('no');                                // no days off

  // page refresh: a new store and assistant on the same storage
  store = createStore(storage);
  bot = createAssistant({ store, now: () => NOW, memory: storage });
  const get = (title) => store.all().find((t) => t.title === title);
  let r = bot.handle('add holiday on this task');
  assert.equal(r.say, 'Sure! Which day is the holiday?');
  r = bot.handle('25 december');
  assert.equal(r.say, 'Okay, no "Office" (and its breaks) on December 25. Enjoy your day off!');
  assert.ok(get('Lunch break').skipDates.includes('2026-12-25'));

  r = bot.handle('kal chhutti hai');               // tomorrow (Friday) is off: Office moves to Monday
  assert.equal(r.say, 'Okay, no "Office" (and its breaks) tomorrow. Enjoy your day off!');
  assert.equal(new Date(get('Office').due).getDay(), 1);
  assert.equal(new Date(get('Office').dueEnd).getHours(), 18);
  assert.equal(new Date(get('Lunch break').due).getDay(), 1);

  bot.handle('add gym every day at 6 pm');
  bot.handle('no');
  r = bot.handle('skip gym on monday');
  assert.match(r.say, /no "Gym" on Monday/);
  r = bot.handle('mark gym done');                 // today -> tomorrow (Fri), not Monday's holiday
  assert.match(r.say, /tomorrow at 6 PM/);
  bot.handle('mark gym done');
  bot.handle('mark gym done');                     // Sat -> Sun -> (Mon is off) -> Tue
  r = bot.handle('mark gym done');
  assert.match(r.say, /Tuesday at 6 PM/);

  r = bot.handle('add a task to apply for leave'); // "leave" inside a task name is not a holiday
  assert.match(r.say, /"Apply for leave"/);
});

test('CORRECTIONS, PAST DATES, CLASHES: fix what you said; nothing in the past; no double-booking; breaks inside a task', () => {
  const { say, store } = setup(null, { askSchedule: true });
  const get = (title) => store.all().find((t) => t.title === title);

  // corrections (now is 10:30 AM)
  say('add job');
  let r = say('10 pm');
  assert.equal(r.say, "Got it, today at 10 PM. Anything else you'd like to add?");
  r = say('no, 10 am to 7 pm');                    // not "no, nothing else": a correction (10 AM has passed -> tomorrow)
  assert.equal(r.say, "No problem, changed it to tomorrow at 10 AM to 7 PM. Anything else you'd like to add?");
  r = say('sorry i meant every weekday');
  assert.equal(r.say, "No problem, it now repeats every weekday from 10 AM to 7 PM. Anything else you'd like to add?");
  say('that is it');
  say('no');                                       // no breaks
  r = say('no');                                   // no days off
  assert.match(r.say, /^Done! "Job" is on your list, every weekday from 10 AM to 7 PM\./);
  r = say('actually 9 am');                        // after it was added: still fixes "Job"
  assert.equal(r.say, 'No problem, "Job": changed it to every weekday from 9 AM to 6 PM.');
  say('add gym');
  r = say('10 pm sorry 7 pm');
  assert.match(r.say, /^Got it, today at 7 PM\./);
  r = say('not 7 pm, 6 pm');
  assert.match(r.say, /^No problem, changed it to today at 6 PM\./);
  say('bas');

  // nothing in the past
  r = say('add meeting today at 9 am');
  assert.equal(r.say, 'Today at 9 AM has already passed. Should I set it for tomorrow at 9 AM instead?');
  r = say('no');
  assert.equal(r.say, 'Okay, when should I set it for?');
  say('tomorrow 1 pm to 2 pm');
  say('no');
  r = say('add call yesterday');
  assert.equal(r.say, 'Yesterday has already passed. Should I set it for today instead?');
  say('yes');
  say('no');
  assert.equal(new Date(get('Call').due).getDate(), 3);

  // a clash with a task of similar size: offer the next free time
  say('add dentist tomorrow 1:30 pm');
  r = say('no');
  assert.equal(r.say, 'You already have "Meeting" tomorrow at 1 PM to 2 PM. Should I move "Dentist" to tomorrow at 2 PM?');
  r = say('yes');
  assert.equal(r.say, 'Done! "Dentist" is on your list for tomorrow at 2 PM.');

  // the meeting inside the 9-to-6 job is fine; a break gets time made inside the job
  r = say('add tea break at 4');
  assert.equal(r.say, 'Done! I made time for "Tea break" in "Job", every weekday from 4 PM to 4:15 PM.');
  assert.equal(get('Tea break').parentId, get('Job').id);
  assert.equal(get('Tea break').repeat, 'weekdays');
  r = say('add lunch break to job at 1 to 1:30');  // clashes with the meeting -> asks
  assert.equal(r.say, 'You already have "Meeting" tomorrow at 1 PM to 2 PM. Should I move "Lunch break" to tomorrow at 2:30 PM to 3 PM?');
  r = say('no');
  assert.equal(r.say, 'Okay, I kept both. Done! I made time for "Lunch break" in "Job", every weekday from 1 PM to 1:30 PM.');
});

test('SCHEDULE QUESTIONS: what is today / tomorrow / at 5 pm / am I free — repeats and holidays included', () => {
  const { say, bot } = setup();
  ['add job every weekday at 10 am to 7 pm', 'add tea break to job at 4', 'add gym every day at 6 pm', 'add buy milk today',
   'add dentist on friday at 5 pm', 'add pay rent on the 5th of every month'].forEach(say);
  let r = say('what tasks today');
  assert.equal(r.say, 'Today you have 2 things: "Buy milk" and "Gym" at 6 PM.');
  assert.equal(r.view.resultIds.length, 2);         // the dashboard shows just these
  r = say('whats at 5pm tomorrow');
  assert.equal(r.say, 'At 5 PM tomorrow you have 2 things: "Job" at 10 AM to 7 PM and "Dentist" at 5 PM.');
  r = say('what do I have tomorrow');
  assert.match(r.say, /^Tomorrow you have 4 things: "Job" at 10 AM to 7 PM, "Tea break" at 4 PM to 4:15 PM, "Dentist" at 5 PM and "Gym" at 6 PM\.$/);
  r = say('what is on saturday');                   // the 5th: rent; no job on the weekend
  assert.equal(r.say, 'On Saturday you have 2 things: "Pay rent" and "Gym" at 6 PM.');
  r = say('am I free at 8 pm');
  assert.equal(r.say, "Yes, you're free at 8 PM today.");
  r = say('am I free at 6 pm');
  assert.match(r.say, /^Not quite, you have "Gym" at 6 PM/);
  r = say('kal kya hai');
  assert.match(r.say, /^Tomorrow you have 4 things/);
  r = say('આજે શું છે');
  assert.match(r.say, /^Today you have 2 things/);
  say('job ko monday ko chhutti');                  // a holiday: Monday has no job
  r = say('what is on monday');
  assert.equal(r.say, 'On Monday you have one thing: "Gym" at 6 PM.');
});

test('SAID LIKE A PERSON: task name and time with no "add" — English, Hinglish, Hindi, Gujarati', () => {
  const { say, store } = setup(null, { askSchedule: true });
  const titles = () => store.all().map((t) => t.title);
  let r = say('gym at 7 am');
  assert.equal(r.say, "Okay, \"Gym\", tomorrow at 7 AM. Anything else you'd like to add?");
  say('no');
  r = say('7 pm meeting');
  assert.match(r.say, /^Okay, "Meeting", today at 7 PM\./);
  say('no');
  r = say('call mom tomorrow at 5');
  assert.match(r.say, /^Okay, "Call mom", tomorrow at 5 PM\./);
  say('bas');
  r = say('kal shaam 6 baje walk');
  assert.match(r.say, /^Okay, "Walk", tomorrow at 6 PM\./);
  say('no');
  r = say('कल सुबह 9 बजे योगा');
  assert.match(r.say, /^Okay, "योगा", tomorrow at 9 AM\./);
  say('no');
  r = say('groceries');                            // just a name: asks when
  assert.match(r.say, /^Okay, "Groceries"\. When should I set it for\?/);
  r = say('cancel');
  assert.equal(r.say, "Okay, I didn't add it.");
  // a new task with a repeat is a new task, not a change to the last one
  r = say('office every weekday 10 am to 7 pm');
  assert.match(r.say, /^Okay, "Office", every weekday from 10 AM to 7 PM\./);
  say('no'); say('no'); say('no');                 // nothing else, no breaks, no days off
  assert.deepEqual(titles().sort(), ['Call mom', 'Gym', 'Meeting', 'Office', 'Walk', 'योगा']);
  // only details: change the last task
  r = say('every day');
  assert.equal(r.say, 'No problem, "Office": it now repeats every day from 10 AM to 7 PM.');
});

test('REGULAR DAYS OFF: "Sunday aur dusre aur chauthe Saturday ko chhutti" keeps "every day" and skips those days', () => {
  const { say, store } = setup(null, { askSchedule: true });
  const get = (title) => store.all().find((t) => t.title === title);
  say('add task work');
  say('10 am to 7 pm every day');
  let r = say('Nahin FIR Sunday aur dusre aur chauthe Saturday ko chhutti');    // the screenshot
  assert.equal(r.say, "Okay, off every Sunday and on the 2nd and 4th Saturday. Anything else you'd like to add?");
  say('no'); say('lunch at 1'); say('no');
  assert.equal(get('Work').repeat, 'daily');                                  // still every day
  assert.deepEqual(get('Work').offDays, [0]);
  assert.deepEqual(get('Lunch break').offDays, [0]);                          // the break follows the job
  r = say('what is on sunday');
  assert.equal(r.say, "You're free on Sunday. Nothing on your list!");
  r = say('what is on december 12');                                          // 2nd Saturday
  assert.match(r.say, /^You're free on December 12/);
  r = say('what is on saturday');                                             // 1st Saturday: working
  assert.match(r.say, /"Work" at 10 AM to 7 PM/);
  // later, by name, in Hinglish / Hindi / Gujarati
  say('add gym every day at 6 pm'); say('no');
  r = say('gym ko sunday chhutti');
  assert.equal(r.say, 'Got it, "Gym" is off every Sunday.');
  r = say('next sunday off for work');                                        // "next": a one-time holiday
  assert.match(r.say, /no "Work".*Sunday/);
});

test('SAME TASK: "time 10 to 7", "work time …", "add time …" change the task being set up; unclear words never make a new task', () => {
  const { say, store } = setup(null, { askSchedule: true });
  let r = say('add task work');
  r = say('everyday');
  assert.equal(r.say, 'Got it, every day. What time is "Work"? For example, 10 AM to 7 PM, or say any time.');
  r = say('time 10 to 7');
  assert.equal(r.say, "Got it, every day from 10 AM to 7 PM. Anything else you'd like to add?");
  r = say('blah blah something');
  assert.match(r.say, /^Sorry, I didn't get that for "Work"/);
  say('no'); say('no'); say('no');
  assert.deepEqual(store.all().map((t) => t.title), ['Work']);
  r = say('add time 9 to 6');                      // after it was added: still "Work"
  assert.equal(r.say, 'No problem, "Work": changed it to every day from 9 AM to 6 PM.');
  assert.deepEqual(store.all().map((t) => t.title), ['Work']);
});

test('DEADLINES and GOALS: "before Monday", "learn guitar in 2 months"', () => {
  const { say, store } = setup(null, { askSchedule: true });
  let r = say('pay bill before monday');
  assert.equal(r.say, "Okay, \"Pay bill\", before Monday. Anything else you'd like to add?");
  say('no');
  const bill = store.all()[0];
  assert.equal(new Date(bill.due).getDay(), 1);
  assert.equal(bill.deadline, 'before');
  say('learn guitar in 2 months'); say('no');
  const g = store.all().find((t) => t.title === 'Learn guitar');
  assert.equal(g.goal, '2 months');
  assert.equal(g.description, '2-month goal, finish by February 3, 2027');
});

test('NAMES OF EXISTING TASKS are about those tasks; "delete task" offers the last one; "delete all tasks"', () => {
  const { say, titles } = setup();
  say('add time tomorrow'); say('add work tomorrow');
  let r = say('yes time and work');
  assert.equal(r.say, 'You already have "Time" and "Work". What should I do with them: mark them done or delete them?');
  r = say('delete both');
  assert.equal(r.say, 'Should I delete "Time" and "Work"?');
  say('yes');
  assert.deepEqual(titles(), []);
  say('add milk tomorrow'); say('add gym tomorrow');
  r = say('delete task');
  assert.equal(r.say, 'Should I delete "Gym"?');
  say('no');
  r = say('delete all tasks');
  assert.equal(r.say, 'Should I delete "Milk" and "Gym"?');
  say('yes');
  assert.deepEqual(titles(), []);
});

test('TIME CHECK: asks "did you do it?" when time is up; missed days counted on one card; extra days; "did I …?"', () => {
  let now = new Date(2026, 11, 3, 9, 0);
  const store = createStore(memoryStorage());
  const bot = createAssistant({ store, now: () => now, askSchedule: false });
  const say = (t) => bot.handle(t).say;
  say('pay bill before monday');
  say('add gym every day at 6 pm');
  assert.equal(say('did i pay the bill'), 'Not yet. "Pay bill" is still to do, before Monday.');
  now = new Date(2026, 11, 3, 18, 5);
  assert.equal(bot.checkDue().say, 'Time check: did you finish "Gym" (today at 6 PM)?');
  assert.equal(say('yes'), 'Nice work! The next one is tomorrow at 6 PM.');
  assert.equal(say('did i go to gym'), 'Yes, you did "Gym" today. The next one is tomorrow at 6 PM.');
  now = new Date(2026, 11, 7, 18, 5);              // away for days: earlier days count as missed, latest is asked
  assert.match(bot.checkDue().say, /"Gym" \(today at 6 PM\)/);
  assert.equal(say('no'), 'Okay, I noted "Gym" as missed, that\'s 4 days in a row. The next one is tomorrow at 6 PM.');
  const gym = store.all().find((t) => t.title === 'Gym');
  assert.deepEqual(gym.missedDates, ['2026-12-4', '2026-12-5', '2026-12-6', '2026-12-7']);
  now = new Date(2026, 11, 8, 0, 5);
  assert.match(bot.checkDue().say, /"Pay bill" \(due yesterday\)/);
  assert.match(say('no'), /marked "Pay bill" as missed\. Want a few extra days/);
  assert.equal(say('3 days'), 'Done! "Pay bill" has 3 extra days. It is now due Friday.');
  assert.equal(store.all().find((t) => t.title === 'Pay bill').missed, false);
  assert.equal(say('show missed tasks'), 'You missed 1: "Gym", missed 4 days.');
  assert.equal(say('i missed gym'), 'Okay, I noted "Gym" as missed, that\'s 5 days in a row. The next one is tomorrow at 6 PM.');
});

test('HOLIDAY REMINDERS: next holiday, "tomorrow is a holiday" in the evening, "no work today" in the morning', () => {
  let now = new Date(2026, 11, 3, 9, 0);
  const store = createStore(memoryStorage());
  const bot = createAssistant({ store, now: () => now, askSchedule: false });
  const say = (t) => bot.handle(t).say;
  say('add work every day 10 am to 7 pm');
  say('every sunday and second and fourth saturday are holidays');
  assert.equal(say('when is my next holiday'), 'Your next holiday from "Work" is this Sunday. After that, Saturday, December 12 (2nd Saturday).');
  assert.equal(say('chhutti kab hai'), 'Your next holiday from "Work" is this Sunday. After that, Saturday, December 12 (2nd Saturday).');
  now = new Date(2026, 11, 5, 18, 0);
  assert.equal(bot.checkDue().say, 'Reminder: tomorrow is a holiday from "Work" (Sunday).');
  now = new Date(2026, 11, 6, 8, 0);
  bot.handle('yes');                                         // answer any time check first
  const r = bot.checkDue();
  assert.equal(r && r.say, 'Reminder: no "Work" today, it\'s your Sunday off. Enjoy!');
  assert.match(bot.checkDue().say, /did you finish "Work" \(yesterday from 10 AM to 7 PM\)/);   // Saturday's work
  bot.handle('yes');
  assert.equal(bot.checkDue(), null);                        // the reminder only once
  assert.equal(say('yes'), 'Okay! What would you like to do? You can add, find, finish or delete a task.');
});

test('BREAKS: "not for now" skips; "yes" asks when, suggesting the middle of work; no days-off question if holidays are set', () => {
  const { say, store } = setup(null, { askSchedule: true });
  say('add task work'); say('every day'); say('10 to 7');
  say('every sunday and second and fourth saturday are holidays');
  let r = say('no');
  assert.match(r.say, /Would you like me to add a lunch or tea break\?/);
  r = say('not for now');
  assert.equal(r.say, 'Done! "Work" is on your list, every day from 10 AM to 7 PM. Sure, no breaks for now. You can add one any time, like "add lunch break to work at 1".');
  const two = setup(null, { askSchedule: true });   // a fresh list (Office would overlap Work)
  two.say('add task office every day 9 to 6'); two.say('no');
  r = two.say('yes');
  assert.equal(r.say, 'Sure! When should the lunch break be? The middle of "Office" is 1:30 PM to 2 PM. Say ok, or another time like 1 to 1:30.');
  r = two.say('at 2');
  assert.match(r.say, /^Okay, "Lunch break" at 2 PM to 2:30 PM\. Any days off coming up/);
  two.say('no');
  const office = two.store.all().find((t) => t.title === 'Office');
  assert.equal(two.store.childrenOf(office.id).length, 1);
});
