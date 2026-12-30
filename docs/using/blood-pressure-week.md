# The blood pressure week

A guided week of home readings, for instance before a doctor's visit: two in the morning and two in the evening, for seven days. You start it on the blood pressure page, for today or tomorrow, and choose whether HealthLog reminds you, and at which two hours. Sit quietly for five minutes before you measure, and in the morning measure before your tablets. The readings are ordinary measurements, typed in, synced from a cuff or sent by the app; nothing else has to be done with them.

## Where the schedule comes from

From the home monitoring schedule in Parati et al., _Home blood pressure monitoring: methodology, clinical relevance and practical application_ (European Society of Hypertension, J Hypertens 2021;39:1742-1767, [full text](https://pmc.ncbi.nlm.nih.gov/articles/PMC9904446/)): "Seven-day monitoring (not fewer than 3 days)", "Duplicate morning and evening measurements", "After a 5 min sitting rest and 1 min between measurements" and "Before drug intake if treated".

Leaving day 1 out is HealthLog's own rule. The paper calls it a "matter of debate" and expects little effect over seven days.

## Which readings count

- **The window.** Morning is 04:00 to 11:59, evening 18:00 to 03:59, so a reading at one in the morning belongs to the evening before. The day changes at 04:00 with them, also for a start at night: today is then the evening still running. The hours you choose set the reminder only. Midday readings stay in your record and are not part of the week. If you travel and set your profile to the new time zone, the windows and the reminders follow it from then on; what you measured before stays where it was, also when it arrives later. A reading that names no zone of its own is read in the zone your profile was set to when you took it, so a cuff that syncs only after the flight, or back home, still puts a morning under the morning.
- **The pair.** In each window the first reading that has another one 45 seconds to ten minutes after it, and that second one. A third reading, one taken too soon, or a single one does not count. Readings typed in by hand have no minimum distance, because two values are often entered within seconds.
- **The device.** A reading taken by a watch, a wristband or a ring never counts. A value you typed in does, also when you typed it on a watch, and a device of unknown kind is taken for a cuff.
- **The source.** Each window is read from one source, so the same readings arriving twice are not counted twice: the first in your source order that has two fitting readings there. A cuff that syncs in the morning and readings you type in the evening both count.
- **Day 1** never counts.

The morning average appears once six morning readings count, the evening average once six evening readings do. The overall average needs both, which is three full days. Until then the card says that there are not enough readings. A corrected, deleted or late reading changes everything at once, because nothing is stored but the start. Only a week you have followed with a new one stays finished, whatever you delete.

Beside the averages stands the paper's comparison value for home readings of adults, 135/85 mmHg, and the value the paper says it corresponds to at the doctor's office, 140/90 mmHg. The target card on the same page uses the office scale, which is why it names other limits. HealthLog does not compare your averages with it. It is left out for anyone under 18 and during a pregnancy (the weeks after the birth included), where the paper uses other yardsticks.

## Reminders

At most one in the morning and one in the evening, in the hour you chose, through the channels of your check-up reminders. None goes out once the window has its two readings, and none while a first reading waits for its second. A reading that is still on your phone does not hold the reminder back.

## In the doctor report

Every week that touches the report's period appears with its averages, the number of readings behind them and, when you share your medication list, the medication of those seven days, also one you have paused or stopped since. A dose is printed only when HealthLog knows it for that week: from the dose history, or because nothing about the medicine has been changed or recorded since the week ended. Otherwise the medicine appears by name alone. The block comes with systolic and diastolic blood pressure, both of which have to be selected, in the PDF, the shared page, the FHIR document and the package. A week you ended early is left out.
