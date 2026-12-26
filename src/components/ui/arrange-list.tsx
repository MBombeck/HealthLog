"use client";

import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { SettingRows } from "@/components/ui/setting-row";
import { Switch } from "@/components/ui/switch";
import { prefersReducedMotion } from "@/lib/charts/reduced-motion";
import { useTranslations } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";

/**
 * `<ArrangeList>` — the one list a person puts in order.
 *
 * Every editor that orders rows (the start page's widgets and score rings,
 * the Insights overview and its navigation chips, the source ladders, the
 * module lists, the medication order and its categories) draws its rows
 * here, in the start page's
 * shape: a grip to drag, the name, the row's own controls, and up and down
 * arrows as the second, visible way to move. Showing or hiding a row is an
 * {@link ArrangeSwitch} among those controls, never an eye. The rows stand in
 * `SettingRows`, separated by hairlines, not boxed one by one.
 *
 * A move by arrow and a move by drag both arrive as one call, `onReorder`
 * with the moved row's id and the id of the row whose place it takes, so a
 * host keeps one reorder path. The list holds no state: what is saved, and
 * when, is the host's (`ArrangeActions` carries Save, Cancel and Reset).
 *
 * Guard: `arrange-list-guard.test.ts` keeps `@dnd-kit` inside this file.
 */

export interface ArrangeItem {
  id: string;
  /** The row's name. */
  label: string;
  /** A muted second line under the name. */
  caption?: string;
  /**
   * The row's own controls: at the right edge after the arrows, or with
   * `wrapTrailing` between the name and the arrows (a line of their own
   * below `lg`).
   */
  trailing?: ReactNode;
  /** Fades the row (a section whose module is off). */
  dimmed?: boolean;
  /** `data-*` attributes for the row element. */
  data?: Record<`data-${string}`, string | undefined>;
}

interface ArrangeListProps {
  items: readonly ArrangeItem[];
  /** Move `fromId` to the place of `toId`. */
  onReorder: (fromId: string, toId: string) => void;
  disabled?: boolean;
  /** Rows after the movable ones, in the same shape, without grip or arrows. */
  fixed?: readonly ArrangeItem[];
  /**
   * Below `lg`, put the row's controls on a line of their own under the
   * name (a row with two named switches).
   */
  wrapTrailing?: boolean;
  /**
   * A list inside a group of the card (a source ladder under its metric):
   * the rows stand under the group's name and the lines stop there too,
   * instead of running from card edge to card edge.
   */
  nested?: boolean;
  rowSlot?: string;
  handleSlot?: string;
  className?: string;
  "data-slot"?: string;
}

export function ArrangeList({
  items,
  onReorder,
  disabled = false,
  fixed,
  wrapTrailing = false,
  nested = false,
  rowSlot = "arrange-row",
  handleSlot = "arrange-handle",
  className,
  "data-slot": slot = "arrange-list",
}: ArrangeListProps) {
  const { t } = useTranslations();
  const hintId = useId();
  // Pointer for mouse and touch, keyboard for Tab + Space + arrow keys. A
  // 6 px move before a drag starts, so the row's controls keep their clicks.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  const ids = items.map((item) => item.id);
  const labels = {
    moveUp: t("dashboard.moveUp"),
    moveDown: t("dashboard.moveDown"),
    dragHandle: t("dashboard.dragHandle"),
  };

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    onReorder(String(active.id), String(over.id));
  }

  function move(id: string, delta: -1 | 1) {
    const target = ids[ids.indexOf(id) + delta];
    if (target !== undefined) onReorder(id, target);
  }

  return (
    // `relative` anchors the sr-only hint: `sr-only` is absolutely
    // positioned, and without a positioned ancestor its 1 px box lands below
    // the list in document coordinates and makes the document itself
    // scrollable (ui-standards.md §9, one scroll floor).
    <div data-slot={slot} className={cn("relative min-w-0", className)}>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={handleDragEnd}
      >
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          <SettingRows
            className={
              nested
                ? "mx-0 pl-6 md:mx-0 [&_[data-setting-row]]:px-0 md:[&_[data-setting-row]]:px-0"
                : undefined
            }
          >
            {items.map((item, index) => (
              <SortableArrangeRow
                key={item.id}
                item={item}
                first={index === 0}
                last={index === items.length - 1}
                disabled={disabled}
                wrapTrailing={wrapTrailing}
                hintId={hintId}
                labels={labels}
                rowSlot={rowSlot}
                handleSlot={handleSlot}
                onMove={move}
              />
            ))}
            {fixed?.map((item) => (
              <div
                key={item.id}
                {...item.data}
                data-setting-row=""
                data-slot={rowSlot}
                className={rowClass(item, wrapTrailing)}
              >
                {/* The grip's place, so the names stand in one column. */}
                <span aria-hidden="true" className="-m-1 h-7 w-7 shrink-0" />
                <RowName item={item} />
                {wrapTrailing && <RowTrailing item={item} wrap />}
                <span aria-hidden="true" className="flex">
                  <span className="size-(--control-h) pointer-coarse:size-11" />
                  <span className="size-(--control-h) pointer-coarse:size-11" />
                </span>
                {!wrapTrailing && <RowTrailing item={item} wrap={false} />}
              </div>
            ))}
          </SettingRows>
        </SortableContext>
      </DndContext>
      {items.length > 0 && (
        <p id={hintId} className="sr-only">
          {t("dashboard.dragHandleHint")}
        </p>
      )}
    </div>
  );
}

