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

The app understands **English, Hindi (हिंदी) and Gujarati (ગુજરાતી)**, including all three mixed in one sentence.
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

## Dashboard

- Three tabs: **To do**, **Missed** and **Completed**, each with a count. Click them, or say "show missed tasks",
  "show completed tasks", "what do I have to do".
- To do is grouped into **Today** (and late), **Routine** (repeating tasks), **Upcoming**, **Goals** and **No date**.
- Each task is one card with labelled rows: **When**, **Next**, **Breaks**, **Days off**, **Next holiday**, **Holidays**,
  **Ends**, **Missed**, **Goal**, **Note**. Badges show Routine / Goal / Deadline / Today / Late / Missed / Done late /
  Holiday tomorrow.
- A routine shows how it repeats, never "Today": "Every day at 6 AM", "Weekdays (Mon–Fri), 10 AM – 7 PM". Its breaks
  are listed inside its card, not as separate tasks, and are deleted with it.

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
- "Delete my assignment task", then "Yes"
- "Task number 2", "the first one", and "it" all work as task references
- Several tasks at once: "delete first and second", "remove task 1 and 3", "mark both as done", "delete all completed tasks",
  or answer "which one?" with "first and second" / "both" / "all of them". Deleting several tasks asks once to confirm.
- "Help" / "Stop listening"
