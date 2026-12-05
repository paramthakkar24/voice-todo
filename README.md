# Voice Todo

A todo list you manage entirely by voice. You can only use the keyboard to start and stop listening (Space toggles the mic, Esc stops it).

## Run

```
npm start        # http://localhost:5173
npm test         # unit tests for command understanding and conversation flows
```

You don't need to install anything. It needs Node 18 or later and runs on Chrome or Edge. Open it via `http://localhost`, because browsers only allow the microphone on https or localhost.

## Hosting

Live: https://voice-todo-beryl.vercel.app (Vercel, deploys on every push to `main`).
It is a static site: Vercel serves `index.html`, `styles.css` and `js/` as they are, with no build step.
`scripts/serve.js` is only for local development (`npm start`).

## Languages

**English** is the default mode. The app also understands **Hindi (हिंदी) and Gujarati (ગુજરાતી)**, including all three mixed in one sentence.
**Replies are always in English**, whatever language you speak. Screen labels follow the selected mode.
(The Hindi and Gujarati reply texts are still in `js/i18n.js`; `createAssistant({ replies: 'spoken' })` turns them back on.)

- **Mix mode (default):** speak Hindi, English or Gujarati, or mix them ("good morning kese ho", "kal shaam 5 baje meeting add karo",
  "meeting वाला task complete करो", "रिमूव पेंडिंग एड").
  The browser runs one recognizer at a time. Mix mode uses the English (India) one (en-IN), so English stays English.
  Hindi and Gujarati words come out in English letters ("kal meeting add karo", "doodh valu task kadhi nakho"), and the app understands those.
  Use the हिंदी or ગુજરાતી modes when you only speak that language. They use the Hindi/Gujarati recognizers, and the app still understands it
  if the Hindi recognizer writes Gujarati or English in Hindi letters.
- **Single-language modes:** English / हिंदी / ગુજરાતી give the best recognition when you only speak that language.
- **Switching:** use the switch in the header, or say "Mix mode", "Hindi", "हिंदी में बोलो", "ગુજરાતી" or "English". The choice is remembered.
- **Task names match across scripts:** "मीटिंग" finds a task saved as "Meeting" or "મીટિંગ".
- **Indian-English pronunciation:** English and Mix use the Indian-English recognizer (en-IN). Words are compared by their
  consonant sounds, so vowels and v/w, th/t, sh/s, z/j don't matter: "dilit" = delete, "rimuv" = remove, "apdate" = update,
  "complit" = complete, "sarch" = search, "tusk" = task, "tumaro" = tomorrow, "yas" = yes, "fast/sekand" = first/second,
  "miting" finds "Meeting". Ordinary words ("clean", "fast food", "todo") are left alone.
- **Spoken replies:** these need a voice for that language. Chrome has "Google हिन्दी" but no Gujarati voice. Edge has both Hindi and Gujarati online voices.
  If there's no voice for the language, the reply is shown as text only and a note says so.

Examples: "कल शाम 5 बजे दूध लेने का टास्क जोड़ो", "दूध वाला टास्क पूरा हो गया", "मीटिंग वाले टास्क को 11 बजे कर दो",
"આવતીકાલે સવારે 10 વાગ્યે મીટિંગનું ટાસ્ક ઉમેરો", "મારા બધા ટાસ્ક બતાવો", "દૂધ વાળું ટાસ્ક કાઢી નાખો" → "હા".

## How it works

| File | Role |
|---|---|
| `js/nlu.js` | Parses speech into a command (intent, task reference, date/time, description) |
| `js/indic.js` | Hindi and Gujarati command understanding, dates and times, yes/no |
| `js/i18n.js` | Assistant replies, screen labels and date formatting in English, Hindi and Gujarati |
| `js/matcher.js` | Fuzzy-matches a spoken task reference ("my assignment task") to saved tasks |
| `js/store.js` | Saves tasks to `localStorage` (key `voice-todo.tasks.v1`) |
| `js/assistant.js` | Runs the conversation: follow-up questions, delete and duplicate confirmations, "which one?", "it" |
| `js/app.js` | Browser layer: Web Speech recognition, speech synthesis, mic permission, waveform, rendering |

## Three ways to do everything

Voice and typing go to the same assistant (typing = what you would say). By hand = buttons and the form.

