/**
 * Journeys written by hand, each once answered wrongly: a weekly dose counted
 * from the last one beside another plan of the same medication.
 */
import type { Journey, Plan, Step } from "./journey";

const weekly: Plan = { kind: "rolling", days: 7, time: "09:00" };
const day = (n: number, time: string) =>
  `2026-07-${String(n).padStart(2, "0")}T${time}`;
const until = (n: number, time: string): Step => ({
  do: "until",
  at: day(n, time),
});
const take: Step = { do: "card", act: "take" };
/** The phone records a take now and names no dose. */
const unnamed: Step = { do: "bulk", act: "take", back: 0, named: false };

/** For the dose nearest to now. */
const named: Step = { do: "log", back: 0, as: "named" };

const beside = (
  other: Plan,
  steps: Step[],
  ends: Journey["ends"],
  autoTake = false,
): Journey => ({
  start: "2026-06-30T22:30:00Z",
  tz: "Europe/Berlin",
  plan: { kind: "pair", plans: [weekly, other] },
  autoTake,
  steps,
  ends,
});
const at21: Plan = { kind: "daily", times: ["21:00"] };
const at6: Plan = { kind: "daily", times: ["06:00"] };
const evenings = (to: number): Step[] => [
  until(1, "09:05"),
  take,
  ...Array.from({ length: to }, (_, i) => [until(i + 1, "21:05"), take]).flat(),
];

export const KNOWN: Record<string, Journey> = {
  "the evening dose ninety minutes late": beside(
    at21,
    [...evenings(6), until(7, "22:30"), unnamed, until(8, "09:10")],
    {
      open: [day(8, "09:00")],
      taken: [day(7, "21:00")],
    },
  ),
  "the evening dose after midnight": beside(
    at21,
    [...evenings(6), until(8, "00:20"), unnamed, until(8, "09:10")],
    { open: [day(8, "09:00")], taken: [day(7, "21:00")] },
  ),
  "a take in the afternoon before both": beside(
    at21,
    [...evenings(6), until(7, "14:00"), unnamed, until(8, "09:10")],
    { open: [day(8, "09:00")] },
  ),
  "the morning dose late, then the overdue one of the other plan": {
    ...beside(
      { kind: "daily", times: ["08:00", "20:00"] },
      [
        ...[1, 2, 3, 4, 5, 6, 7, 8].flatMap((d) =>
          ["08:05", ...([1, 4].includes(d) ? ["13:05"] : []), "20:05"].flatMap(
            (time) => [until(d, time), named],
          ),
        ),
        until(9, "09:35"),
        named,
        until(9, "14:35"),
        take,
        until(9, "15:35"),
        { do: "tick" },
      ],
      { taken: [day(9, "08:00")], notOpen: [day(9, "08:00")] },
    ),
    plan: {
      kind: "pair",
      plans: [
        { kind: "rolling", days: 3, time: "13:00" },
        { kind: "daily", times: ["08:00", "20:00"] },
      ],
    },
  },
  "a take the evening before, the morning dose nearer": beside(
    at6,
    [
      ...[1, 2, 3, 4, 5, 6, 7].flatMap((d) =>
        d === 1
          ? [until(1, "06:05"), take, until(1, "09:05"), take]
          : [until(d, "06:05"), take],
      ),
      until(7, "22:00"),
      unnamed,
      until(8, "09:10"),
    ],
    { open: [day(8, "09:00")] },
  ),
  "a pause the weekly dose came due in": beside(
    at21,
    [
      ...evenings(5),
      until(6, "12:00"),
      { do: "pause" },
      until(9, "12:00"),
      { do: "resume" },
      until(9, "12:10"),
    ],
    { open: [day(8, "09:00")] },
  ),
  "automatic taking after a pause, two plans counted from the last dose":
    beside(
      { kind: "rolling", days: 3, time: "18:00" },
      [
        ...[day(1, "09:05"), day(1, "18:05"), day(4, "18:05")].flatMap(
          (at): Step[] => [{ do: "until", at }, { do: "autoTake" }],
        ),
        until(7, "12:00"),
        { do: "pause" },
        until(10, "12:00"),
        { do: "resume" },
        ...[day(10, "18:05"), day(13, "18:05"), day(15, "09:05")].flatMap(
          (at): Step[] => [{ do: "until", at }, { do: "autoTake" }],
        ),
      ],
      {
        taken: [day(10, "18:00"), day(13, "18:00"), day(15, "09:00")],
      },
      true,
    ),
};
