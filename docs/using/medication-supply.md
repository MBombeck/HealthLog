# When a medication runs low

HealthLog counts the doses left once you have entered a pack under a
medication's **Settings > Supply**. Each dose you record is taken off.

## Medications on a schedule

HealthLog knows how many days the supply covers. It warns you early enough to
reorder before the last dose; how early is set under **Settings >
Notifications**.

## Medications taken as needed

Without a schedule there are no days to count. HealthLog notifies you when two
doses or fewer are left.

## Your own minimum

Two doses can be far too few, for a migraine medication for example. Under
**Supply**, choose **Edit** beside **Minimum stock** and enter how many doses
you want to have at home, from 1 to 1000. Leave the field empty for none.

With fewer doses left than that:

- the medication shows it on its card, in its overview and under **Supply**,
  until you have entered a new pack or corrected the count;
- you get one notification, on the channels you use for low stock, and no
  daily repeat.

Exactly your minimum is enough; only fewer doses count as low.

A new pack, or a count you correct upwards, starts over. If you are still
below your minimum after that, you get one notification for that refill too.
Correcting the count downwards, undoing a dose or restoring a backup does not
start over.

For a medication taken as needed, your minimum replaces the two doses. For one
on a schedule it is an addition to the days. If your minimum is reached first,
you get a second notification once the days run short, with the date to
reorder by. If the days run short first, that one notification is all. So
there are at most two per refill.

If you have switched the low-stock notification off, none is sent. The notice
on the medication stays.

A paused medication, one whose course has ended and one whose intake you do
not track show no notice.

Whoever manages your record for you, such as a parent for a child, can set
the minimum too.

## Creams and ointments

Choose **On the skin** as the route, and give the dose in applications if you
do not weigh it. An application takes nothing from the supply: the tube counts
as a pack, and HealthLog shows how many packs there are, not what is left in
them. Mark a tube used up when it is empty.

## For apps and other clients

`minimumStockDoses` on `POST /api/medications` and
`PUT /api/medications/{id}` sets it (null clears it, leaving it out changes
nothing). The medication reads carry it with `belowMinimumStock`, which says
whether to show the notice. See `docs/api/openapi.yaml`, feature key
`medication.minimum-stock`.
