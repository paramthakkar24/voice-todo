'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const nlu = require('../js/nlu.js');

// Thursday 3 Dec 2026, 10:00 local time
const NOW = new Date(2026, 11, 3, 10, 0, 0);
const parse = (s) => nlu.parseCommand(s, NOW);

function dueOf(draft) {
  const d = nlu.resolveDue(draft.parsed, NOW, null);
  return d && { date: new Date(d.due), hasTime: d.dueHasTime };
}

test('create: spec example phrases', () => {
  let c = parse('Create a task to complete my assignment.');
  assert.equal(c.intent, 'create');
  assert.equal(c.draft.title, 'Complete my assignment');
  assert.equal(dueOf(c.draft), null);

  c = parse('Add a task to attend a meeting tomorrow.');
  assert.equal(c.intent, 'create');
  assert.equal(c.draft.title, 'Attend a meeting');
  const d = dueOf(c.draft);
  assert.equal(d.date.getDate(), 4);
  assert.equal(d.hasTime, false);
});

test('create: natural variants, dates, times, descriptions', () => {
  let c = parse('add buy milk to my list');
  assert.equal(c.draft.title, 'Buy milk');

  c = parse('remind me to call mom on Friday at 6 p.m.');
  assert.equal(c.intent, 'create');
  assert.equal(c.draft.title, 'Call mom');
  let d = dueOf(c.draft);
  assert.equal(d.date.getDay(), 5);
  assert.equal(d.date.getHours(), 18);

  c = parse('please add a new task called dentist appointment on December 12th at 9:30 am with description bring insurance card');
  assert.equal(c.draft.title, 'Dentist appointment');
  assert.equal(c.draft.description, 'Bring insurance card');
  d = dueOf(c.draft);
  assert.equal(d.date.getMonth(), 11);
  assert.equal(d.date.getDate(), 12);
  assert.equal(d.date.getHours(), 9);
  assert.equal(d.date.getMinutes(), 30);

  c = parse('I need to pay the electricity bill by tonight');
  assert.equal(c.intent, 'create');
  assert.equal(c.draft.title, 'Pay the electricity bill');
  assert.equal(dueOf(c.draft).date.getHours(), 20);

  c = parse('new task water the plants in 2 hours');
  assert.equal(c.draft.title, 'Water the plants');
  assert.equal(dueOf(c.draft).date.getHours(), 12);
});

test('create: common speech mishearings of "add" / "task"', () => {
  const cases = {
    'ad task': '', 'ad new task': '', 'Ad a task to buy milk': 'Buy milk', 'ad buy milk': 'Buy milk',
    'at a task to call mom': 'Call mom', 'had a new task': '', 'add a tusk to pay rent': 'Pay rent',
    'add new desk': '', 'and new task to water plants': 'Water plants', 'odd task to clean room': 'Clean room',
    'can you ad a task to book tickets': 'Book tickets', 'at a new task': ''
  };
  for (const [said, title] of Object.entries(cases)) {
    const c = parse(said);
    assert.equal(c.intent, 'create', said);
    assert.equal(c.draft.title, title, said);
  }
  // real titles and other commands are not rewritten
  assert.equal(parse('add desk lamp to my list').draft.title, 'Desk lamp');
  assert.equal(parse('at 5 pm').intent, 'unknown');
  assert.equal(parse('such for meeting').query, 'meeting');
});

test('create: missing name gives empty title', () => {
  assert.equal(parse('add a task').draft.title, '');
  assert.equal(parse('create a new todo').draft.title, '');
  assert.equal(parse('Add a task for tomorrow').draft.title, '');
});

test('list / show', () => {
  assert.deepEqual(parse('Show me all my tasks.'), { intent: 'list', filter: 'all' });
  assert.equal(parse('what are my tasks').intent, 'list');
  assert.equal(parse('show completed tasks').filter, 'completed');
  assert.equal(parse('what do I still have to do').filter, 'pending');
  assert.equal(parse('list my pending tasks').filter, 'pending');
});

test('search', () => {
  assert.deepEqual(parse('Search for my assignment task.'), { intent: 'search', query: 'assignment' });
  assert.equal(parse('find meeting').query, 'meeting');
  assert.equal(parse('do I have anything about groceries').query, 'groceries');
  assert.equal(parse('show me my assignment task').query, 'assignment');
  assert.equal(parse('search').query, '');
});

test('delete', () => {
  const c = parse('Delete my assignment task.');
  assert.equal(c.intent, 'delete');
  assert.equal(nlu.cleanTarget(c.target), 'assignment');
  assert.equal(nlu.cleanTarget(parse('remove the meeting from my list').target), 'meeting');
  assert.equal(parse('delete').target, '');
});

test('update', () => {
  let c = parse('Update my meeting task to 11 AM.');
  assert.equal(c.intent, 'update');
  assert.equal(c.splits[0].target, 'my meeting task');
  assert.equal(c.splits[0].value.toLowerCase(), '11 am');
  c = parse('rename buy milk to buy oat milk');
  assert.equal(c.splits[0].field, 'title');
  c = parse('change the description of dentist to bring the card');
  assert.equal(c.splits[0].field, 'description');
  c = parse('remove the due date from my meeting');
  assert.equal(c.splits[0].field, 'clearDue');
  assert.equal(parse('postpone the meeting to friday').intent, 'update');
});

test('complete / uncomplete', () => {
  let c = parse('Mark my assignment as completed.');
  assert.equal(c.intent, 'complete');
  assert.equal(nlu.cleanTarget(c.target), 'assignment');
  assert.equal(parse('I finished the report').intent, 'complete');
  assert.equal(parse('the report is done').intent, 'complete');
  assert.equal(parse('check off buy milk').intent, 'complete');
  assert.equal(parse('mark buy milk as not done').intent, 'uncomplete');
  assert.equal(parse('mark the report as incomplete').intent, 'uncomplete');
});

