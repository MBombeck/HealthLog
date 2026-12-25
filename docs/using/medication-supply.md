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
- you get one notification, on the channels you use for low stock. The next
  one comes only after you have restocked and run low again.

For a medication taken as needed, your minimum replaces the two doses. For one
on a schedule it is an addition: whichever comes first, the days or your
minimum, sends the one notification.

If you have switched the low-stock notification off, none is sent. The notice
on the medication stays.

A paused medication, one whose course has ended and one whose intake you do
not track show no notice.

Whoever manages your record for you, such as a parent for a child, can set
the minimum too.

## For apps and other clients

`minimumStockDoses` on `POST /api/medications` and
`PUT /api/medications/{id}` sets it (null clears it, leaving it out changes
nothing). The medication reads carry it with `belowMinimumStock`, which says
whether to show the notice. See `docs/api/openapi.yaml`, feature key
`medication.minimum-stock`.
