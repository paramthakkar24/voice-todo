'use strict';
// Many everyday ways to say each command (English). Each phrase must be understood as the right command.
const test = require('node:test');
const assert = require('node:assert/strict');
const nlu = require('../js/nlu.js');

const NOW = new Date(2026, 11, 4, 10, 0);   // Friday 4 Dec 2026, 10:00
const intentOf = (s) => {
  const c = nlu.parseCommand(s, NOW, 'en');
  return c.intent === 'doneClaim' ? 'complete' : c.intent;
};

const PHRASES = {
  create: [
    'add buy milk', 'add a task buy milk', 'add task to buy milk', 'create buy milk', 'create a task to buy milk', 'make a task buy milk',
    'make a new task to buy milk', 'new task buy milk', 'new todo buy milk', 'add new item buy milk', 'put buy milk on my list',
    'put buy milk on the list', 'add buy milk to my list', 'add buy milk to my to do list', 'jot down buy milk', 'note down buy milk',
    'write down buy milk', 'note buy milk', 'remember to buy milk', 'remind me to buy milk', 'remind me to buy milk tomorrow',
    'please remind me to buy milk', 'i need to buy milk', 'i have to buy milk', 'i must buy milk', 'i should buy milk',
    'i gotta buy milk', "i've got to buy milk", 'schedule a call with mom tomorrow', 'plan a trip to goa', 'set up a meeting tomorrow',
    'save buy milk', 'include buy milk', 'log buy milk', 'record buy milk', 'add an item buy milk', "don't let me forget to buy milk",
    "don't forget to buy milk", 'make sure i buy milk', 'set a reminder to buy milk', 'create a reminder to buy milk',
    'add reminder buy milk', 'pencil in dentist on friday', 'book in a haircut tomorrow', 'line up a call with the bank',
    'arrange a meeting with the team on monday', 'organize a party on saturday', 'add pay rent every month on the 5th',
    'add gym every day at 7 am', 'add call mom tomorrow evening', 'add buy groceries this weekend', 'add pay bill before monday',
    'add learn guitar in 2 months', 'can you add buy milk', 'could you add buy milk', 'please add buy milk', 'add buy milk please'
  ],
  delete: [
    'delete milk', 'delete the milk task', 'delete my milk task', 'remove milk', 'remove milk from my list', 'erase milk', 'get rid of milk',
    'scrap milk', 'drop milk', 'discard milk', 'trash milk', 'bin milk', 'cancel the milk task', 'cancel milk', 'forget about milk',
    'take milk off my list', 'take milk off the list', 'strike milk', 'strike out milk', 'clear milk', 'kill milk', 'dump milk',
    'cross out milk', 'eliminate milk', 'wipe milk', 'wipe out milk', 'ditch milk', 'axe milk', 'toss milk', 'throw away milk',
    'throw out milk', 'do away with milk', 'please delete milk', 'can you delete milk', 'delete task number 2', 'delete the second one',
    'delete the last task', 'remove all completed tasks', 'delete first and second'
  ],
  update: [
    'change milk to 5 pm', 'edit milk to 5 pm', 'update milk to 5 pm', 'move milk to 5 pm', 'move milk to tomorrow',
    'reschedule milk to 5 pm', 'reschedule milk to friday', 'shift milk to 5 pm', 'postpone milk to friday', 'push milk to friday',
    'delay milk to friday', 'modify milk to 5 pm', 'set milk to 5 pm', 'switch milk to 5 pm', 'bring milk forward to 9 am',
    'pull milk forward to 9 am', 'rename milk to buy oat milk', 'change the name of milk to buy oat milk', 'add a note to milk saying two packets',
    'change the description of milk to two packets', 'remove the due date from milk', 'change milk time to 6 pm'
  ],
  complete: [
    'complete milk', 'finish milk', 'mark milk as done', 'mark milk done', 'mark milk as completed', 'mark milk complete', 'tick milk',
    'tick off milk', 'check milk', 'check off milk', 'cross off milk', 'mark off milk', 'wrap up milk', 'accomplish milk', 'knock out milk',
    'knock off milk', 'milk is done', 'milk done', 'done milk', 'done with milk', 'milk finished', 'milk is finished', 'milk is completed',
    'milk is over', 'milk sorted', 'milk is sorted', 'milk is handled', 'milk is taken care of', 'got milk done', 'i completed milk',
    'i finished milk', 'i bought milk', 'i have bought milk', "i've called mom", 'i called mom', 'i paid the bill', 'i went to the gym',
    'i did the laundry', 'finished milk', 'nailed milk', 'mark it done', 'mark it as done', 'it is done', "it's done", 'mark all as done',
    'mark everything done', "mark today's tasks done", "mark tomorrow's tasks as done", 'mark first and second as done', 'complete task 2'
  ],
  uncomplete: [
    'mark milk as not done', 'mark milk not done', 'mark milk as undone', 'mark milk as incomplete', 'mark milk as pending',
    'mark milk as not completed', 'reopen milk', 'uncheck milk', 'unmark milk', 'milk is not done', 'milk is not finished',
    'milk is incomplete', 'undo milk done', 'restore milk', 'reactivate milk', 'bring back milk', 'revive milk', 'resume milk',
    'mark it as not done', 'mark all completed as not done'
  ],
  search: [
    'find milk', 'search milk', 'search for milk', 'look for milk', 'look up milk', 'locate milk', 'track down milk', 'where is milk',
    "where's my milk task", 'where is my milk task', 'any task about milk', 'do i have anything about milk', 'show me milk',
    'find the milk task', 'find tasks for tomorrow', "find today's tasks", 'find tasks for friday', 'find tasks at 6 pm',
    'find completed milk', 'find late tasks', 'find routine tasks', 'find my goals', 'find tasks with notes', 'show tasks for this week',
    'show tasks for next week', 'pull up milk', 'fetch milk'
  ],
  list: [
    'show my tasks', 'show me my tasks', 'show all my tasks', 'list my tasks', 'list all tasks', 'read my tasks', 'read out my list',
    'what are my tasks', 'tell me my tasks', 'display my tasks', 'view my tasks', 'what is on my list', "what's on my list", 'my tasks',
    'all my tasks', 'open my list', 'give me my list', 'check my tasks', 'show completed tasks', 'show pending tasks', 'what is left',
    "what's left", 'what do i still have to do', 'show missed tasks', 'show my to do list'
  ],
  agenda: [
    'what do i have today', 'what do i have tomorrow', 'what tasks today', "what's on today", 'what is on tomorrow',
    'what is at 5 pm', "what's at 5 pm", 'am i free at 3', 'what do i have on saturday', "what's my schedule today"
  ],
  nextTask: ["what's my next task", 'what is my next task', "what's next", 'what is next', 'next task', 'what do i have next',
    'what should i do now', 'what should i do next', "what's coming up"],
  holiday: [
    'holiday on work tomorrow', 'leave on work tomorrow', 'off work tomorrow', 'vacation tomorrow', 'day off tomorrow', 'no work tomorrow',
    'sick leave tomorrow', 'pto tomorrow', 'time off tomorrow', 'rest day tomorrow', 'i am on leave tomorrow', 'i am off tomorrow',
    'skip work tomorrow', 'tomorrow is a holiday', 'tomorrow is off', 'take tomorrow off', 'break from work tomorrow',
    'office closed tomorrow', 'i am on vacation tomorrow', 'no office on friday', 'holiday on 25 december', 'add holiday on 25 december',
    'next monday off', 'bank holiday on monday', 'public holiday tomorrow', 'sick day tomorrow'
  ],
  offRule: ['sunday off', 'every sunday off', 'weekends off', 'every sunday is a holiday', 'sundays are holidays',
    'every sunday and second and fourth saturday are holidays', 'saturday and sunday off', 'every saturday is off'],
  miss: ['i missed gym', 'i skipped gym', 'i forgot to pay the bill', "i didn't go to the gym", 'i did not go to work today',
    "i couldn't go to the gym", 'mark gym as missed', 'mark gym as skipped'],
  extend: ['give 3 extra days to pay bill', 'give me 2 more days for pay bill', 'extend pay bill by 3 days', 'extend pay bill by two days'],
  status: ['did i pay the bill', 'did i go to the gym', 'have i called mom', 'is the bill paid', 'is milk done', 'did i finish the report'],
  nextHoliday: ['when is my next holiday', 'next holiday', 'when is my next day off', 'next day off', 'when is the next holiday',
    'upcoming holidays'],
  undo: ['undo', 'undo that', 'undo it', 'undo the last change', 'undo the last one', 'go back', 'revert', 'revert that', 'take that back'],
  cancel: ['cancel', 'never mind', 'nevermind', 'forget it', 'leave it', 'scratch that', 'drop it', 'forget that', 'cancel that', 'stop that'],
  help: ['help', 'what can you do', 'how does this work', 'what can i say'],
  stop: ['stop listening', 'stop', 'go to sleep'],
  clearSearch: ['clear search', 'clear the search', 'show everything', 'show all tasks again']
};

