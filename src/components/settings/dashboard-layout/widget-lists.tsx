"use client";

import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";

import { isChartCapableWidget } from "@/components/dashboard/dashboard-gates";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { SettingRows } from "@/components/ui/setting-row";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/hooks/use-auth";
import { prefersReducedMotion } from "@/lib/charts/reduced-motion";
import {
  DASHBOARD_IOS_ONLY_WIDGET_IDS,
  DASHBOARD_WIDGET_IDS,
  IOS_PIN_ONLY_WIDGET_IDS,
  tileOn,
  type DashboardLayout,
  type DashboardWidgetCatalogueId,
  type DashboardWidgetId,
} from "@/lib/dashboard-layout";
import { TILE_CAPABLE_WIDGET_IDS } from "@/lib/dashboard/tile-widgets";
import { NATIVE_ONLY_WIDGET_LABEL_KEYS } from "@/lib/dashboard/widget-modules";
import { useTranslations } from "@/lib/i18n/context";
import { isSurfaceVisible } from "@/lib/modules/surface";

import { WIDGET_LABEL_KEYS } from "./layout-model";
import type { DashboardLayoutDraft } from "./use-dashboard-layout-draft";

const TILE_CAPABLE_WIDGET_ID_SET: ReadonlySet<string> = new Set(
  TILE_CAPABLE_WIDGET_IDS,
);

type WidgetRowData = {
  id: DashboardWidgetCatalogueId;
  visible: boolean;
  tileVisible?: boolean;
};

/** What a row's two switches need. */
interface RowSwitches {
  hasTile: boolean;
  hasChart: boolean;
  disabled: boolean;
  tileLabel: string;
  chartLabel: string;
  onToggleTile: (id: DashboardWidgetCatalogueId, value: boolean) => void;
  onToggleChart: (id: DashboardWidgetCatalogueId, value: boolean) => void;
}

/**
 * The widgets the web dashboard draws, in their order: one row each with the
 * name, a "Tile" switch where the widget paints a tile, a "Chart" switch
 * where it has a chart-row card, and the order by arrows or drag. The tiles
 * and the charts both follow this order, on the web and in the apps.
 */