test('misc intents and yes/no', () => {
  assert.equal(parse('help').intent, 'help');
  assert.equal(parse('stop listening').intent, 'stop');
  assert.equal(parse('clear search').intent, 'clearSearch');
  assert.equal(parse('blah blah').intent, 'unknown');
  assert.ok(nlu.isYes('Yes, delete it'));
  assert.ok(nlu.isYes('yeah'));
  assert.ok(!nlu.isYes('no'));
  assert.ok(nlu.isNo('no, keep it'));
  assert.ok(nlu.isNo('cancel'));
  assert.equal(nlu.parseIndex('the second one'), 2);
  assert.equal(nlu.parseIndex('number 3'), 3);
  assert.equal(nlu.parseIndex('meeting'), 0);
});

test('date phrases', () => {
  const ex = (s) => nlu.extractDateTime(s, NOW);
  let r = ex('call mom next monday at noon');
  assert.equal(r.rest, 'call mom');
  assert.equal(r.date.d, 7);
  assert.equal(r.time.h, 12);
  r = ex('pay rent day after tomorrow');
  assert.equal(r.date.d, 5);
  r = ex('meet at 3');
  assert.equal(r.time.h, 15);
  r = ex('submit on the 1st of january');
  assert.equal(r.date.y, 2027);
  assert.equal(r.rest, 'submit');
  r = ex('morning yoga');
  assert.equal(r.found, false);
  assert.equal(nlu.formatDue(new Date(2026, 11, 4, 11).toISOString(), true, NOW), 'tomorrow at 11 AM');
});

test('spoken hours and sound-alikes: "eight pm", "at eat", "add not eat", bare "8"; next o\'clock without am/pm', () => {
  const NOW2 = new Date(2026, 11, 3, 10, 30);
  const time = (s) => { const c = nlu.parseCommand(s, NOW2, 'mix'); return c.draft && c.draft.parsed.time; };
  assert.equal(nlu.clean('add not eat'), 'add at 8');                 // "at eight" heard as "not eat"
  assert.equal(time('add meeting at eight').h, 8);
  assert.equal(time('add gym eight pm').h, 20);
  assert.equal(time('add call mom at eat pm').h, 20);
  assert.deepEqual(time('add dinner at eight thirty pm'), { h: 20, min: 30 });
  assert.equal(nlu.parseCommand('add a task to eat lunch', NOW2, 'mix').draft.title, 'Eat lunch');   // words kept
  assert.equal(nlu.clean('not 10 pm, 10 am'), 'not 10 pm, 10 am');  // still a correction
  assert.equal(nlu.extractAnyDate('eight', NOW2).time.h, 8);         // a bare hour answers "when?"
  const t830 = nlu.extractAnyDate('8:30', NOW2).time;
  assert.deepEqual([t830.h, t830.min], [8, 30]);
  // no am/pm and no day at 10:30 AM: the next 8 o'clock is 8 PM today
  const due = (s) => new Date(nlu.resolveDue(nlu.extractAnyDate(s, NOW2), NOW2, null).due);
  assert.equal(due('at 8').getHours(), 20);
  assert.equal(due('at 8').getDate(), 3);
  assert.equal(due('at 11').getHours(), 11);
  assert.equal(due('tomorrow at 8').getHours(), 8);
  assert.equal(due('at 9 am').getDate(), 4);                         // said "am": tomorrow 9 AM
});

test('Indian-English "add" heard as "8", "eight", "it", "aid" before "task"; "8 o\'clock"', () => {
  const NOW2 = new Date(2026, 11, 3, 10, 30);
  const p = (s) => nlu.parseCommand(s, NOW2, 'mix');
  assert.equal(p('it task work').draft.title, 'Work');
  assert.equal(p('8 task').intent, 'create');
  assert.equal(p('eight task meeting').draft.title, 'Meeting');
  assert.equal(p('aid a task to call mom').draft.title, 'Call mom');
  assert.equal(p('8 new task').intent, 'create');
  assert.equal(p('it task work at 5 pm').draft.parsed.time.h, 17);
  assert.equal(p('it is done').intent, 'complete');          // other uses of "it" / "8" are untouched
  assert.equal(p('what is at 8').intent, 'agenda');
  const c = p('8 o clock meeting add karo');
  assert.equal(c.draft.title, 'Meeting');
  assert.equal(new Date(nlu.resolveDue(c.draft.parsed, NOW2, null).due).getHours(), 20);   // next 8 o'clock after 10:30 AM
});

test('regular days off, said many ways (ordinals, plain numbers, "yes" in front, Hinglish)', () => {
  const NOW2 = new Date(2026, 11, 3, 10, 30);
  for (const s of ['Yes every Sunday and second and four Saturday are holidays', 'sunday and 2 and 4 saturday off',
    'haan sunday aur do aur char saturday chhutti', 'Nahin FIR Sunday aur dusre aur chauthe Saturday ko chhutti']) {
    const c = nlu.parseCommand(s, NOW2, 'mix');
    assert.equal(c.intent, 'offRule', s);
    assert.deepEqual(c.days, [0], s);
    assert.deepEqual(c.nth, [{ n: [2, 4], wd: 6 }], s);
    assert.equal(c.target, null, s);
  }
  assert.equal(nlu.parseCommand('next sunday off', NOW2, 'mix').intent, 'holiday');   // one time
  assert.equal(nlu.parseCommand('add a task to apply for leave', NOW2, 'mix').intent, 'create');
});
