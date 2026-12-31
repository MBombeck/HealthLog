import { numberLinePositions } from "./day-values-model";

/** A value's place in its usual range, under the value on a day's tile. */
export function NumberLine({
  value,
  band,
}: {
  value: number;
  band: { lo: number; hi: number };
}) {
  const pos = numberLinePositions(value, band);
  return (
    <div
      className="relative mt-1.5 h-2.5"
      aria-hidden="true"
      data-slot="day-number-line"
    >
      <span className="bg-border absolute inset-x-0 top-1 h-0.5 rounded-full" />
      <span
        className="bg-muted-foreground/45 absolute top-[3px] h-1 rounded-full"
        style={{
          left: `${pos.lo}%`,
          width: `${Math.max(pos.hi - pos.lo, 1)}%`,
        }}
      />
      <span
        className="bg-foreground ring-card absolute top-px -ml-1 size-2 rounded-full ring-2"
        style={{ left: `${pos.point}%` }}
      />
    </div>
  );
}