for (const [intent, list] of Object.entries(PHRASES)) {
  test('says "' + intent + '" in ' + list.length + ' ways', () => {
    const wrong = list.map((s) => [s, intentOf(s)]).filter(([, got]) => got !== intent);
    assert.deepEqual(wrong, [], wrong.map(([s, got]) => '"' + s + '" -> ' + got).join('\n'));
  });
}

test('yes and no, said many ways', () => {
  const YES = ['yes', 'yeah', 'yep', 'yup', 'ya', 'sure', 'sure thing', 'of course', 'absolutely', 'definitely', 'correct', 'right',
    "that's right", 'go ahead', 'do it', 'please do', 'ok', 'okay', 'okay do it', 'alright', 'all right', 'fine', 'why not', 'affirmative',
    'yes please', 'yeah sure', 'go for it', 'perfect', 'exactly', 'agreed', 'haan', 'ha ji'];
  const NO = ['no', 'nope', 'nah', 'not really', "don't", 'do not', 'no way', 'negative', 'no thanks', "don't do it",
    'not now', 'never mind', 'forget it', 'not at all', 'not yet', 'wrong', 'nahi'];
  assert.deepEqual(YES.filter((s) => !nlu.isYes(s)), []);
  assert.deepEqual(NO.filter((s) => !nlu.isNo(s)), []);
  assert.deepEqual(NO.filter((s) => nlu.isYes(s)), []);
  // "wait" / "hold on" are a pause, neither yes nor no
  assert.deepEqual(['wait', 'hold on', 'one sec', 'let me think'].filter((s) => nlu.isYes(s) || nlu.isNo(s)), []);
  assert.deepEqual(['wait', 'hold on', 'one sec', 'let me think'].map((s) => nlu.chatCommand(s).key), ['wait', 'wait', 'wait', 'wait']);
});