export function WebWidgetList({
  layout,
  draft,
  dragHintId,
}: {
  layout: DashboardLayout;
  draft: DashboardLayoutDraft;
  dragHintId: string;
}) {
  const { t } = useTranslations();
  // A widget whose owning module is off draws nothing whatever its switches
  // say, so its row is hidden. Fail-open: only an explicit `false` hides one.
  const { user } = useAuth();
  const modules = user?.modules;
  const {
    unavailableIds,
    saveMutation,
    toggleTile,
    toggle,
    move,
    handleDragEnd,
  } = draft;
  // Pointer for mouse and touch, keyboard for Tab + Space + arrows. The
  // arrow buttons on every row stay the primary keyboard surface.
  const sensors = useSensors(
    useSensor(PointerSensor, {
      // A 6 px move before a drag starts, so the switches keep their clicks.
      activationConstraint: { distance: 6 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  // Only the ids the web dashboard draws. The native-only ids (the iPhone
  // app's own tiles, and the writable pin-only ids) have their own group
  // below; they stay untouched in the stored layout either way, because
  // Save sends `layout.widgets` whole.
  const iosPinOnly = new Set<string>(IOS_PIN_ONLY_WIDGET_IDS);
  const webWidgetIds = new Set<string>(
    DASHBOARD_WIDGET_IDS.filter((wid) => !iosPinOnly.has(wid)),
  );
  const sortedWidgets = [...layout.widgets]
    .filter((w): w is typeof w & { id: DashboardWidgetId } =>
      webWidgetIds.has(w.id),
    )
    .filter((w) => isSurfaceVisible(`widget:${w.id}`, modules))
    .filter((w) => !unavailableIds.has(w.id))
    .sort((a, b) => a.order - b.order);
  const sortedIds = sortedWidgets.map((w) => w.id);
  const disabled = saveMutation.isPending;
  return (
    <section data-slot="widget-list" className="min-w-0 space-y-3">
      <h3 className="text-muted-foreground text-xs font-medium">
        {t("dashboard.layoutWidgetsTitle")}
      </h3>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={handleDragEnd}
      >
        <SortableContext
          items={sortedIds}
          strategy={verticalListSortingStrategy}
        >
          <SettingRows>
            {sortedWidgets.map((widget, index, arr) => {
              const label = t(WIDGET_LABEL_KEYS[widget.id] ?? widget.id);
              return (
                <SortableWidgetRow
                  key={widget.id}
                  widget={widget}
                  index={index}
                  total={arr.length}
                  dragHintId={dragHintId}
                  label={label}
                  labels={{
                    moveUp: t("dashboard.moveUp"),
                    moveDown: t("dashboard.moveDown"),
                    dragHandle: t("dashboard.dragHandle"),
                  }}
                  switches={{
                    hasTile: TILE_CAPABLE_WIDGET_ID_SET.has(widget.id),
                    hasChart: isChartCapableWidget(widget.id),
                    disabled,
                    tileLabel: t("dashboard.layoutTileColumn"),
                    chartLabel: t("dashboard.layoutChartColumn"),
                    onToggleTile: toggleTile,
                    onToggleChart: toggle,
                  }}
                  onMove={move}
                />
              );
            })}
          </SettingRows>
        </SortableContext>
      </DndContext>
    </section>
  );
}

/**
 * Widgets the mobile app draws and this page does not (#581). The native
 * client materialises them into the same stored layout, so they get their
 * own labelled group: the same switches, no reordering, and only for ids the
 * layout holds.
 */
export function NativeWidgetList({
  layout,
  draft,
}: {
  layout: DashboardLayout;
  draft: DashboardLayoutDraft;
}) {
  const { t } = useTranslations();
  const { user } = useAuth();
  const modules = user?.modules;
  const { unavailableIds, saveMutation, toggleTile, toggle } = draft;
  const nativeOnlyIds = new Set<string>([
    ...IOS_PIN_ONLY_WIDGET_IDS,
    ...DASHBOARD_IOS_ONLY_WIDGET_IDS,
  ]);
  const nativeWidgets = layout.widgets
    .filter((w) => nativeOnlyIds.has(w.id))
    .filter((w) => isSurfaceVisible(`widget:${w.id}`, modules))
    .filter((w) => !unavailableIds.has(w.id))
    .sort((a, b) => a.order - b.order);
  if (nativeWidgets.length === 0) return null;
  const chartColumn = nativeWidgets.some((w) => isChartCapableWidget(w.id));
  return (
    <section data-slot="native-only-widgets" className="min-w-0 space-y-3">
      <h3 className="text-muted-foreground text-xs font-medium">
        {t("dashboard.layoutNativeOnlyTitle")}
      </h3>
      <SettingRows>
        {nativeWidgets.map((widget) => {
          const label = t(
            NATIVE_ONLY_WIDGET_LABEL_KEYS[widget.id] ?? widget.id,
          );
          return (
            <div
              key={widget.id}
              data-setting-row=""
              data-slot="native-widget-row"
              data-widget-id={widget.id}
              className="flex min-h-14 items-center gap-2 py-2"
            >
              <span className="min-w-0 flex-1 truncate text-sm" title={label}>
                {label}
              </span>
              <WidgetSwitches
                widget={widget}
                widgetLabel={label}
                chartColumn={chartColumn}
                switches={{
                  // The app draws each of these as a tile.
                  hasTile: true,
                  hasChart: isChartCapableWidget(widget.id),
                  disabled: saveMutation.isPending,
                  tileLabel: t("dashboard.layoutTileColumn"),
                  chartLabel: t("dashboard.layoutChartColumn"),
                  onToggleTile: toggleTile,
                  onToggleChart: toggle,
                }}
              />
            </div>
          );
        })}
      </SettingRows>
    </section>
  );
}

/**
 * The row's switches, each named beside it. A widget without a tile or
 * without a chart keeps that switch's place empty, so the switches stand in
 * two columns down the list at every width.
 */
function WidgetSwitches({
  widget,
  widgetLabel,
  switches,
  chartColumn = true,
  className,
}: {
  widget: WidgetRowData;
  widgetLabel: string;
  switches: RowSwitches;
  /** False where no row of the list has a chart: no empty column then. */
  chartColumn?: boolean;
  className?: string;
}) {
  const tile = switches.hasTile ? (
    <NamedSwitch
      id={`widget-${widget.id}-tile`}
      name={switches.tileLabel}
      ariaLabel={`${widgetLabel}: ${switches.tileLabel}`}
      checked={tileOn(widget)}
      disabled={switches.disabled}
      slot="widget-tile-switch"
      onCheckedChange={(v) => switches.onToggleTile(widget.id, v)}
    />
  ) : null;
  const chart = switches.hasChart ? (
    <NamedSwitch
      id={`widget-${widget.id}-chart`}
      name={switches.chartLabel}
      ariaLabel={`${widgetLabel}: ${switches.chartLabel}`}
      checked={widget.visible}
      disabled={switches.disabled}
      slot="widget-chart-switch"
      onCheckedChange={(v) => switches.onToggleChart(widget.id, v)}
    />
  ) : null;
  return (
    <div
      className={`grid items-center gap-4 ${chartColumn ? "grid-cols-[6.5rem_6.5rem]" : "grid-cols-[6.5rem]"} ${className ?? ""}`}
    >
      {tile ? (
        <div className="col-start-1">{tile}</div>
      ) : (
        <div aria-hidden="true" data-slot="widget-tile-switch-empty" />
      )}
      {chart ? (
        <div className="col-start-2">{chart}</div>
      ) : !chartColumn ? null : (
        <div aria-hidden="true" data-slot="widget-chart-switch-empty" />
      )}
    </div>
  );
}

/** One switch with its name beside it. */
function NamedSwitch({
  id,
  name,
  ariaLabel,
  checked,
  disabled,
  slot,
  onCheckedChange,
}: {
  id: string;
  name: string;
  ariaLabel: string;
  checked: boolean;
  disabled: boolean;
  slot: string;
  onCheckedChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onCheckedChange}
        aria-label={ariaLabel}
        disabled={disabled}
        data-slot={slot}
      />
      <Label
        htmlFor={id}
        className="text-muted-foreground text-xs font-normal"
        aria-hidden="true"
      >
        {name}
      </Label>
    </div>
  );
}

/**
 * Sortable row: the `useSortable` hook stays scoped to one row. The drag
 * handle is the only listener-bearing surface, so the switches and arrow
 * buttons keep their clicks; pointer activation waits for a 6 px move.
 *
 * Below `lg` the row has two lines: the handle, the name and the arrows on
 * the first, the two switches under the name on the second. From `lg` on
 * everything stands on one line.
 */
function SortableWidgetRow({
  widget,
  index,
  total,
  dragHintId,
  label,
  labels,
  switches,
  onMove,
}: {
  widget: WidgetRowData & { id: DashboardWidgetId };
  index: number;
  total: number;
  dragHintId: string;
  label: string;
  labels: { moveUp: string; moveDown: string; dragHandle: string };
  switches: RowSwitches;
  onMove: (id: DashboardWidgetId, delta: -1 | 1) => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: widget.id });

  // Honour `prefers-reduced-motion`: dragged rows snap to place.
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition: prefersReducedMotion() ? "none" : transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-setting-row=""
      data-slot="widget-row"
      data-widget-id={widget.id}
      data-dragging={isDragging ? "true" : undefined}
      className={`bg-card flex min-h-14 flex-wrap items-center gap-x-2 gap-y-1 py-2 lg:flex-nowrap ${
        isDragging ? "ring-primary relative z-10 shadow-lg ring-2" : ""
      }`}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        aria-label={`${labels.dragHandle}: ${label}`}
        // After `{...attributes}`, so the shared hint wins over dnd-kit's own.
        aria-describedby={dragHintId}
        title={labels.dragHandle}
        disabled={switches.disabled}
        data-slot="widget-drag-handle"
        // A 44 px hit target through `::before`, the grip itself 28 px.
        className="text-muted-foreground hover:text-foreground focus-visible:ring-ring focus-visible:ring-offset-background relative -m-1 inline-flex h-7 w-7 cursor-grab touch-none items-center justify-center rounded transition-colors before:absolute before:inset-[-8px] before:content-[''] focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
      >
        <GripVertical className="h-4 w-4" />
      </button>
      <span className="min-w-0 flex-1 truncate text-sm" title={label}>
        {label}
      </span>
      <WidgetSwitches
        widget={widget}
        widgetLabel={label}
        switches={switches}
        // Below `lg`: its own line, under the name (handle 28 px + gap).
        className="order-last basis-full pl-8 lg:order-none lg:basis-auto lg:pl-0"
      />
      <div className="flex">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => onMove(widget.id, -1)}
          disabled={index === 0 || switches.disabled}
          aria-label={`${label}: ${labels.moveUp}`}
        >
          <ArrowUp className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => onMove(widget.id, 1)}
          disabled={index === total - 1 || switches.disabled}
          aria-label={`${label}: ${labels.moveDown}`}
        >
          <ArrowDown className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