function rowClass(item: ArrangeItem, wrap: boolean) {
  return cn(
    "bg-card flex min-h-14 items-center gap-x-2 gap-y-1 py-2",
    wrap && "flex-wrap lg:flex-nowrap",
    item.dimmed && "opacity-60",
  );
}

function RowName({ item }: { item: ArrangeItem }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      {/* Two lines before an ellipsis: beside a switch and two arrows a
          phone leaves the name little room, and one line cut most names. */}
      <span
        className="line-clamp-2 text-sm break-words hyphens-auto"
        title={item.label}
      >
        {item.label}
      </span>
      {item.caption ? (
        <span className="text-muted-foreground truncate text-xs">
          {item.caption}
        </span>
      ) : null}
    </span>
  );
}

function RowTrailing({ item, wrap }: { item: ArrangeItem; wrap: boolean }) {
  if (!item.trailing) return null;
  return (
    <div
      className={cn(
        "flex items-center",
        // Below `lg`: its own line, under the name (grip 28 px + gap).
        wrap &&
          "order-last basis-full pl-8 lg:order-none lg:basis-auto lg:pl-0",
      )}
    >
      {item.trailing}
    </div>
  );
}

function SortableArrangeRow({
  item,
  first,
  last,
  disabled,
  wrapTrailing,
  hintId,
  labels,
  rowSlot,
  handleSlot,
  onMove,
}: {
  item: ArrangeItem;
  first: boolean;
  last: boolean;
  disabled: boolean;
  wrapTrailing: boolean;
  hintId: string;
  labels: { moveUp: string; moveDown: string; dragHandle: string };
  rowSlot: string;
  handleSlot: string;
  onMove: (id: string, delta: -1 | 1) => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.id });
  const up = useRef<HTMLButtonElement>(null);
  const down = useRef<HTMLButtonElement>(null);
  const pressed = useRef<HTMLButtonElement | null>(null);
  // A row that arrives at an end loses the arrow that took it there, and a
  // disabled button holds no focus. The other arrow takes it, so the keyboard
  // stays on the row.
  useLayoutEffect(() => {
    const arrow = pressed.current;
    const active = document.activeElement;
    if (!arrow?.disabled || (active !== arrow && active !== document.body))
      return;
    (arrow === up.current ? down : up).current?.focus();
  }, [first, last]);
  // Honour `prefers-reduced-motion`: dragged rows snap to place.
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition: prefersReducedMotion() ? "none" : transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...item.data}
      data-setting-row=""
      data-slot={rowSlot}
      data-dragging={isDragging ? "true" : undefined}
      className={cn(
        rowClass(item, wrapTrailing),
        isDragging && "ring-primary relative z-10 shadow-lg ring-2",
      )}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        aria-label={`${labels.dragHandle}: ${item.label}`}
        // After `{...attributes}`, so the shared hint wins over dnd-kit's own.
        aria-describedby={hintId}
        title={labels.dragHandle}
        disabled={disabled}
        data-slot={handleSlot}
        // A 44 px hit target through `::before`, the grip itself 28 px.
        className="text-muted-foreground hover:text-foreground focus-visible:ring-ring focus-visible:ring-offset-background relative -m-1 inline-flex h-7 w-7 shrink-0 cursor-grab touch-none items-center justify-center rounded transition-colors before:absolute before:inset-[-8px] before:content-[''] focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
      >
        <GripVertical className="h-4 w-4" />
      </button>
      <RowName item={item} />
      {wrapTrailing && <RowTrailing item={item} wrap />}
      <div className="flex">
        <Button
          ref={up}
          type="button"
          variant="ghost"
          size="icon"
          onClick={(event) => {
            pressed.current = event.currentTarget;
            onMove(item.id, -1);
          }}
          disabled={first || disabled}
          aria-label={`${item.label}: ${labels.moveUp}`}
          data-slot="arrange-up"
        >
          <ArrowUp className="h-4 w-4" />
        </Button>
        <Button
          ref={down}
          type="button"
          variant="ghost"
          size="icon"
          onClick={(event) => {
            pressed.current = event.currentTarget;
            onMove(item.id, 1);
          }}
          disabled={last || disabled}
          aria-label={`${item.label}: ${labels.moveDown}`}
          data-slot="arrange-down"
        >
          <ArrowDown className="h-4 w-4" />
        </Button>
      </div>
      {/* A single switch stands at the row's right edge, where every
          settings row keeps its switch. */}
      {!wrapTrailing && <RowTrailing item={item} wrap={false} />}
    </div>
  );
}

/**
 * The switch that shows or hides a row. With a `name` (a row with two
 * switches) the name stands beside it; without one the row's own name is
 * the switch's name.
 */
export function ArrangeSwitch({
  id,
  name,
  ariaLabel,
  checked,
  disabled = false,
  slot,
  onCheckedChange,
}: {
  id?: string;
  name?: string;
  ariaLabel: string;
  checked: boolean;
  disabled?: boolean;
  slot?: string;
  onCheckedChange: (value: boolean) => void;
}) {
  const fallbackId = useId();
  const switchId = id ?? fallbackId;
  const control = (
    <Switch
      id={switchId}
      checked={checked}
      onCheckedChange={onCheckedChange}
      aria-label={ariaLabel}
      disabled={disabled}
      data-slot={slot}
    />
  );
  if (!name) return control;
  return (
    <div className="flex items-center gap-2">
      {control}
      <Label
        htmlFor={switchId}
        className="text-muted-foreground text-xs font-normal"
        aria-hidden="true"
      >
        {name}
      </Label>
    </div>
  );
}
