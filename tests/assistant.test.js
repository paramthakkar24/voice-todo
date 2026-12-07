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

test('REMOVE: a clear name deletes at once; "don\'t delete" right after brings it back; unclear ones ask', () => {
  const { say, titles } = setup();
  say('Create a task to complete my assignment.');
  let r = say('Delete my assignment task.');
  assert.equal(r.say, 'Deleted "Complete my assignment". Say "undo" if you didn\'t mean that.');
  assert.equal(titles().length, 0);
  r = say("don't delete");
  assert.equal(r.say, 'No problem, "Complete my assignment" is back on your list.');
  assert.equal(titles().length, 1);
  say('delete my assignment task');
  say('show my tasks');                             // nothing said about it: it stays deleted
  assert.equal(titles().length, 0);
  say('add buy milk'); say('add call mom');
  r = say('delete last');                           // not a name: asks
  assert.equal(r.say, 'Do you want to delete the last task, "Call mom"?');
  assert.equal(say('no').say, "Sure, I'll keep it.");
  assert.equal(titles().length, 2);
  r = say('delete it');                             // "it": asks
  assert.equal(r.kind, 'confirm');
});

test('INTERRUPTED: another command during a question runs first, then the question comes back (once)', () => {
  const { say, titles } = setup();
  say('add buy milk');
  say('delete last');                              // not a clear name: it asks
  let r = say('show my tasks');                    // not an answer: do it, then ask again
  assert.equal(r.say, 'You have 1 to do: 1, Buy milk. Now, back to "Buy milk": do you want to delete the last task, "Buy milk"?');
  assert.equal(titles().length, 1);
  r = say('no');
  assert.equal(r.say, 'Sure, I\'ll keep it.');
  assert.equal(titles().length, 1);
  say('delete last');
  say('show my tasks');                            // asked again once…
  r = say('what do i have today');                 // …not a second time
  assert.doesNotMatch(r.say, /back to/);
});

