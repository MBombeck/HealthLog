# Questions for a visit

What you want to ask at your next appointment, written down when you think of
it and ticked off when it is answered.

## Writing them down

Open **Care**, then **Visits**, and open a planned visit. **Questions for the
visit** stands at the top. Type a question and press Enter or the plus, or just
move on: it is stored when you leave the field. Tap a question to tick it off.
Its "⋯" menu edits, moves and deletes it; a deleted question does not come back.

Each change is saved as you make it, apart from the form's **Save**. A second
device sees it the next time it opens the visit, and two devices adding
questions at once keep both. A visit holds up to 50 questions of 500 characters
each.

The list belongs to the visit while it is **Planned**. Once the visit is
attended, canceled or missed, the questions stay visible as they were and can no
longer be changed. To change them after all, set the visit back to planned.

HealthLog never writes a question for you.

## In the doctor report

In the two weeks before the appointment the report offers itself for that visit
(**Settings**, **Export**). Accepting it sets the period to end on the day of the
visit and, if a question is still open, ticks **Questions for the visit** in the
included data. Untick it to leave them out.

The report button on the card for your next visit (**Care**, **Visits**) does the
same, with the period ending today.

While the entry is ticked, a field of the same name says which visit the
questions belong to. With several visits ahead you pick the one the report is
for; the questions of the others stay out, even on the same day. A share link has
the same field, and the visit is fixed when you create the link.

The report then opens with the open questions, right after your personal details,
in the PDF, the FHIR document, the package and on a share link that includes
them. They print while the visit is planned and until its day is over.

A report requested over the API without naming a visit prints the questions of
every planned visit on the last day of its period; a period that ends at midnight
ends on the day before. A share link created that way without an end date shows,
on each day it is opened, the questions of the visits planned for that day.

A saved selection or a share link made before you ticked the entry never starts
to show them.

## Who can read them

- The text is encrypted at rest, like the reason of a visit.
- Someone who may manage your health background sees and changes them in the
  visit. With read access alone the web does not show them, but the API answers
  them with the visit, so an app may.
- No language model reads them: not the Coach, not the briefing, and not an
  assistant connected over MCP, which can read the reason and the outcome of a
  visit.
- Backups carry them, and deleting the visit for good deletes them.
