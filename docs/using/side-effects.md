# Side effects

Every medication has a side-effect log: on its page under **History**, or under
**Injection** for an injectable GLP-1 medication. **Log** opens a sheet with
three things: what it was, how strong it felt from 1 (mild) to 5 (very severe),
and a note.

- **What you can pick.** Nausea, vomiting, diarrhea, constipation, abdominal
  pain, dizziness, low energy, headache, skin reaction, and Other. Other needs
  a note, because without your own words it says nothing. An injection offers
  the injection site as well (redness, swelling, bruising, induration). A GLP-1
  medication has its own, longer list in groups, with skin reaction and Other
  at the end.
- **What the page shows.** The entries of the last 30 days, newest first.
  Older ones are kept, and a report over a longer period shows them.
- **A wrong entry** is deleted and logged again; there is no editing.
- **Deleting the medication** deletes its log too, and later reports no longer
  show it. Ending the medication keeps it.

The log records what you noted and when. HealthLog does not rate it or say that
a medication caused it.

Notes are encrypted at rest. Backups and exports carry the log. Somebody you
share your record with sees it with read access to medications, adds to it with
write access, and removes an entry only when they may manage them.

## In the doctor report

**Side effects per medication** is a section of its own in the report selection.
It lists each entry with date and time, name, severity and note, for every
medication with an entry in the period, also one you have stopped since. It is in
the PDF, on the shared page and in the FHIR document. A report carries the 200
newest entries and says so when there are more. There is no tally per symptom.

When a report covers both mood and GLP-1 therapy, its GLP-1 section has a list
called **Side effects tagged in mood entries**. It counts the side-effect tags
on your mood entries and does not read this log, so the two can differ.

The section belongs to the standard selection. A selection you saved before, a
scheduled report and a share link that already exists do not gain it by
themselves.