test('INTERRUPTED while setting up: "what do I have tomorrow?" is answered, then the breaks question comes back', () => {
  const { say } = setup(null, { askSchedule: true, askWhen: true });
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
  r = say('client');                                // picked: deleted, no second question
  assert.equal(r.say, 'Deleted "Client meeting". Say "undo" if you didn\'t mean that.');
  assert.deepEqual(titles(), ['Team meeting']);

  r = say('why are elephants purple');             // a question is never a task
  assert.equal(r.kind, 'error');
  assert.match(r.say, /^Sorry, I didn't get that/);
  assert.equal(titles().length, 1);
  r = say('buy groceries');                         // no date or time: it might be a task, so it asks first
  assert.equal(r.say, 'Should I add "Buy groceries" as a task, or did you mean something else?');
  r = say('yes');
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
  const { say, store } = setup(null, { askSchedule: true, askWhen: true });
  const titles = () => store.all().map((t) => t.title);

  let r = say('add new task');
  assert.equal(r.say, "Sure! What's the task?");
  r = say('exercise');
  assert.equal(r.say, 'Adding task "Exercise". ' + ASK);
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
  assert.equal(r.say, "No worries, I won't add it.");
  assert.ok(!titles().includes('Yoga'));

  r = say('add pay bills tomorrow');               // a time given: only "anything else?"
  assert.equal(r.say, 'Adding task "Pay bills", tomorrow.' + MORE);
  r = say('nothing');
  assert.equal(r.say, 'Done! "Pay bills" is on your list for tomorrow.');
});

test('SETUP: repeating tasks — any days, monthly dates, 2nd & 4th Saturday; done moves to the next one', () => {
  const { say, store } = setup(null, { askSchedule: true, askWhen: true });
  const get = (title) => store.all().find((t) => t.title === title);
  // "no" to each question (a repeating task with no time is asked "What time?") until it is added
  const add = (text) => { const first = say(text); let last = say('no'), n = 0; while (last.awaiting && ++n < 5) last = say('no'); return [first.say, last.say]; };

  let [first, last] = add('add gym every monday and thursday at 6 pm');
  assert.equal(first, 'Adding task "Gym", every Monday and Thursday at 6 PM.' + MORE);
  assert.equal(last, 'Done! "Gym" is on your list, every Monday and Thursday at 6 PM.');
  assert.deepEqual(get('Gym').repeatDays, [1, 4]);
  let r = say('mark gym done');
  assert.equal(r.say, 'Done for today! Next: Monday at 6 PM.');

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
  assert.equal(r.say, 'Done for today! Next: December 26 at 10 AM.');
  [first, last] = add('dusra aur chautha shanivar safai add karo');
  assert.match(last, /every 2nd and 4th Saturday/);
  r = say('add review');
  r = say('last friday of the month');
  assert.equal(r.say, 'Got it, every last Friday of the month. What time is "Review"? For example, 10 AM to 7 PM, or say any time.');
  r = say('any time');
  assert.equal(r.say, 'Sure, no fixed time.' + MORE);
  assert.equal(new Date(get('Review') ? get('Review').due : store.get(r.changedId).due).getDate(), 25);
  say('no');
  [first, last] = add('बिल हर महीने 10 तारीख जोड़ो');
  assert.match(last, /every month on the 10th/);

  [first, last] = add('roz subah 7 baje walk add karo 10 din tak');
  assert.match(last, /every day at 7 AM until December 13\.$/);
  store.update(get('Walk').id, { due: new Date(2026, 11, 13, 7).toISOString(), lastDoneAt: NOW.toISOString() }, new Date());
  r = say('mark walk as done');
  assert.equal(r.say, 'Well done! That was the last "Walk".');
  assert.equal(get('Walk').completed, true);
});

test('SETUP: one detail at a time — time range, repeat, how long, note; breaks offered at the end for work/long tasks', () => {
  const { say, store } = setup(null, { askSchedule: true, askWhen: true });
  const get = (title) => store.all().find((t) => t.title === title);

  let r = say('add new task job');
  assert.equal(r.say, 'Adding task "Job". ' + ASK);
  r = say('10:00 a.m. to 7:00 p.m.');               // a time but no day: which day?
  assert.equal(r.say, '"Job" from 10 AM to 7 PM: tomorrow, another day, or every day?');
  r = say('every day');
  assert.equal(r.say, 'Got it, every day from 10 AM to 7 PM.' + MORE);
  r = say('for a month');
  assert.equal(r.say, 'Got it, until January 2.' + MORE);
  r = say('note carry id card');
  assert.equal(r.say, 'Got it, note added.' + MORE);
  r = say('that is it');
  assert.equal(r.say, "That's a long one! Would you like me to add a lunch or tea break?");
  assert.equal(get('Job'), undefined);             // still a draft
  r = say('launch at 1 and chai at 4');            // accent + Hinglish
  assert.equal(r.say, 'Added "Lunch break" at 1 PM to 1:30 PM and "Tea break" at 4 PM to 4:15 PM. ' +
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
  assert.equal(r.say, 'Done for today! Next: tomorrow from 10 AM to 7 PM.');

  // long task (8 hours) gets breaks offered too; a short one just finishes
  say('add study 9 to 5 pm');
  say('tomorrow');                                  // which day
  r = say('no');
  assert.match(r.say, /lunch or tea break/);
  r = say('no');
  assert.match(r.say, /^You already have "Job"/);  // tomorrow's Job (today's is done) overlaps
  r = say('no');                                   // keep both
  assert.equal(r.say, 'Sure, I kept both. Done! "Study" is on your list for tomorrow from 9 AM to 5 PM.');
  say('add buy milk tomorrow');
  r = say('bas');
  assert.equal(r.say, 'Done! "Buy milk" is on your list for tomorrow.');

  say('add shift');
  r = say('kal 10 baje se 7 baje tak');
  assert.match(r.say, /tomorrow from 10 AM to 7 PM/);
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
  assert.equal(r.say, 'Done, no "Office" (and its breaks) on December 25. Enjoy your day off!');
  assert.ok(get('Lunch break').skipDates.includes('2026-12-25'));

  r = bot.handle('kal chhutti hai');               // tomorrow (Friday) is off: Office moves to Monday
  assert.equal(r.say, 'Done, no "Office" (and its breaks) tomorrow. Enjoy your day off!');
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
  const { say, store } = setup(null, { askSchedule: true, askWhen: true });
  const get = (title) => store.all().find((t) => t.title === title);

  // corrections (now is 10:30 AM)
  say('add job');
  let r = say('10 pm');
  assert.equal(r.say, '"Job" at 10 PM: today, tomorrow, or every day?');
  r = say('no, 10 am to 7 pm');                    // not "no": a correction of the time, then the day again
  assert.equal(r.say, 'No problem, changed it to 10 AM to 7 PM. "Job" from 10 AM to 7 PM: tomorrow, another day, or every day?');
  r = say('tomorrow');
  assert.equal(r.say, "Got it, tomorrow from 10 AM to 7 PM. Anything else you'd like to add?");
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
  assert.equal(r.say, '"Gym" at 7 PM: today, tomorrow, or every day?');
  r = say('today');
  assert.match(r.say, /^Got it, today at 7 PM\./);
  r = say('not 7 pm, 6 pm');
  assert.match(r.say, /^No problem, changed it to today at 6 PM\./);
  say('bas');

  // nothing in the past
  r = say('add meeting today at 9 am');
  assert.equal(r.say, 'Today at 9 AM has already passed. Should I set it for tomorrow at 9 AM instead?');
  r = say('no');
  assert.equal(r.say, 'Sure, when should I set it for?');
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
  assert.equal(r.say, 'You already have "Meeting" tomorrow from 1 PM to 2 PM. Should I move "Dentist" to tomorrow at 2 PM?');
  r = say('yes');
  assert.equal(r.say, 'Done! "Dentist" is on your list for tomorrow at 2 PM.');

  // the meeting inside the 9-to-6 job is fine; a break gets time made inside the job
  r = say('add tea break at 4');
  assert.equal(r.say, 'Done! I made time for "Tea break" in "Job", every weekday from 4 PM to 4:15 PM.');
  assert.equal(get('Tea break').parentId, get('Job').id);
  assert.equal(get('Tea break').repeat, 'weekdays');
  r = say('add lunch break to job at 1 to 1:30');  // clashes with the meeting -> asks
  assert.equal(r.say, 'You already have "Meeting" tomorrow from 1 PM to 2 PM. Should I move "Lunch break" to tomorrow from 2:30 PM to 3 PM?');
  r = say('no');
  assert.equal(r.say, 'Sure, I kept both. Done! I made time for "Lunch break" in "Job", every weekday from 1 PM to 1:30 PM.');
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
  const { say, store } = setup(null, { askSchedule: true, askWhen: true });
  const titles = () => store.all().map((t) => t.title);
  let r = say('gym at 7 am');                       // no day said: it asks which day
  assert.equal(r.say, '"Gym" at 7 AM: tomorrow, another day, or every day?');
  r = say('tomorrow');
  assert.equal(r.say, "Got it, tomorrow at 7 AM. Anything else you'd like to add?");
  say('no');
  r = say('7 pm meeting');
  assert.equal(r.say, '"Meeting" at 7 PM: today, tomorrow, or every day?');
  say('today');
  say('no');
  r = say('call mom tomorrow at 5');
  assert.match(r.say, /^Adding task "Call mom", tomorrow at 5 PM\./);
  say('bas');
  r = say('kal shaam 6 baje walk');
  assert.match(r.say, /^Adding task "Walk", tomorrow at 6 PM\./);
  say('no');
  r = say('कल सुबह 9 बजे योगा');
  assert.match(r.say, /^Adding task "योगा", tomorrow at 9 AM\./);
  say('no');
  r = say('groceries');                            // just a name: asks first, then when
  assert.equal(r.say, 'Should I add "Groceries" as a task, or did you mean something else?');
  r = say('yes');
  assert.match(r.say, /^Adding task "Groceries"\. When should I set it for\?/);
  r = say('cancel');
  assert.equal(r.say, "No worries, I won't add it.");
  // a new task with a repeat is a new task, not a change to the last one
  r = say('office every weekday 10 am to 7 pm');
  assert.match(r.say, /^Adding task "Office", every weekday from 10 AM to 7 PM\./);
  say('no'); say('no'); say('no');                 // nothing else, no breaks, no days off
  assert.deepEqual(titles().sort(), ['Call mom', 'Gym', 'Meeting', 'Office', 'Walk', 'योगा']);
  // only details: change the last task
  r = say('every day');
  assert.equal(r.say, 'No problem, "Office": it now repeats every day from 10 AM to 7 PM.');
});

test('REGULAR DAYS OFF: "Sunday aur dusre aur chauthe Saturday ko chhutti" keeps "every day" and skips those days', () => {
  const { say, store } = setup(null, { askSchedule: true, askWhen: true });
  const get = (title) => store.all().find((t) => t.title === title);
  say('add task work');
  say('10 am to 7 pm every day');
  let r = say('Nahin FIR Sunday aur dusre aur chauthe Saturday ko chhutti');    // the screenshot
  assert.equal(r.say, "Got it, off every Sunday and on the 2nd and 4th Saturday. Anything else you'd like to add?");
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
  const { say, store } = setup(null, { askSchedule: true, askWhen: true });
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
  const { say, store } = setup(null, { askSchedule: true, askWhen: true });
  let r = say('pay bill before monday');
  assert.equal(r.say, "Adding task \"Pay bill\", before Monday. Anything else you'd like to add?");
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
  const bot = createAssistant({ store, now: () => now, askSchedule: false, checkIn: true });
  const say = (t) => bot.handle(t).say;
  say('pay bill before monday');
  say('add gym every day at 6 pm');
  assert.equal(say('did i pay the bill'), 'Not yet. "Pay bill" is still to do, before Monday.');
  now = new Date(2026, 11, 3, 18, 35);
  assert.equal(bot.checkDue().say, 'Time check: did you finish "Gym" (today at 6 PM)?');
  assert.equal(say('yes'), 'Done for today! Next: tomorrow at 6 PM.');
  assert.equal(say('did i go to gym'), 'Yes, you did "Gym" today. The next one is tomorrow at 6 PM.');
  now = new Date(2026, 11, 7, 18, 35);              // away for days: earlier days count as missed, latest is asked
  assert.match(bot.checkDue().say, /"Gym" \(today at 6 PM\)/);
  assert.equal(say('no'), 'Noted, "Gym" is marked as missed, that\'s 4 days in a row. The next one is tomorrow at 6 PM.');
  const gym = store.all().find((t) => t.title === 'Gym');
  assert.deepEqual(gym.missedDates, ['2026-12-4', '2026-12-5', '2026-12-6', '2026-12-7']);
  now = new Date(2026, 11, 8, 0, 5);
  assert.match(bot.checkDue().say, /"Pay bill" \(due yesterday\)/);
  assert.equal(say('no'), 'Noted, I marked "Pay bill" as missed.');            // no "Want a few extra days?" by voice
  const pay = store.all().find((t) => t.title === 'Pay bill');                     // more time from the list / Edit instead
  assert.equal(bot.manual({ type: 'extend', id: pay.id, days: 3 }).say, 'Done! "Pay bill" has 3 extra days. It is now due Friday.');
  assert.equal(store.all().find((t) => t.title === 'Pay bill').missed, false);
  assert.equal(say('show missed tasks'), 'You missed 1: "Gym", missed 4 days.');
  assert.equal(say('i missed gym'), 'Noted, "Gym" is marked as missed, that\'s 5 days in a row. The next one is tomorrow at 6 PM.');
});

test('HOLIDAY REMINDERS: next holiday, "tomorrow is a holiday" in the evening, "no work today" in the morning', () => {
  let now = new Date(2026, 11, 3, 9, 0);
  const store = createStore(memoryStorage());
  const bot = createAssistant({ store, now: () => now, askSchedule: false, checkIn: true });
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
  assert.equal(say('yes'), 'Sure! What would you like to do? You can add, find, finish or delete a task.');
});

test('BREAKS: "not for now" skips; "yes" asks when, suggesting the middle of work; no days-off question if holidays are set', () => {
  const { say, store } = setup(null, { askSchedule: true, askWhen: true });
  say('add task work'); say('every day'); say('10 to 7');
  say('every sunday and second and fourth saturday are holidays');
  let r = say('no');
  assert.match(r.say, /Would you like me to add a lunch or tea break\?/);
  r = say('not for now');
  assert.equal(r.say, 'Done! "Work" is on your list, every day from 10 AM to 7 PM. Sure, no breaks for now. You can add one any time, like "add lunch break to work at 1".');
  const two = setup(null, { askSchedule: true, askWhen: true });   // a fresh list (Office would overlap Work)
  two.say('add task office every day 9 to 6'); two.say('no');
  r = two.say('yes');
  assert.equal(r.say, 'Sure! When should the lunch break be? The middle of "Office" is 1:30 PM to 2 PM. Say ok, or another time like 1 to 1:30.');
  r = two.say('at 2');
  assert.match(r.say, /^Added "Lunch break" at 2 PM to 2:30 PM\. Any days off coming up/);
  two.say('no');
  const office = two.store.all().find((t) => t.title === 'Office');
  assert.equal(two.store.childrenOf(office.id).length, 1);
});

function listSetup() {
  let now = new Date(2026, 11, 4, 10, 0);
  const store = createStore(memoryStorage());
  const bot = createAssistant({ store, now: () => now, askSchedule: false, lang: 'en' });
  ['add buy milk tomorrow at 9 am', 'add call mom today at 6 pm', 'add pay electricity bill before monday', 'add gym every day at 7 am',
    'add team meeting on friday at 11 am with description bring the sales report', 'add read a book', 'add buy groceries tomorrow']
    .forEach((s) => bot.handle(s));
  bot.handle('mark read a book as done');
  return { store, bot, say: (t) => bot.handle(t).say };
}

test('FIND: by day, week, time, status, kind and words; "what\'s next"', () => {
  const { say, bot } = listSetup();
  assert.equal(say('find tasks for tomorrow'), 'I found 3 tasks for tomorrow: 1, "Gym", every day at 7 AM; 2, "Buy milk", tomorrow at 9 AM; 3, "Buy groceries", tomorrow.');
  assert.equal(bot.getView().resultIds.length, 3);
  assert.equal(say("find today's tasks"), 'I found one: "Call mom", today at 6 PM.');
  assert.equal(say('find tasks at 6 pm'), 'I found one: "Call mom", today at 6 PM.');
  assert.match(say('show tasks for this week'), /^I found 4 tasks this week:/);
  assert.equal(say('find my routine tasks'), 'I found one: "Gym", every day at 7 AM.');
  assert.equal(say('find tasks with notes'), 'I found one: "Team meeting", December 11 at 11 AM.');
  assert.equal(say('find completed book'), 'I found one: "Read a book", done.');
  assert.equal(say('find late tasks'), 'No late tasks.');
  assert.equal(say('find goals'), 'No goals.');
  assert.equal(say('find milk'), 'I found one: "Buy milk", tomorrow at 9 AM.');
  assert.equal(say("what's my next task"), 'Next up: "Call mom", today at 6 PM. After that, "Buy groceries", tomorrow.');
});

test('DONE / NOT DONE said many ways; "mark tomorrow\'s tasks done"; "I added milk" is not a task', () => {
  let s = listSetup();
  assert.equal(s.say('milk done'), 'Nice work! "Buy milk" is done.');
  s = listSetup();
  assert.equal(s.say('I bought milk'), 'Nice work! "Buy milk" is done.');
  s = listSetup();
  assert.equal(s.say('I went to the gym'), 'Done for today! Next: tomorrow at 7 AM.');   // today's 7 AM counts
  s = listSetup();
  assert.equal(s.say('check milk'), 'Nice work! "Buy milk" is done.');
  s = listSetup();
  assert.equal(s.say('read a book is not done'), 'No problem, "Read a book" is back on your list.');
  s = listSetup();
  assert.equal(s.say("mark tomorrow's tasks as done"), 'Nice work! Done: "Gym", "Buy milk" and "Buy groceries".');
  s = listSetup();
  assert.match(s.say('I added milk'), /^Sorry, I didn't get that/);
  s = listSetup();
  assert.equal(s.say('all done'), 'No problem.');          // "I'm finished", not "mark everything done"
});

test('UNDO: puts back the last change (done, delete, add), step by step', () => {
  const { say, store } = listSetup();
  say('milk done');
  assert.equal(store.all().find((t) => t.title === 'Buy milk').completed, true);
  assert.equal(say('undo'), 'Undone. "Buy milk" is no longer marked done.');
  assert.equal(store.all().find((t) => t.title === 'Buy milk').completed, false);
  say('delete call mom'); say('yes');
  assert.ok(!store.all().some((t) => t.title === 'Call mom'));
  say('undo that');
  assert.ok(store.all().some((t) => t.title === 'Call mom'));
  say('undo');                                     // the step before: "Read a book" not done again
  assert.equal(store.all().find((t) => t.title === 'Read a book').completed, false);
});

test('ASK THE ASSISTANT: plan my day, best time, free time, clashes, progress, tips', () => {
  const NOW2 = new Date(2026, 11, 4, 10, 0);
  const store = createStore(memoryStorage());
  const bot = createAssistant({ store, now: () => NOW2, askSchedule: false, lang: 'en' });
  const say = (t) => bot.handle(t).say;
  ['add work every weekday 11 am to 6 pm', 'add lunch break to work at 1 to 1:30', 'add call mom today at 7 pm', 'add buy groceries',
    'add pay electricity bill before monday', 'add meeting today at 3 pm to 4 pm', 'add dentist today at 3:30 pm'].forEach(say);
  assert.equal(say('what should i do today'), 'Today you have "Work" at 11 AM to 6 PM, "Meeting" at 3 PM to 4 PM, "Dentist" at 3:30 PM and "Call mom" at 7 PM. ' +
    'You\'re free 10 AM to 11 AM and 6 PM to 7 PM, a good time for "Buy groceries". Coming up: "Pay electricity bill", before Monday.');
  assert.equal(say('which time is good for gym'), 'A good time for "Gym" is today from 6 PM to 7 PM, a good time to work out. Should I add it then?');
  assert.equal(say('yes'), 'Done! "Gym" is set for today from 6 PM to 7 PM.');
  assert.equal(say('when am i free today'), 'You are free today from 10 AM to 11 AM, 1 PM to 1:30 PM and 7:30 PM to 10 PM. That is about 4 hours.');
  assert.equal(say('find a slot for 2 hours tomorrow'), 'A good time for 2 hours is tomorrow from 9 AM to 11 AM. Should I add it then?');
  say('no');
  assert.equal(say('any clashes'), '"Meeting" and "Dentist" overlap today at 3:30 PM. Should I move "Dentist" to 10 AM?');
  assert.equal(say('yes'), 'Done! "Dentist" is set for today from 10 AM to 10:30 AM.');
  assert.match(say('how am i doing'), /^Nothing finished yet today\. This week: 0 done\. \d+ to do/);
  assert.equal(say('motivate me'), 'Start with the smallest task. A quick win makes the next one easier.');
});

test('LEARNING: "that means …", "when I say X, Y", remembered after refresh, "forget …", what it did not understand', () => {
  const storage = memoryStorage(), memory = memoryStorage();
  const store = createStore(storage);
  let bot = createAssistant({ store, now: () => NOW, askSchedule: true, askWhen: true, lang: 'en', memory });
  const say = (t) => bot.handle(t).say;
  say('add buy milk tomorrow'); say('no');
  assert.match(say('whats cooking on my plate'), /^Sorry, I didn't get that/);
  assert.equal(say('that means show my tasks'), 'Got it! From now on, "whats cooking on my plate" means "show my tasks". You have 1 to do: 1, Buy milk, tomorrow.');
  assert.equal(say('whats cooking on my plate'), 'You have 1 to do: 1, Buy milk, tomorrow.');
  say('chalo yaar wrap it all');                    // guessed as a task …
  say('that means show my tasks');                  // … taken back and learned
  assert.deepEqual(store.all().map((t) => t.title), ['Buy milk']);
  assert.match(say('when I say good night, plan tomorrow'), /^Got it! From now on, "good night" means "plan tomorrow"\./);
  bot = createAssistant({ store, now: () => NOW, askSchedule: true, askWhen: true, lang: 'en', memory });   // after a refresh
  assert.match(say('good night'), /^Tomorrow you have "Buy milk"/);
  assert.equal(say('forget good night'), 'Done, I forgot what "good night" means.');
  assert.match(say('what have you learned'), /"whats cooking on my plate" means "show my tasks"/);
  say('add gym at 7 am');
  assert.equal(say('sorry I meant 8 am'), 'No problem, changed it to 8 AM. "Gym" at 8 AM: tomorrow, another day, or every day?');   // still a correction
});

test('TALKING, NOT TASKS: say that again, that is wrong, who are you, voice, jokes, time; never a new task', () => {
  const { say: sayR, store } = setup(null, { askSchedule: true, askWhen: true });
  const say = (t) => sayR(t).say;
  say('add buy milk tomorrow'); say('no');
  assert.equal(say("i didn't get it"), 'Done! "Buy milk" is on your list for tomorrow.');   // repeats the last reply
  assert.equal(say('what'), 'Done! "Buy milk" is on your list for tomorrow.');
  assert.match(say('you are wrong'), /^Sorry about that!/);
  assert.match(say("you didn't understand me"), /^Sorry about that!/);
  assert.match(say('who are you'), /^I'm your voice to-do assistant/);
  assert.match(say('are you there'), /^Yes, I'm here/);
  assert.equal(say('what time is it'), "It's 10 AM.");
  assert.equal(say('what is the date today'), 'Today is Thursday, December 3, 2026.');
  assert.match(say('tell me a joke'), /\?/);
  for (const t of ["i don't like this", 'it is raining', 'what is happening', 'lol', 'test', 'shut up', 'speak slower']) say(t);
  assert.deepEqual(store.all().map((t) => t.title), ['Buy milk']);
});

test('WAIT, OOPS, NOT YOU: a pause keeps the question; "oops" offers undo; talk to others is ignored and taken back', () => {
  const { say: sayR, store } = setup(null, { askSchedule: true, askWhen: true });
  const say = (t) => sayR(t).say;
  say('add buy milk tomorrow'); say('no');
  say('delete it');                                  // "it": asks
  assert.equal(say('wait'), 'Sure, take your time. Should I delete "Buy milk"?');
  assert.equal(say('hold on'), 'Sure, take your time. Should I delete "Buy milk"?');
  assert.equal(say('no'), 'Sure, I\'ll keep it.');                  // "wait" did not answer the question
  say('add call mom today at 6 pm'); say('no');
  assert.equal(say('oops'), 'No problem. Should I undo adding "Call mom"?');
  assert.equal(say('yes'), 'Undone. "Call mom" is removed.');
  assert.match(say('are you coming to dinner'), /^Sorry, I didn't get that/);
  say('gym at 7 am');
  assert.equal(say('i was talking to someone else'), "No problem, I ignored that and took back adding \"Gym\".");
  assert.deepEqual(store.all().map((t) => t.title), ['Buy milk']);
});

test('REMINDERS and TIMELINE: good morning, 10 minutes before, at the time, then "did you finish?"; done routines move down', () => {
  let now = new Date(2026, 11, 4, 6, 0);
  const memory = memoryStorage();
  const store = createStore(memoryStorage());
  const bot = createAssistant({ store, now: () => now, askSchedule: false, checkIn: true, lang: 'en', memory });
  ['add gym every day at 7 am', 'add standup today at 10 am', 'add call mom today at 6 pm', 'add buy groceries today'].forEach((s) => bot.handle(s));
  const order = () => store.ordered(now).filter((t) => !t.completed).map((t) => t.title);
  const tick = () => { const r = bot.checkDue(); return r ? r.say : null; };
  assert.deepEqual(order(), ['Gym', 'Standup', 'Call mom', 'Buy groceries']);       // by time; no-time last
  now = new Date(2026, 11, 4, 6, 30);
  assert.equal(tick(), 'Good morning! Today you have "Gym" at 7 AM, "Standup" at 10 AM, "Call mom" at 6 PM and "Buy groceries".');
  now = new Date(2026, 11, 4, 6, 52);
  assert.equal(tick(), 'Reminder: "Gym" at 7 AM, in 8 minutes.');
  assert.equal(tick(), null);                                                     // said once
  now = new Date(2026, 11, 4, 7, 1);
  assert.equal(tick(), 'It\'s 7 AM, time for "Gym".');
  now = new Date(2026, 11, 4, 7, 31);
  assert.equal(tick(), 'Time check: did you finish "Gym" (today at 7 AM)?');
  assert.equal(store.groupOf(store.all().find((t) => t.title === 'Gym'), now), 'late');
  bot.handle('yes');
  assert.deepEqual(order(), ['Standup', 'Call mom', 'Buy groceries', 'Gym']);       // done: Gym moves to tomorrow
  // settings
  assert.match(bot.handle('stop reminders').say, /^Done, reminders are off/);
  now = new Date(2026, 11, 4, 9, 52);
  assert.equal(tick(), null);
  assert.match(bot.handle('turn on reminders').say, /^Reminders are on/);
  assert.equal(bot.handle("don't remind me about standup").say, 'Got it, no more reminders for "Standup".');
  assert.equal(tick(), null);
  assert.equal(bot.handle('remind me 30 minutes before').say, 'Sure, I\'ll remind you 30 minutes before.');
  now = new Date(2026, 11, 4, 17, 32);
  assert.equal(tick(), 'Reminder: "Call mom" at 6 PM, in 28 minutes.');
});

test('MORNING OR EVENING: "gym at 7" asks only when both are still ahead; hints and the clock decide otherwise', () => {
  const at = (h) => { const store = createStore(memoryStorage()); const bot = createAssistant({ store, now: () => new Date(2026, 11, 4, h, 0), askSchedule: true, askWhen: true, lang: 'en' }); return (t) => bot.handle(t).say; };
  let say = at(5);
  assert.equal(say('gym at 7'), '"Gym" at 7: in the morning or the evening?');
  assert.equal(say('evening'), '"Gym" at 7 PM: today, tomorrow, or every day?');   // then which day
  assert.equal(say('today'), 'Got it, today at 7 PM. Anything else you\'d like to add?');
  say = at(5);
  say('add gym every day at 6');
  assert.equal(say('morning'), 'Adding task "Gym", every day at 6 AM. Anything else you\'d like to add?');
  say = at(9);
  assert.equal(say('add gym tomorrow at 7'), '"Gym" at 7: in the morning or the evening?');
  assert.equal(say('7 pm'), 'Adding task "Gym", tomorrow at 7 PM. Anything else you\'d like to add?');
  assert.match(at(14)('gym at 7'), /at 7 PM: today/);           // this morning's 7 is gone
  assert.match(at(5)('breakfast at 8'), /at 8 AM: today/);      // breakfast: morning
  assert.match(at(9)('dinner at 8'), /at 8 PM: today/);         // dinner: evening
  assert.match(at(9)('meeting at 3'), /at 3 PM: today/);        // 1-5 o'clock: afternoon
  assert.match(at(9)('add task office every day 9 to 6'), /every day from 9 AM to 6 PM/);   // a range knows
});

test('MORNING OR EVENING after the day changes: "7" picked 7 PM, then "tomorrow" asks', () => {
  const store = createStore(memoryStorage());
  const bot = createAssistant({ store, now: () => new Date(2026, 11, 4, 12, 0), askSchedule: true, askWhen: true, lang: 'en' });
  const say = (t) => bot.handle(t).say;
  say('add gym');
  assert.equal(say('7'), '"Gym" at 7 PM: today, tomorrow, or every day?');          // the clock guessed 7 PM and today: ask the day
  assert.equal(say('tomorrow'), '"Gym" tomorrow at 7: in the morning or the evening?');
  assert.equal(say('morning'), "Got it, set for tomorrow at 7 AM. Anything else you'd like to add?");
  say('no');
  say('dinner at 8');
  assert.equal(say('tomorrow'), "Got it, tomorrow at 8 PM. Anything else you'd like to add?");   // dinner: evening, no question
  say('no');
  say('swim at 7 pm');
  assert.equal(say('tomorrow'), "Got it, tomorrow at 7 PM. Anything else you'd like to add?");   // said "pm": no question
});

test('MEMORY: answers to "is this a task?" are remembered across a refresh; "what did I ask before?"', () => {
  const memory = memoryStorage(), store = createStore(memoryStorage());
  let bot = createAssistant({ store, now: () => NOW, askSchedule: true, lang: 'en', memory });
  const say = (t) => bot.handle(t).say;
  say('groceries'); say('yes'); say('no'); say('delete groceries'); say('yes');
  say('chalo yaar'); say('no');
  bot = createAssistant({ store, now: () => NOW, askSchedule: true, lang: 'en', memory });   // after a refresh
  assert.match(say('groceries'), /^Adding "Groceries", like last time\./);
  say('no');
  assert.match(say('chalo yaar'), /^You told me before that this is not a task/);
  assert.match(say('what did i ask before'), /^Recently you said "Chalo yaar" \(10 AM\), "Groceries" \(10 AM\)/);
});

test('BY HAND: add / edit with repeat, own reminder time and alarm; rename; done; delete + undo', () => {
  let now = new Date(2026, 11, 4, 9, 0);
  const store = createStore(memoryStorage());
  const bot = createAssistant({ store, now: () => now, askSchedule: false, lang: 'en' });
  let r = bot.manual({ type: 'add', patch: { title: 'morning walk', date: '2026-12-04', time: '18:00', end: '', repeat: 'daily', remind: '30', alarm: true, description: '' } });
  assert.equal(r.say, 'Added "Morning walk", every day at 6 PM.');
  const w = store.all()[0];
  assert.deepEqual([w.repeat, w.remindBefore, w.alarm, w.noRemind], ['daily', 30, true, false]);
  now = new Date(2026, 11, 4, 17, 31);
  const rem = bot.checkDue();
  assert.equal(rem.say, 'Reminder: "Morning walk" at 6 PM, in 29 minutes.');    // its own 30 minutes, not the default 10
  assert.equal(rem.alarm, true);
  r = bot.manual({ type: 'rename', id: w.id, title: 'evening walk' });
  assert.equal(r.say, 'Renamed to "Evening walk".');
  r = bot.manual({ type: 'toggle', id: w.id });
  assert.match(r.say, /^Done for today! Next:/);
  r = bot.manual({ type: 'edit', id: w.id, patch: { title: 'Evening walk', date: '2026-12-05', time: '19:00', end: '', repeat: 'none', remind: 'off', alarm: false, description: 'park' } });
  assert.equal(r.say, 'Saved "Evening walk", tomorrow at 7 PM.');
  assert.deepEqual([store.get(w.id).repeat, store.get(w.id).noRemind, store.get(w.id).description], [null, true, 'park']);
  r = bot.manual({ type: 'delete', id: w.id });
  assert.equal(store.all().length, 0);
  assert.equal(bot.handle('undo').say, 'No problem, "Evening walk" is back on your list.');
  assert.equal(store.all().length, 1);
});

test('BREAK REMINDERS and separate switches: break start / end, holiday, morning summary each on or off', () => {
  let now = new Date(2026, 11, 3, 9, 0);   // Thursday
  const memory = memoryStorage(), store = createStore(memoryStorage());
  const bot = createAssistant({ store, now: () => now, askSchedule: false, checkIn: true, lang: 'en', memory });
  bot.handle('add work every weekday 10 am to 7 pm');
  bot.handle('add lunch break to work at 1 to 1:30');
  const tick = () => { const r = bot.checkDue(); return r ? r.say : null; };
  assert.equal(bot.handle('stop morning summary').say, 'The morning summary is off.');
  now = new Date(2026, 11, 3, 12, 52);
  assert.equal(tick(), 'Reminder: "Lunch break" at 1 PM, in 8 minutes.');
  now = new Date(2026, 11, 3, 13, 1);
  assert.equal(tick(), "It's 1 PM, lunch break until 1:30 PM. Enjoy!");
  now = new Date(2026, 11, 3, 13, 31);
  assert.equal(tick(), 'Break\'s over: back to "Work" (until 7 PM).');
  assert.equal(bot.handle('turn off break reminders').say, 'Break reminders are off.');
  now = new Date(2026, 11, 3, 19, 31);
  assert.match(tick(), /did you finish "Work"/);                 // the day's work: answered
  bot.handle('yes');
  now = new Date(2026, 11, 4, 12, 52);
  assert.equal(tick(), null);                                   // no break reminder now
  assert.equal(bot.handle('turn on break reminders').say, 'Break reminders are on.');
  bot.handle('every saturday and sunday off');
  assert.equal(bot.handle('stop holiday reminders').say, 'Holiday reminders are off.');
  now = new Date(2026, 11, 4, 17, 0);                           // Friday evening: tomorrow is off, but holiday reminders are off
  assert.equal(tick(), null);
  assert.deepEqual([bot.prefs().reminders, bot.prefs().breakReminders, bot.prefs().holidayReminders, bot.prefs().morningBrief], [true, true, false, false]);
  assert.match(bot.handle('stop reminders').say, /^Done, reminders are off/);    // all at once
  assert.deepEqual([bot.prefs().reminders, bot.prefs().breakReminders, bot.prefs().holidayReminders, bot.prefs().morningBrief], [false, false, false, false]);
});

test('A NEW TASK WHILE ASKED "Should I add X?": it is added, then the question comes back', () => {
  const { bot, store } = setup();
  assert.match(bot.handle('call mom').say, /^Should I add "Call mom"/);
  const r = bot.handle('dentist on december 12 at 4 pm');
  assert.match(r.say, /"Dentist" is on your list for December 12 at 4 PM\. Now, back to my question: should I add "Call mom"/);
  assert.match(bot.handle('yes').say, /"Call mom" is on your list/);
  assert.deepEqual(store.all().map((t) => t.title).sort(), ['Call mom', 'Dentist']);
});

test('SCHEDULES BY VOICE: several dates, a range, "this week only", "until end of month", every year', () => {
  const { bot, store } = setup(undefined, { now: () => new Date(2026, 11, 5, 9, 0) });
  const get = (title) => store.all().find((t) => t.title === title);
  assert.match(bot.handle('add yoga on 5th 7th and 12th december at 7 am').say, /"Yoga" is on your list, on Dec 5, 7 and 12 at 7 AM\./);
  assert.deepEqual(get('Yoga').repeatDays, ['2026-12-05', '2026-12-07', '2026-12-12']);
  assert.ok(bot.occurrenceOn(get('Yoga'), new Date(2026, 11, 7)) && !bot.occurrenceOn(get('Yoga'), new Date(2026, 11, 8)));
  assert.match(bot.handle('add exam prep from 1st to 10th january at 6 pm').say, /"Exam prep" is on your list, every day at 6 PM until January 10\./);
  assert.match(bot.handle('add gym every monday and friday until end of month').say, /every Monday and Friday until December 31/);
  assert.match(bot.handle('add walk every day this week only at 7 am').say, /every day at 7 AM until December 6/);
  assert.match(bot.handle('add trip between 20 and 25 december').say, /every day until December 25/);
  assert.match(bot.handle('add mom birthday every year on march 5').say, /"Mom birthday" is on your list, every year on Mar 5\./);
  assert.equal(get('Mom birthday').repeat, 'yearly');
  assert.ok(bot.occurrenceOn(get('Mom birthday'), new Date(2028, 2, 5)));
  assert.ok(!/from|until|every|between/i.test(store.all().map((t) => t.title).join(' ')), 'titles stay clean: ' + store.all().map((t) => t.title));
});

test('DATES OF EVERY MONTH: 1st and 15th; a 31st falls on the last day of shorter months', () => {
  const { bot, store } = setup(undefined, { now: () => new Date(2026, 11, 5, 9, 0) });
  assert.match(bot.handle('add pay bills every month on the 1st and 15th at 10 am').say, /"Pay bills" is on your list, every month on the 1st and 15th at 10 AM\./);
  const t = store.all()[0];
  assert.equal(t.repeat, 'monthdays');
  assert.equal(new Date(t.due).getDate(), 15);                       // Dec 5 today: next is the 15th
  assert.ok(bot.occurrenceOn(t, new Date(2027, 0, 1)) && !bot.occurrenceOn(t, new Date(2027, 0, 2)));
  bot.manual({ type: 'add', patch: { title: 'Rent', date: '2027-01-31', repeat: 'monthdays', monthDays: [31] } });
  const r = store.all().find((x) => x.title === 'Rent');
  assert.ok(bot.occurrenceOn(r, new Date(2027, 1, 28)), 'Feb 28 stands in for the 31st');
  assert.ok(bot.occurrenceOn(r, new Date(2027, 3, 30)), 'Apr 30 stands in for the 31st');
  assert.ok(!bot.occurrenceOn(r, new Date(2027, 3, 29)));
});

test('HOLIDAYS BY VOICE: a range, a list, "as holiday"; no reminder on those days', () => {
  let now = new Date(2026, 11, 5, 9, 0);
  const { bot, store } = setup(undefined, { now: () => now });
  bot.handle('add work every monday wednesday and friday 10 am to 7 pm');
  assert.match(bot.handle('holiday from 25 to 31 december for work').say, /^Done, no "Work" from Dec 25 to Dec 31 \(7 days\)\./);
  assert.match(bot.handle('add holiday 4, 5 and 6 january for work').say, /no "Work" from Jan 4 to Jan 6 \(3 days\)/);
  assert.match(bot.handle('mark 8 january as holiday').say, /no "Work" on January 8/);
  const w = store.all().find((t) => t.title === 'Work');
  assert.ok(!bot.occurrenceOn(w, new Date(2026, 11, 25)) && bot.occurrenceOn(w, new Date(2026, 11, 23)));
  now = new Date(2026, 11, 25, 9, 50);
  assert.match(bot.checkDue().say, /no "Work" today, it's your holiday/);
});

test('ROUTINE DATE REPAIR: a routine pushed too far ahead goes back to its real next day', () => {
  const NOW2 = new Date(2026, 11, 5, 16, 0);   // Saturday
  const { bot, store } = setup(undefined, { now: () => NOW2 });
  bot.handle('add work every day 10 am to 7 pm');
  bot.handle('sunday off for work');
  const w = () => store.all().find((t) => t.title === 'Work');
  store.update(w().id, { due: new Date(2026, 11, 18, 10).toISOString(), dueEnd: new Date(2026, 11, 18, 19).toISOString(), lastDoneAt: NOW2.toISOString() }, NOW2);
  assert.equal(bot.repairRoutines(), 1);
  assert.equal(new Date(w().due).toDateString(), 'Mon Dec 07 2026');              // done today, Sunday off: Monday
  assert.equal(new Date(w().dueEnd).getHours(), 19);
  store.update(w().id, { due: new Date(2026, 11, 18, 10).toISOString(), lastDoneAt: null }, NOW2);
  bot.repairRoutines();
  assert.equal(new Date(w().due).toDateString(), 'Sat Dec 05 2026');              // not done today: today
  assert.equal(bot.repairRoutines(), 0);                                          // nothing more to fix
});

test('NO DATE = TODAY: no "When should I set it for?"; a date or time said is used as it is', () => {
  const { say, store } = setup(null, { askSchedule: true });
  const get = (title) => store.all().find((t) => t.title === title);
  let r = say('add task four');
  assert.doesNotMatch(r.say, /When should I set it for|today, tomorrow/i);
  assert.match(r.say, /"Four", today/);
  say('no');
  const four = get('Four');
  assert.ok(four && four.due && !four.dueHasTime, 'saved for today, no time');
  assert.equal(new Date(four.due).toDateString(), new Date(NOW).toDateString());
  r = say('add call mom tomorrow at 5 pm');
  assert.doesNotMatch(r.say, /today, tomorrow, or every day/);
  say('no');
  const mom = get('Call mom');
  const tmr = new Date(NOW); tmr.setDate(tmr.getDate() + 1);
  assert.equal(new Date(mom.due).toDateString(), tmr.toDateString());
  assert.equal(new Date(mom.due).getHours(), 17);
});

test('NO "DID YOU FINISH?": reminders 10 minutes before and at the time only; missed by itself 18 hours after its time (or its end time)', () => {
  let now = new Date(2026, 11, 3, 8, 45);
  const store = createStore(memoryStorage());
  const bot = createAssistant({ store, now: () => now, askSchedule: false, lang: 'en', memory: memoryStorage() });
  const tick = () => { const r = bot.checkDue(); return r ? r.say : null; };
  bot.handle('add pay bill today at 9 am');
  bot.handle('turn off morning summary');
  now = new Date(2026, 11, 3, 8, 52); assert.match(tick() || '', /Pay bill/);            // before: the reminder
  assert.equal(tick(), null);                                                         // only once
  now = new Date(2026, 11, 3, 9, 0); assert.match(tick() || '', /Pay bill/);             // at the time
  assert.equal(tick(), null);
  now = new Date(2026, 11, 3, 9, 30); assert.equal(tick(), null);                        // after the time: nothing, no question
  now = new Date(2026, 11, 3, 18, 0); assert.equal(tick(), null);
  assert.equal(bot.hasPending(), false);
  const pay = () => store.all().find((t) => t.title === 'Pay bill');
  now = new Date(2026, 11, 3, 21, 1); assert.equal(tick(), null);
  assert.equal(pay().missed, undefined);                                                // one time ("at 9 am"): still open after 12 hours
  now = new Date(2026, 11, 4, 3, 1); assert.equal(tick(), null);                         // 18 hours after 9 AM: missed, silently
  assert.equal(pay().missed, true);
  // a start and end time: 18 hours after the end
  now = new Date(2026, 11, 4, 8, 0);
  bot.handle('add class today from 9 am to 11 am');
  const cls = () => store.all().find((t) => t.title === 'Class');
  now = new Date(2026, 11, 5, 4, 0); tick(); assert.equal(cls().missed, undefined);       // 17 hours after 11 AM
  now = new Date(2026, 11, 5, 5, 1); tick(); assert.equal(cls().missed, true);            // 18 hours after
});

test('START / END: tap to start; at the end time it completes by itself and says so (late start = marked late)', () => {
  let now = new Date(2026, 11, 3, 8, 50);
  const store = createStore(memoryStorage());
  const bot = createAssistant({ store, now: () => now, askSchedule: false, lang: 'en', memory: memoryStorage() });
  bot.handle('turn off morning summary');
  bot.handle('add study today from 9 am to 11 am');
  bot.handle('add yoga today from 9 am to 10 am');
  const get = (t) => store.all().find((x) => x.title === t);
  now = new Date(2026, 11, 3, 9, 5);
  assert.match(bot.manual({ type: 'login', id: get('Study').id }).say, /^Started "Study" at 9:05 AM\. It ends at 11 AM and completes by itself\.$/);
  now = new Date(2026, 11, 3, 9, 40);
  assert.match(bot.manual({ type: 'login', id: get('Yoga').id }).say, /a bit late \(it was set for 9 AM\)/);
  now = new Date(2026, 11, 3, 10, 0, 30);
  assert.equal(bot.checkDue().say, 'It\'s 10 AM: "Yoga" is complete, marked late (it started late)');
  assert.equal(get('Yoga').completed, true);
  assert.equal(get('Study').completed, false);                  // still running
  now = new Date(2026, 11, 3, 11, 0, 30);
  assert.equal(bot.checkDue().say, 'It\'s 11 AM: "Study" is complete. Well done!');
  assert.equal(get('Study').completed, true);
  assert.equal(new Date(get('Study').completedAt).getHours(), 11);
  now = new Date(2026, 11, 3, 11, 1); assert.equal(bot.checkDue(), null);      // said once, never again
  now = new Date(2026, 11, 3, 19, 0); assert.equal(bot.checkDue(), null);
});