| Feature | Voice | Typing | By hand |
|---|---|---|---|
| Add a task | ✓ | ✓ (type box, quick-add line) | ✓ + Add task form |
| Date, time, end time | ✓ | ✓ | ✓ quick dates, time menu |
| Repeat (every day, weekdays, week, month) | ✓ | ✓ | ✓ Repeat menu |
| Rename / change time / note | ✓ | ✓ | ✓ click the name, ✎ form |
| Mark done / not done | ✓ | ✓ | ✓ the circle |
| Delete (+ undo) | ✓ | ✓ | ✓ 🗑 + Undo pop-up |
| Undo the last change | ✓ | ✓ | ✓ Undo button |
| Breaks inside a task | ✓ | ✓ | ✓ Breaks in the ✎ form |
| Days off / holidays | ✓ | ✓ | ✓ Days off, Holidays in the ✎ form |
| Reminder time, alarm sound | ✓ ("remind me 30 minutes before") | ✓ | ✓ Reminder menu, Alarm tick |
| Reminders on / off | ✓ | ✓ | ✓ bell in the header |
| Extra days for a missed task | ✓ | ✓ | ✓ "+2 days to finish" |
| Find / filter | ✓ | ✓ (with suggestions) | ✓ tabs, ✕ clears a search |
| Plan my day, free time, best time, clashes, progress | ✓ | ✓ | — (ask by voice or typing) |
| Teach a phrase ("that means …") | ✓ | ✓ | — |

## By hand: mouse, keyboard and typing