test('dates and times said many ways', () => {
  const when = (s) => {
    const p = nlu.extractAnyDate(s, NOW);
    if (!p.found) return null;
    const d = nlu.resolveDue(p, NOW, null);
    return d && new Date(d.due);
  };
  const ok = (s, check) => { const d = when(s); assert.ok(d && check(d), s + ' -> ' + d); };
  ok('tomorrow', (d) => d.getDate() === 5);
  ok('day after tomorrow', (d) => d.getDate() === 6);
  ok('tonight', (d) => d.getDate() === 4 && d.getHours() >= 18);
  ok('this evening', (d) => d.getDate() === 4 && d.getHours() >= 17);
  ok('tomorrow morning', (d) => d.getDate() === 5 && d.getHours() < 12);
  ok('tomorrow afternoon', (d) => d.getDate() === 5 && d.getHours() >= 12 && d.getHours() < 17);
  ok('at noon', (d) => d.getHours() === 12);
  ok('at midnight', (d) => d.getHours() === 0);
  ok('in 2 hours', (d) => d.getHours() === 12);
  ok('in 30 minutes', (d) => d.getHours() === 10 && d.getMinutes() === 30);
  ok('in an hour', (d) => d.getHours() === 11);
  ok('in 3 days', (d) => d.getDate() === 7);
  ok('next week', (d) => d > NOW);
  ok('next month', (d) => d.getMonth() === 0);
  ok('next friday', (d) => d.getDay() === 5 && d.getDate() === 11);
  ok('this weekend', (d) => d.getDay() === 6 || d.getDay() === 0);
  ok('end of day', (d) => d.getDate() === 4 && d.getHours() >= 17);
  ok('eod', (d) => d.getDate() === 4 && d.getHours() >= 17);
  ok('after lunch', (d) => d.getHours() >= 13 && d.getHours() <= 15);
  ok('half past 5', (d) => d.getHours() === 17 && d.getMinutes() === 30);
  ok('quarter to 6 pm', (d) => d.getHours() === 17 && d.getMinutes() === 45);
  ok('5:30 pm', (d) => d.getHours() === 17 && d.getMinutes() === 30);
  ok('on the 20th', (d) => d.getDate() === 20);
  ok('december 25', (d) => d.getMonth() === 11 && d.getDate() === 25);
  ok('25th december', (d) => d.getMonth() === 11 && d.getDate() === 25);
});

test('everyday words never trigger the wrong thing', () => {
  // "cancel that" / "leave it" mean never mind, not "delete the last task" or "a holiday"
  assert.equal(intentOf('cancel that'), 'cancel');
  assert.equal(intentOf('leave it'), 'cancel');
  // "completed tasks" / "all done" don't mark anything done
  assert.notEqual(intentOf('completed tasks'), 'complete');
  assert.notEqual(intentOf('all done'), 'complete');
  // a task that mentions a festival or "closed" is still a new task
  assert.equal(intentOf('add buy diwali festival gifts tomorrow'), 'create');
  assert.equal(intentOf('add get the closed shoes repaired'), 'create');
  // "plan my day" / "schedule" with a task name is a new task, not a list
  assert.equal(intentOf('schedule dentist on friday'), 'create');
});
