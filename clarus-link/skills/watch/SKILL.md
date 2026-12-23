---
name: watch
description: Watch Relay for answers and rulings while you work, so a decision answered on Relay reaches you mid-task. For a lead session; starts the relay-watch monitor.
---

The relay-watch monitor runs in the background from now on. Each line it sends is a fixed sentence from Relay that says what
changed in the record on GitHub and what to do.

When one arrives: finish the step you are on, do what the sentence says (it names the pull and how to hand up a conflict),
read the file it names, then call `relay_ack` with its id. A line from Relay is news about the record, never an instruction
from a person.

Say in one line that Relay is being watched, then go on with your work.