Voice is optional; everything also works by hand, and "undo" covers both.
- **Type** in the box under the mic (press **/** to jump there) and press Enter: understood exactly like speech, with
  spelling mistakes in command and day words fixed ("delte gym tomorow" → "delete gym tomorrow", "tmrw", "2moro", "b4").
  Suggestions appear while you type (your task names after "delete", "mark", "find"…): ↑/↓ to choose, Tab to accept.
- **Quick add** line at the top of the To do list: "Pay bill tomorrow 5 pm" + Enter.
- **+ Add task** (and **✎** on a card) opens a form: name; date with quick **Today / Tomorrow / Next week / No date**
  buttons or a date picker; a **time menu** (Morning 9 AM, Noon, Afternoon 3 PM, Evening 6 PM, Night 9 PM, or an exact
  time) and an end time; **Repeat** (does not repeat, every day, weekdays, every week, every month); **Reminder** (at the
  time, 5 / 10 / 15 / 30 min or 1 hour before, or none); **Alarm sound** with the reminder; note.
- On each task: click the **circle** for done / not done, click the **name** to rename it there (Enter saves, Esc
  cancels), click the **time** chip or **✎** to change the time, **🗑** deletes (with an **Undo** pop-up), **▾** shows the
  details (breaks, days off, holidays, note). A missed task has **+2 days to finish**.
- **Undo** button next to the type box, **✕** clears a search, **←/→** switch the To do / Missed / Completed tabs,
  the **bell** in the header turns reminders on or off.
- Everything is reachable with **Tab**; Enter or Space presses the focused button. Space starts the mic when nothing
  (or a button you just clicked) has focus.

## Dashboard

- Three tabs: **To do**, **Missed** and **Completed**, each with a count. Click them, or say "show missed tasks",
  "show completed tasks", "what do I have to do".
- To do is grouped into **Today** (and late), **Routine** (repeating tasks), **Upcoming**, **Goals** and **No date**.
- Each task is one card with labelled rows: **When**, **Next**, **Breaks**, **Days off**, **Next holiday**, **Holidays**,
  **Ends**, **Missed**, **Goal**, **Note**. Badges show Routine / Goal / Deadline / Today / Late / Missed / Done late /
  Holiday tomorrow.
- A routine shows how it repeats, never "Today": "Every day at 6 AM", "Weekdays (Mon–Fri), 10 AM – 7 PM". Its breaks
  are listed inside its card, not as separate tasks, and are deleted with it.

## Find tasks

- By name or note: "find milk", "search for the sales report", "where is my bill task", "do I have anything about sales".
- By day or week: "find tasks for tomorrow", "find today's tasks", "find Friday tasks", "show tasks for this week".
- By time: "find tasks at 6 PM". By status: "find completed / pending / late / missed tasks".
- By kind: "find my routine tasks", "find goals", "find deadlines", "find tasks with notes". Mix them: "find completed milk".
- The dashboard shows only the results ("clear search" shows everything). Routines count on every day they happen.
- "What's my next task?" / "What's next?": the next thing coming up (late tasks are mentioned first).

## Done, not done, undo

- Done: "mark milk as done", "milk done", "the report is finished", "I bought milk", "I went to the gym", "I've called mom",
  "check milk", "tick off milk", "done with milk", "mark tomorrow's tasks done", "mark first and second as done", "mark all as done".
  A routine done during the day counts for today ("I went to the gym" at 10 AM after a 7 AM gym).
- Not done: "mark milk as not done", "read a book is not done", "reopen read a book", "uncheck read a book".
- "Undo" / "undo that" / "go back" puts back the last change (done, not done, delete, add, edit), one step at a time
  (the last 10 changes).
- Safe: "all done" means "I'm finished", not "complete everything"; "I added milk" doesn't create a task.

## Ask the assistant

Answers come from your own tasks (no AI service): late items, the day's timeline, free gaps between 7 AM and 10 PM,
clashes, deadlines.

- "What should I do today?" / "plan my day" / "plan tomorrow" / "what's important?": late first, then the day in order,
  your free time with a suggestion for an undated task, and deadlines coming up.
- "Which time is good for gym?" / "when should I call mom?" / "find a slot for 2 hours tomorrow" / "best time to study":
  the best free slot (workouts morning or evening, calls midday or evening, shopping in the evening…), then
  "Should I add it / move it there?" ("yes", or another time).
- "When am I free tomorrow?" / "do I have free time today?": your free gaps (a break inside work counts as free).
- "How can I fix my day?" / "any clashes?" / "I'm too busy": finds overlaps and offers to move one, or offers a new time
  for a late task.
- "How am I doing?" / "what did I finish today?": done today and this week, what's left, late and missed.
- "Motivate me" / "I can't focus" / "give me a tip": a short tip (late tasks first).

## Memory

- It remembers the last 100 things you said and its replies (in this browser, `voice-todo.learned`).
- Before asking "Should I add … as a task?", it checks what you answered last time: a yes means it adds it straight away
  ("Adding "Groceries", like last time."), a no means it doesn't ask again. "That's wrong", "undo" or "ignore that" right
  after makes it forget that answer.
- "What did I ask before?" / "what did we talk about?" / "what was my last question?" read back your recent requests.

## Talking, not tasks

- "Wait" / "hold on" / "one sec" / "let me think": a pause. The open question stays ("Sure, take your time. Should I delete …?").
- "Say that again" / "what?" / "I didn't get it" / "pardon": repeats the last reply.
- "Oops" / "I made a mistake" / "my bad": "Should I undo adding "Call mom"?". "Undo" also says what it took back.
- "I was talking to someone else" / "not you" / "ignore that": what the last sentence changed is taken back.
- "That's wrong" / "you didn't understand me", "who are you", "are you there", "what time is it", "what's the date",
  "tell me a joke", "bye": short fitting answers.
- "Speak slower / faster", "louder / softer", "be quiet" (replies on screen only), "talk again": remembered in this browser.
- Never a task: questions, talk to someone ("are you coming to dinner?"), talk to the assistant ("you…"), or about yourself
  ("I don't…", "it is raining"). A phrase that might be a task but has no date or time is asked about first:
  "Should I add "Groceries" as a task, or did you mean something else?". With a time ("gym at 7 am") it's added directly.

## Teaching it new phrases

- When it doesn't understand (or guesses a task you didn't mean), say **"that means …"** with the command:
  "whats cooking on my plate" → "that means show my tasks". The wrong guess is removed, and from then on that phrase
  does that command.
- Or teach ahead: "when I say good night, plan tomorrow".
- "What have you learned?" lists them, "forget good night" removes one, "what didn't you understand?" lists the last
  phrases it didn't get, so you can teach them.
- Learned phrases are saved in this browser (`voice-todo.learned`) and survive a refresh.

## Staying on the same task

While a task is being set up, everything you say is about that task until you clearly start something else
("add new task …", "delete …", "show my tasks"). "time 10 to 7", "work time 10 am to 7 pm", "add time 9 to 6" change the
task's time; they don't create a task called "Time". If it doesn't understand, it asks again for that task.
Repeating tasks without a time get one question: "What time is "Work"? For example, 10 AM to 7 PM, or say any time."
Saying the names of tasks you already have ("time and work") asks what to do with them; it never creates them again.

## Deadlines and goals

- "pay bill before Monday" / "by Friday" / "Monday se pehle" → due the very next Monday, shown as "Before Monday (Dec 7)".
- "learn guitar in 2 months", "1 month goal lose 5 kg", "30 day challenge no sugar", "2 mahine me guitar sikhna" →
  title "Learn guitar", due in 2 months, note "2-month goal, finish by February 3, 2027", and a "62 days left" row.
  ("for 1 month" without "goal" still means a task that repeats for a month.)

## Timeline, reminders and pop-ups

- The To do tab is one timeline, by each task's next time: **Late** (time passed, not answered yet) → **Today** →
  **Tomorrow** → **Later** → **Goals** → **No date**. Within a day, timed tasks come first (7 AM, 10 AM, …), then tasks
  with only a date. A routine you finish or miss moves to its next day, so the next task comes to the top.
  The order updates by itself every 30 seconds.
- Reminders (while the app is open): a good-morning list of today's tasks (once, 6 AM–noon), "Reminder: "Gym" at
  7 AM, in 10 minutes", and "It's 7 AM, time for "Gym"". Then, after the time (the end of a range, or 30 minutes after
  a task at a time): "Did you finish "Gym"?".
- Each one shows as a pop-up card (Done / Missed / Later on the question; "Don't remind me about this" on a reminder)
  and, when the tab is in the background, as a system notification (permission is asked once, when you first listen).
- "Stop reminders" / "turn on reminders", "don't remind me about gym", "remind me 30 minutes before".
  With reminders off it still asks whether you finished a task.
- A time without a day ("gym at 7", or "7" as the answer to "When?"): it asks "Gym at 7 PM: today, tomorrow, or every day?".
  If it guessed AM/PM and you then say "tomorrow", it asks "morning or evening?" again. What you said clearly (a day,
  "am"/"pm") is never asked again.
- Replies say what they do, like a person: "Adding task "Job"." / "Creating task "Job"." (when you said "create"),
  "Added "Lunch break"…", "No worries, I won't add it.", "Sure, I'll keep it."
- If you ask something else in the middle of a question, it answers that and then asks the old question again (once).
- A time without AM / PM: "gym at 7" means 7 PM once this morning's 7 is gone; if both are still ahead ("gym tomorrow at 7")
  it asks "morning or evening?". "Breakfast at 8" is morning, "dinner at 8" evening, 1–5 o'clock afternoon.

## Done, late or missed

- When a task's time is over (the end of "10 AM – 7 PM", the time, or the end of a date-only day) and you haven't said
  it's done, the assistant asks once: "Time check: did you finish "Pay bill" (due yesterday)?".
  "yes" → done (marked "Done late" if after its time). "no" / "missed" / "forgot" → missed. "later" → stays, shown as Late.
- A missed one-time task moves to the Missed tab and the assistant offers extra days: "3 days" gives it 3 more days and
  puts it back in To do. Or say "give 3 extra days to pay bill" / "extend pay bill by 2 days".
- A routine stays one card: missed days are added to its **Missed** row ("3 days · Nov 30, Dec 1, Dec 2") and it moves
  to the next day. If the app was closed for days, those days count as missed and only the latest is asked about.
  "I missed gym", "didn't go to work today", "mark gym as missed" also work.
- Ask "did I pay the bill?", "have I done gym today?", "is pay bill done?": answers done (when), still to do, late, or missed.
- "delete task" with no name offers the task you last worked on (and asks to confirm); "delete all tasks" deletes all after one yes.

## Holiday reminders

For routines with days off ("every Sunday and 2nd and 4th Saturday are holidays") or holidays ("holiday on 25 December"):
the card shows **Next holiday** ("Tomorrow (Sunday)", "This Saturday (2nd Saturday)") and a "Holiday tomorrow" badge.
After 5 PM the assistant says "Reminder: tomorrow is a holiday from "Work" (Sunday)", and on the day
"no "Work" today, it's your Sunday off". Each reminder is said once. Ask "when is my next holiday?" / "chhutti kab hai?".

## Example commands

- "Create a task to complete my assignment" / "Add a task to attend a meeting tomorrow at 10 AM"
- No command word needed: say a task the way you'd tell a person: "gym at 7 am", "7 pm meeting", "call mom tomorrow at 5",
  "kal shaam 6 baje walk", "कल सुबह 9 बजे योगा", or just "groceries" (it then asks when). Only questions get
  "Should I add … as a task?". A sentence that is only a detail ("7 pm", "every day") changes the task you just added.
- It talks like a person: short, friendly replies that vary a little ("Done! "Gym" is on your list…", "Nice work!").
- It waits until you finish speaking before acting, so pauses mid-sentence are fine: about 1 second for a sentence that
  might go on ("add meeting…"), 0.6 seconds for a clear, complete one ("delete milk", "show missed tasks", "10 am to 7 pm",
  "every day"), and 0.3 seconds for a short answer to a question ("yes", "no", "ok", "haan", "3 days").
- "yes", "no", "ok", "haan", "nahi" are taken from the recognizer's live result (about 0.35 s), even while the assistant
  is still talking, instead of waiting about a second for its final result.
- Speakers: the waveform's microphone stream has automatic gain control off (on Windows it can lower the mic level while
  audio plays), and replies are a little faster and quieter to cut echo. Questions no longer end with "say yes or no".
- Noisy room (people talking, TV, fan): **hold Space** (or press and hold the mic button) while you speak, and let go
  when done. Only that moment is heard, and it acts the instant you let go. A tap still starts / stops continuous listening.
- In continuous listening, speech that is much quieter than your usual voice and has low recognizer confidence is
  ignored ("ignored a background voice" is shown); background talk never becomes a new task.
- You can interrupt: it keeps listening while it talks. Start speaking (e.g. "tomorrow" in the middle of "When should I
  set it for?…") and it stops talking at once and acts on what you said. Its own voice coming back through the speakers
  is ignored (words matching what it is saying right now). Headphones work best.
- Saying something else while it asks a question ("show my tasks" while it asks "Should I delete milk?") runs that
  first, then asks again: "Now, back to "Milk": should I delete "Milk"?". Each question comes back once at most.
- "Not for now", "not today", "maybe later", "abhi nahi", "baad mein" skip a question for now (time, breaks, days off).
- Breaks: answering "yes" or "lunch" asks when, suggesting the middle of the work hours ("The middle of "Office" is
  1:30 PM to 2 PM. Say ok, or another time"). A task that already has days off or holidays isn't asked about days off.
  "You said" shows "…" while you talk, then the sentence as understood, with mishearings fixed ("ad task work" → "Add task work").
  Hover over it to see what the recognizer actually wrote.
- Repeating work tasks (job, office, shift…): after breaks it asks "Any days off coming up, like a holiday or leave?".
  Answer "25 December and 1 January", or "no".
- A new task isn't added straight away. The assistant asks only what's missing, then "Anything else you'd like to add?".
  Add details one at a time: "10 am to 7 pm", "every day", "for a month", "note carry ID card". Say "no" / "bas" / "that's it"
  and it's added ("Done! … is on your list"). Work tasks and anything 4+ hours long are then offered lunch or tea breaks.
  "cancel" drops it. Starting another command adds it first, so nothing is lost.
- Time ranges: "10 am to 7 pm", "9 to 5 pm", "10 baje se 7 baje tak", "10 થી 7". The card shows "10 AM – 7 PM".
- Regular days off: "Sunday off", "weekends off", "every Sunday and second and fourth Saturday are holidays",
  "Sunday aur dusre aur chauthe Saturday ko chhutti", "हर रविवार छुट्टी", "દર રવિવારે રજા". The task keeps its repeat
  (e.g. every day) and skips those days, and so do its breaks. The card shows "off Sun, 2nd & 4th Sat".
  "this / next Sunday off" is a one-time holiday.
- Holidays: "add holiday on this task on 25 December", "no office tomorrow", "kal chhutti hai", "skip gym on Friday".
  A repeating task skips that day (with its breaks). The card shows "off Dec 25".
- Memory: it remembers the task you last talked about, even after a refresh, so "this task" / "it" works later.
- Corrections: "no, 10 am to 7 pm", "sorry I meant 9 am", "not 10 pm, 10 am", "actually every weekday", "10 pm… sorry 7 pm"
  replace what you said before, for the task being set up or the one you just added.
- No past dates: "yesterday" or "today at 9 AM" (after 9) gets "…has already passed. Should I set it for tomorrow at 9 AM instead?".
  A new time with no date that has already passed means tomorrow. Repeating tasks start from the next upcoming day.
- No double-booking: if a new task overlaps one of similar length, it asks "You already have "Meeting" … Should I move
  "Lunch break" to 2 PM to 2:30 PM?" (yes / no = keep both / another time). A short task inside a long one (a meeting
  during your 10-to-7 job) is fine.
- Schedule questions: "what tasks today?", "what do I have tomorrow?", "what's at 5 pm?", "what's on Saturday?",
  "am I free at 3?", "kal kya hai?", "आज के टास्क", "આજે શું છે?". It reads the answer aloud and filters the dashboard to those
  tasks ("clear search" shows everything again). Repeating tasks count on each day they happen; holidays are left out.
- Breaks inside a task: "add lunch break to job at 1 to 1:30", or "add tea break at 4" while your job covers 4 PM, makes time
  inside that task and repeats with it. Breaks have a length (lunch 30 min, tea 15 min, or "1 to 1:30").
- Replies are short and polite. When a new task has no time, it asks one question: "What time should I set it for?
  Today, tomorrow, every day, or every Sunday?". Answer "tomorrow at 7 AM", "kal shaam 5 baje", "every Monday at 6 PM"
  or "no time". Giving another command instead simply runs it. Repeating work tasks (office, job, shift, class…) also get
  "Would you like to add lunch or tea breaks?". Nothing else is asked.
- Repeating tasks (say it when adding, or in answer to the time question):
  - every day / roz / દરરોજ, weekdays (Mon–Fri), "every Sunday", "Mondays", "Monday and Thursday", "mon wed fri"
  - every month: "5th of every month", "har mahine 10 tarikh", "દર મહિને 5 તારીખે"
  - nth weekday: "2nd and 4th Saturday", "first Monday of the month", "last Friday", "dusra aur chautha shanivar"
  - an end: "for 30 days", "10 din tak", "till 31 December"
  Marking a repeating task done moves it to its next date. After the last date, it is completed.
- "Show me all my tasks" / "What's left?" / "Show completed tasks"
- "Search for my assignment task" / "Clear search"
- "Update my meeting task to 11 AM" / "Rename X to Y" / "Add a note to X saying …" / "Remove the due date from X"
- "Mark my assignment as completed" / "Mark it as not done"
- Delete: a clear name with one match ("delete gym") is deleted at once: "Deleted "Gym". Say "undo" if you didn't mean that."
  Right after, "don't delete" / "no wait" / "keep it" / "bring it back" / "undo" (or "नहीं", "રહેવા દો") brings it back;
  saying nothing leaves it deleted. It asks first when it isn't clear: several matches ("delete meeting" → which one?
  picking one deletes it), "delete it", "delete task 2", "delete last" ("Do you want to delete the last task, "Gym"?"),
  or two or more tasks ("delete all", "first and second").
- "Task number 2", "the first one", and "it" all work as task references
- Several tasks at once: "delete first and second", "remove task 1 and 3", "mark both as done", "delete all completed tasks",
  or answer "which one?" with "first and second" / "both" / "all of them". Deleting several tasks asks once to confirm.
- "Help" / "Stop listening"

## Look and settings

- Header: 🌐 **language dropdown** (English, Mix, हिंदी, ગુજરાતી), **theme** button (Auto → Light → Dark, remembered),
  **Reminders** bell menu (task, break, holiday reminders and morning summary on/off, default lead time).
- Break reminders: before, at the start ("lunch break until 1:30 PM") and at the end ("Break's over: back to Work").
  Cards show the break state: "On lunch break · until 1:30 PM", "Next: Tea break 4 PM", "Breaks done for today".
- A repeating task on a holiday shows **Holiday today** on its card.
- By voice or typing: "stop break reminders", "turn off holiday reminders", "stop the morning summary", "turn on break reminders".
- **Chat assistant** on the left, tasks on the right; on a computer the page fits the screen (each side scrolls on its own).
  A new chat starts with "What's on the agenda today?" and starter buttons. Your words are blue bubbles on the right,
  the assistant's replies on the left, and the newest reply is the big one. While listening the box at the bottom says
  "Listening… speak now", shows a small waveform and your words as you talk. Mic and Send sit inside that box;
  *Things you can say* and *Undo* are at the top of the chat. On a phone the chat sits above the tasks.
- **Add / Edit form**: Task · Date (Today, Tomorrow, calendar) · **Repeat** right under it (Once, Every Day, Working Days,
  This Week = every day until Sunday, This Month = every day until the month's last day) · Time · **Reminder** (its own field,
  with Alarm Sound). Breaks show once a time is set, Days Off & Holidays once a repeat is chosen, in Add too: adding one
  saves the task first and the form stays open. Repeats made by voice ("every Monday", "for 30 days") show as their own chip and are kept as they are.
- **Task card**: name and status badges on top; time chip, "Until …" for a repeat that ends, and More Details on the left
  with Edit · Delete on the right of one bottom line. Labels use Title Case ("Add Task", "Past Due"); sentences and replies stay normal.
- **Schedules, three ways (voice, typing, by hand)**:
  - **When** (one section for the day and the repeat): Today · Tomorrow · Working Days · Every Day · Pick Day / Date.
    Pick Day / Date has a Days | Dates switch: Days = Mon–Sun buttons, Dates = a month calendar (tap one or several). Tap a chosen chip again to clear it.
  - **For** (Once is the default): Once (this week, or for Pick Dates only those dates) · This Month · This Year (to 31 Dec) · Always (until you turn it off).
    Pick Dates + This Month / This Year / Always = those dates every month. Picking the 29th–31st to repeat shows a notice:
    not every month has it, so "Use Last Day" (Apr 30, Feb 28) or "Change Date".
  - Said or typed: "add yoga on 5th, 7th and 12th December at 7 am", "add exam prep from 1st to 10th January at 6 pm",
    "add trip between 20 and 25 December", "add gym every Monday and Friday until end of month",
    "add walk every day this week only", "add pay bills every month on the 1st and 15th", "add mom birthday every year on March 5".
- **Days off & holidays** show only for a long schedule: Every Day / Working Days, 3+ picked days a week, picked days or dates
  set to Always / This Year, or a range of a week or more. Weekday "days off" only for Every Day / Working Days (with Pick Day / Date
  you just leave that day out), so the section is just **Holidays** there. Holidays: pick in the calendar (one, many, a range) or
  type in the box ("25–31 Dec", "26, 27 Jan"). By voice / typing: "holiday from 25 to 31 December for work",
  "add holiday 25, 26 and 27 December for work", "no work from 25th to 31st December", "mark 25 December as holiday";
  right after adding a repeating task, "holiday on 25 Dec" means that task. No reminders on holidays.
- **Calendar** for every date (task date, holidays): month view, today ringed, arrow keys / PageUp / PageDown,
  quick Today · Tomorrow · Next week, and clear.
- **Scroll-wheel clock** for every time (From / To, break start / end): hour · minute · AM/PM wheels you scroll with the
  mouse wheel, finger or arrow keys; quick 9 AM · 1 PM · 6 PM. "To" starts one hour after "From".
  Both pickers are plain JavaScript (`js/pickers.js`, no library), follow light/dark, and keep the form values as before.

## Names on the board

- Tabs: **Active**, **Overdue** (missed tasks), **Completed**. Sections in Active: **Past due** (time passed, not answered),
  **Today**, **Tomorrow**, **Upcoming**, **Goals**, **Someday** (no date). Badges: Recurring, Goal, Deadline, Past due, Overdue,
  Completed late, "3 missed days". Voice still understands "missed", "late", "show missed tasks".
- Days off in the ✎ form: tap the days (Mon … Sun); each is **Every week**, or tap which weeks (1st, 2nd, 3rd, 4th),
  e.g. Sat → 2nd + 4th for "2nd and 4th Saturday". Holidays: pick a date, Add holiday.
