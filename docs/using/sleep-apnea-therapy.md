# Sleep apnea therapy

HealthLog keeps four figures a sleep apnea device (CPAP, APAP or bilevel)
reports for a night, next to the rest of your sleep. It does not read SD
cards, flow curves or the device itself; OSCAR and HMS-CPAP do that well. It
gives no advice on pressure or treatment and rates none of the figures.

## The four figures

| Type           | What it is                                                                   | Unit                     |
| -------------- | ---------------------------------------------------------------------------- | ------------------------ |
| `PAP_USAGE`    | How long the device delivered therapy that night                             | minutes, shown as a time |
| `PAP_AHI`      | The device's own apnea-hypopnea index, counted from its airflow while in use | events/h                 |
| `PAP_LEAK`     | The leak the device reports                                                  | L/min                    |
| `PAP_PRESSURE` | The pressure the device reports for the night                                | cmH₂O                    |

Type them in as your device or its app shows them. Two things to know when you
compare:

- A device counts events per hour of use, a sleep lab per hour of sleep. The
  two indexes are not the same measurement.
- Makers report leak and pressure differently: one shows the 95th percentile
  of the unintended leak, another the total leak with the mask's vent in it.
  Take the same figure every night, and read a change of device as a break in
  the line.

## Typing a night in

Pick any of the four when you add a measurement, or use the plus beside the
section on the sleep page: one form takes the whole night. Every field may stay
empty, and a 0 is a value. A night that already has values opens with them, and
only what you change is saved, all of it or none. A field you clear keeps its
stored value; delete a value under Measurements. Typing over a value from a
script or a file leaves that one in place and puts yours beside it.

## Which night

As with sleep, a night is the day you woke up on: the local day of the time
you enter, the end of the therapy. A device that names the night after the
evening it began is one day behind that.

Each figure has one value per night. Entering or sending the same night again
replaces the value and keeps your note. A night keeps its day when you change
your time zone later. A nap with the mask belongs to the day's figure, so send
the total your device shows for the day.

A night without a value is **unknown**, never a night without the mask. Enter
a usage of 0 only when the device itself reports no use.

If a night is typed in and also sent by a script or read from a file, it counts
once. The value you typed in wins; under Settings, Source priority you can put
the script or the file first.

## Where they show

- **Insights, Sleep**, in a section that appears once there are values.
- **Measurements** and the day view, like any reading.
- **The doctor report and shared links**, as a part of their own, "Sleep apnea
  therapy", off until you select it.
- **Export, backup and FHIR.** In FHIR, usage and index carry their LOINC
  codes (69988-4, 69990-0). Leak and pressure go out in words: LOINC has a
  code per statistic, and the stored figure does not say which one your device
  uses.

They belong to the Sleep module and to the "Readings" section of a shared
record. They reach no AI model and no MCP client.

## Sending them

With a [measurement token](../integrations/home-assistant.md#mint-a-token),
one request per night. `measuredAt` is the end of the therapy:

```bash
curl -X POST https://healthlog.example.com/api/measurements \
  -H "Authorization: Bearer $HEALTHLOG_TOKEN" \
  -H "Content-Type: application/json" \
  -d '[
    {"type": "PAP_USAGE", "value": 432, "measuredAt": "2027-01-10T06:40:00+01:00"},
    {"type": "PAP_AHI", "value": 1.8, "measuredAt": "2027-01-10T06:40:00+01:00"},
    {"type": "PAP_LEAK", "value": 10.7, "measuredAt": "2027-01-10T06:40:00+01:00"},
    {"type": "PAP_PRESSURE", "value": 9.8, "measuredAt": "2027-01-10T06:40:00+01:00"}
  ]'
```

Leave out what the device does not report. A first send answers 201, the same
night again 200.

A value you corrected in HealthLog is not overwritten: the request answers 200
and `meta.kept` names it. A value you deleted stays deleted: the others of the
request are written and `meta.skipped` names the one left out. If nothing is
left to write, the answer is 409.

The token cannot read anything back. `data` repeats what the script sent, with
the `id` of the entry, and never holds your note or your corrected value.

If you move a night to another day, its old day is free again. A script that
sends the old day once more creates it anew; delete that entry and it stays
away. Two scripts write as the same source, so the last one to send a night
wins.

From a spreadsheet, use the [CSV import](../integrations/data-import.md). It
also takes hours (`h`), a leak in `L/s` and a pressure in `hPa` or `mbar`.
