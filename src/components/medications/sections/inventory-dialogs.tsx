"use client";

/**
 * The supply tab's write dialogs: register a container, correct one, and edit
 * the medication-level packaging the register flow prefills from.
 *
 * They sit beside the list rather than inside it because they are the other
 * half of the tab: the list answers "what do I hold", these answer "change
 * it". Sharing one file made a single client component out of two concerns
 * that only meet at the row shape, and the shape now lives in
 * `./inventory-shared`.
 *
 * Both dates a container carries are entered — and stored — as a calendar day
 * at the browser's local midnight, so the conversions live here too, next to
 * the fields that produce them.
 */

import { SwitchRow } from "@/components/ui/switch-row";
import { useId, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { showErrorToast } from "@/lib/errors/error-toast";
import { Loader2 } from "lucide-react";

import { FieldGroup } from "@/components/ui/field-group";
import { Button } from "@/components/ui/button";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useDisplayTimezone, useTranslations } from "@/lib/i18n/context";
import { apiPatch, apiPut } from "@/lib/api/api-fetch";
import { useIdempotentPost } from "@/lib/api/use-idempotent-post";
import { queryKeys } from "@/lib/query-keys";
import {
  floorWhole,
  formatUnitsPerDose,
  parseUnitsPerDoseInput,
} from "@/lib/medications/units-per-dose";
import { startsInUseClock } from "@/lib/medications/inventory/clock-container-types";
import {
  CONTAINER_TYPES,
  invalidateSupplyQueries,
  type ContainerType,
  type InventoryItem,
} from "./inventory-shared";
import { Segmented } from "@/components/ui/segmented";
import { isCalendarDateKey } from "@/lib/tz/date-only";
import { userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";

/**
 * Both dates the row carries are entered — and were always stored — as a
 * calendar day at midnight in the profile's zone. Reading them back in the
 * same zone is what makes the value the user typed the value they see;
 * pinning to UTC would slide the day for anyone east of Greenwich.
 */
export function toLocalDayInput(
  iso: string | null | undefined,
  timeZone: string,
): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return userDayKey(d, timeZone);
}

/** The inverse: a `yyyy-MM-dd` day back to the instant the API stores. */
export function fromLocalDayInput(
  day: string,
  timeZone: string,
): string | null {
  return isCalendarDateKey(day)
    ? startOfLocalDayKey(day, timeZone).toISOString()
    : null;
}

/** Default container kind for the register flow, from the delivery form. */
export function defaultContainerType(
  deliveryForm: string | undefined,
): ContainerType {
  if (deliveryForm === "INJECTION") return "PEN";
  if (deliveryForm === "ORAL") return "BLISTER";
  return "OTHER";
}

/** A cream comes in a pack; "Other" is for a container beside the named ones. */
export function containerTypeKey(
  type: ContainerType,
  unmeasured: boolean,
): string {
  return unmeasured && type === "OTHER"
    ? "medications.detail.bestand.containerPack"
    : `medications.detail.bestand.containerType.${type}`;
}

/** How much a new pack holds, in units or, for a multi-unit dose, in doses. */
function PackQuantityField({
  quantity,
  onQuantity,
  mode,
  onMode,
  unitsPerDose,
}: {
  quantity: string;
  onQuantity: (next: string) => void;
  mode: "units" | "doses";
  onMode: (next: "units" | "doses") => void;
  unitsPerDose: number;
}) {
  const { t } = useTranslations();
  const parsed = Number(quantity);
  const units = parsed * unitsPerDose;
  return (
    <FieldGroup
      htmlFor="inventory-add-quantity"
      label={t("medications.detail.bestand.addQuantityLabel")}
    >
      {unitsPerDose > 1 && (
        <Segmented
          mode="toggle"
          options={[
            {
              value: "doses",
              label: t("medications.detail.bestand.quantityModeDoses"),
            },
            {
              value: "units",
              label: t("medications.detail.bestand.quantityModeUnits"),
            },
          ]}
          value={mode}
          onChange={onMode}
          label={t("medications.detail.bestand.addQuantityLabel")}
          slot="inventory-quantity-mode"
        />
      )}
      <Input
        id="inventory-add-quantity"
        type="number"
        inputMode="numeric"
        min={1}
        max={mode === "doses" ? Math.floor(1000 / unitsPerDose) : 1000}
        step={1}
        required
        autoComplete="off"
        value={quantity}
        onChange={(e) => onQuantity(e.target.value)}
        aria-describedby="inventory-add-quantity-helper"
      />
      {unitsPerDose > 1 && Number.isInteger(parsed) && parsed >= 1 && (
        <p
          className="text-muted-foreground text-xs"
          data-slot="inventory-quantity-conversion"
        >
          {mode === "doses"
            ? t("medications.detail.bestand.quantityInUnits", { units })
            : // A unit count below one dose must not read "≈ 0 doses" —
              // it is simply less than one dose.
              floorWhole(parsed / unitsPerDose) === 0
              ? t("medications.detail.bestand.quantityUnderOneDose")
              : t("medications.detail.bestand.quantityInDoses", {
                  doses: floorWhole(parsed / unitsPerDose),
                })}
        </p>
      )}
      <p
        id="inventory-add-quantity-helper"
        className="text-muted-foreground text-xs"
      >
        {t("medications.detail.bestand.addQuantityHelper")}
      </p>
    </FieldGroup>
  );
}

/**
 * Register a new pack / container. Quantity (units), container type and
 * optional printed expiry → Dialog per ui-guidelines §2.3. The quantity
 * prefills from the medication's `dosesPerUnit` so the common case is
 * one tap. For multi-unit doses (`unitsPerDose > 1`) a segmented
 * Dosen | Einheiten control converts live — the POST always carries
 * units. A dose in applications asks for no quantity: nobody counts it.
 */
export function AddInventoryDialog({
  medicationId,
  defaultUnitsTotal,
  unitsPerDose,
  initialContainerType,
  unmeasured = false,
  onClose,
}: {
  medicationId: string;
  defaultUnitsTotal: number | null;
  unitsPerDose: number;
  initialContainerType: ContainerType;
  unmeasured?: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslations();
  const timeZone = useDisplayTimezone();
  const queryClient = useQueryClient();
  const post = useIdempotentPost();
  const [quantity, setQuantity] = useState(
    defaultUnitsTotal && defaultUnitsTotal >= 1 && defaultUnitsTotal <= 1000
      ? String(defaultUnitsTotal)
      : "",
  );
  // The unit the typed quantity is read in. Only surfaced when a dose
  // spans several units; the stored value is ALWAYS units.
  const [quantityMode, setQuantityMode] = useState<"units" | "doses">("units");
  const [containerType, setContainerType] =
    useState<ContainerType>(initialContainerType);
  const [expiry, setExpiry] = useState("");
  // Carton labelling. The maker is asked for every container: a refill
  // from a different maker is worth telling apart on any pack. The printed
  // strength stays a PEN question, where the dose per click depends on it.
  const [manufacturer, setManufacturer] = useState("");
  const [doseStrength, setDoseStrength] = useState("");
  const [busy, setBusy] = useState(false);
  const formId = useId();

  const parsed = Number(quantity);
  const effectiveMode = unitsPerDose > 1 ? quantityMode : "units";
  const units = effectiveMode === "doses" ? parsed * unitsPerDose : parsed;
  const quantityValid =
    unmeasured ||
    (Number.isInteger(parsed) && parsed >= 1 && units >= 1 && units <= 1000);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!quantityValid || busy) return;
    setBusy(true);
    try {
      await post(`/api/medications/${medicationId}/inventory`, {
        // The wire field carries UNITS (v1.16.10 symmetric naming).
        ...(!unmeasured && { unitsTotal: units }),
        containerType,
        printedExpiry: fromLocalDayInput(expiry, timeZone),
        // A field left blank stores absence, not an empty string.
        manufacturer: manufacturer.trim() || null,
        doseStrength:
          containerType === "PEN" ? doseStrength.trim() || null : null,
      });
      await invalidateSupplyQueries(queryClient, medicationId);
      toast.success(t("medications.detail.bestand.addSuccess"));
      onClose();
    } catch (failure) {
      showErrorToast(t("medications.detail.bestand.addFailed"), {
        cause: failure,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <ResponsiveSheet
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("medications.detail.bestand.addTitle")}
      description={
        unmeasured ? undefined : t("medications.detail.bestand.addDescription")
      }
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={!quantityValid || busy}
            aria-busy={busy || undefined}
          >
            {busy && (
              <Loader2
                aria-hidden="true"
                className="h-4 w-4 animate-spin motion-reduce:animate-none"
              />
            )}
            {t("medications.detail.bestand.addSubmit")}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-4">
        <FieldGroup
          htmlFor="inventory-add-container-type"
          label={t("medications.detail.bestand.containerTypeLabel")}
        >
          <Select
            value={containerType}
            onValueChange={(v) => setContainerType(v as ContainerType)}
          >
            <SelectTrigger
              id="inventory-add-container-type"
              className="w-full"
              data-slot="inventory-container-type"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CONTAINER_TYPES.map((ct) => (
                <SelectItem key={ct} value={ct}>
                  {t(containerTypeKey(ct, unmeasured))}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FieldGroup>
        {!unmeasured && (
          <PackQuantityField
            quantity={quantity}
            onQuantity={setQuantity}
            mode={effectiveMode}
            onMode={setQuantityMode}
            unitsPerDose={unitsPerDose}
          />
        )}
        <FieldGroup
          htmlFor="inventory-add-expiry"
          label={t("medications.detail.bestand.addExpiryLabel")}
        >
          <DateField
            id="inventory-add-expiry"
            value={expiry}
            onChange={setExpiry}
          />
        </FieldGroup>
        <FieldGroup
          htmlFor="inventory-add-manufacturer"
          label={t("medications.detail.bestand.addManufacturerLabel")}
        >
          <Input
            id="inventory-add-manufacturer"
            value={manufacturer}
            maxLength={120}
            autoComplete="off"
            onChange={(e) => setManufacturer(e.target.value)}
          />
        </FieldGroup>
        {containerType === "PEN" && (
          <FieldGroup
            htmlFor="inventory-add-dose-strength"
            label={t("medications.detail.bestand.addDoseStrengthLabel")}
          >
            <Input
              id="inventory-add-dose-strength"
              value={doseStrength}
              maxLength={60}
              onChange={(e) => setDoseStrength(e.target.value)}
            />
            <p className="text-muted-foreground text-sm">
              {t("medications.detail.bestand.addDoseStrengthHint")}
            </p>
          </FieldGroup>
        )}
      </form>
    </ResponsiveSheet>
  );
}

/** What is left in a pack, in units, with its capacity below. */
function RemainingUnitsField({
  item,
  value,
  onChange,
}: {
  item: InventoryItem;
  value: string;
  onChange: (next: string) => void;
}) {
  const { t } = useTranslations();
  return (
    <FieldGroup
      htmlFor="inventory-adjust-remaining"
      label={t("medications.detail.bestand.adjustQuantityLabel")}
    >
      <Input
        id="inventory-adjust-remaining"
        type="number"
        inputMode="decimal"
        min={0}
        max={item.unitsTotal ?? undefined}
        step="any"
        required={item.unitsRemaining != null}
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={
          item.unitsTotal != null ? "inventory-adjust-helper" : undefined
        }
      />
      {item.unitsTotal != null && (
        <p
          id="inventory-adjust-helper"
          className="text-muted-foreground text-xs"
        >
          {t("medications.detail.bestand.adjustHelper", {
            total: item.unitsTotal,
          })}
        </p>
      )}
    </FieldGroup>
  );
}

/**
 * Correct one container: the remaining-unit count (covers both "I
 * miscounted" and a manual withdrawal), the carton-printed expiry, and
 * the date it was opened. The server clamps the count to the item's
 * capacity and re-derives the state from the two dates; 0 units marks
 * the item used up.
 *
 * Both dates are editable because both decide the state — and the
 * opening date in particular is written by the intake consumption hook
 * without the user ever typing it, so an auto-open on a back-dated dose
 * needs a way back. Each field is sent only when it actually changed,
 * so saving a unit correction never rewrites a date the user did not
 * touch.
 */
export function AdjustInventoryDialog({
  medicationId,
  item,
  unmeasured = false,
  onClose,
}: {
  medicationId: string;
  item: InventoryItem;
  /** A dose in applications: the pack is used up or not, nothing between. */
  unmeasured?: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslations();
  const timeZone = useDisplayTimezone();
  const queryClient = useQueryClient();
  // v1.18.3 (iOS#31) — an unknown remaining count (null) pre-fills empty,
  // not the literal "null"; the operator types the corrected figure.
  const initialValue =
    item.unitsRemaining == null ? "" : String(item.unitsRemaining);
  const [value, setValue] = useState(initialValue);
  const initialExpiry = toLocalDayInput(item.printedExpiry, timeZone);
  const initialOpened = toLocalDayInput(item.firstUseAt, timeZone);
  const [expiry, setExpiry] = useState(initialExpiry);
  const [opened, setOpened] = useState(initialOpened);
  const initialManufacturer = item.manufacturer ?? "";
  const [manufacturer, setManufacturer] = useState(initialManufacturer);
  const wasUsedUp = item.state === "USED_UP";
  const [usedUp, setUsedUp] = useState(wasUsedUp);
  const [busy, setBusy] = useState(false);
  const formId = useId();

  const parsed = Number(value);
  // v1.16.12 — fractional remaining allowed (a ½-tablet dose leaves 29.5).
  // v1.18.3 — when capacity is unknown (null) the only ceiling is finiteness.
  // An unknown count left empty stays unknown and holds nothing else back.
  const valid =
    unmeasured ||
    value === initialValue ||
    (value.trim() !== "" &&
      Number.isFinite(parsed) &&
      parsed >= 0 &&
      (item.unitsTotal == null || parsed <= item.unitsTotal));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    try {
      await apiPatch(`/api/medications/${medicationId}/inventory/${item.id}`, {
        // The wire field carries UNITS (v1.16.10 symmetric naming). A pack
        // that is not used up after all is a full one again: how much is in
        // it was never known.
        ...(!unmeasured
          ? value !== initialValue && { unitsRemaining: parsed }
          : usedUp !== wasUsedUp &&
            (usedUp
              ? { markAsUsedUp: true }
              : { unitsRemaining: item.unitsTotal ?? 1 })),
        // Absent means untouched on the server, so only changed fields
        // ride along. A cleared field sends null, which is a deliberate
        // "there is no such date" — not the same as leaving it alone.
        ...(expiry !== initialExpiry && {
          printedExpiry: fromLocalDayInput(expiry, timeZone),
        }),
        ...(opened !== initialOpened && {
          markAsFirstUseAt: fromLocalDayInput(opened, timeZone),
        }),
        ...(manufacturer.trim() !== initialManufacturer.trim() && {
          manufacturer: manufacturer.trim() || null,
        }),
      });
      await invalidateSupplyQueries(queryClient, medicationId);
      toast.success(t("medications.detail.bestand.adjustSuccess"));
      onClose();
    } catch (failure) {
      showErrorToast(t("medications.detail.bestand.adjustFailed"), {
        cause: failure,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <ResponsiveSheet
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("medications.detail.bestand.adjustTitle")}
      note={
        unmeasured
          ? undefined
          : t("medications.detail.bestand.adjustDescription")
      }
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={!valid || busy}
            aria-busy={busy || undefined}
          >
            {busy && (
              <Loader2
                aria-hidden="true"
                className="h-4 w-4 animate-spin motion-reduce:animate-none"
              />
            )}
            {t("medications.detail.bestand.adjustSubmit")}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-4">
        {unmeasured ? (
          <SwitchRow
            label={t("medications.detail.bestand.state.USED_UP")}
            checked={usedUp}
            onCheckedChange={setUsedUp}
          />
        ) : (
          <RemainingUnitsField item={item} value={value} onChange={setValue} />
        )}
        <FieldGroup
          htmlFor="inventory-edit-expiry"
          label={t("medications.detail.bestand.editExpiryLabel")}
        >
          <DateField
            id="inventory-edit-expiry"
            value={expiry}
            onChange={setExpiry}
            aria-describedby="inventory-edit-expiry-helper"
            data-testid="inventory-edit-expiry"
          />
          <p
            id="inventory-edit-expiry-helper"
            className="text-muted-foreground text-xs"
          >
            {t("medications.detail.bestand.editExpiryHelper")}
          </p>
        </FieldGroup>
        <FieldGroup
          htmlFor="inventory-edit-opened"
          label={t("medications.detail.bestand.editOpenedLabel")}
        >
          <DateField
            id="inventory-edit-opened"
            value={opened}
            onChange={setOpened}
            aria-describedby="inventory-edit-opened-helper"
            data-testid="inventory-edit-opened"
          />
          <p
            id="inventory-edit-opened-helper"
            className="text-muted-foreground text-xs"
          >
            {startsInUseClock(item.containerType)
              ? t("medications.detail.bestand.editOpenedHelperClock")
              : t("medications.detail.bestand.editOpenedHelper")}
          </p>
        </FieldGroup>
        <FieldGroup
          htmlFor="inventory-edit-manufacturer"
          label={t("medications.detail.bestand.addManufacturerLabel")}
        >
          <Input
            id="inventory-edit-manufacturer"
            value={manufacturer}
            maxLength={120}
            autoComplete="off"
            onChange={(e) => setManufacturer(e.target.value)}
          />
        </FieldGroup>
      </form>
    </ResponsiveSheet>
  );
}

/**
 * Edit the medication-level packaging economics from the supply tab:
 * units one dose consumes, and the default container size the register
 * flow prefills. Both PUT sparsely onto the medication — the wizard's
 * dose step stays the source on create; this is the correction surface
 * for a manufacturer switch (same medication, different blister size).
 */
export function PackagingDialog({
  medicationId,
  unitsPerDose,
  dosesPerUnit,
  onClose,
}: {
  medicationId: string;
  unitsPerDose: number;
  dosesPerUnit: number | null;
  onClose: () => void;
}) {
  const { t, locale } = useTranslations();
  const queryClient = useQueryClient();
  // #1034 — opens on the value as the reader writes it ("1,5" in German)
  // and reads back through the same parser as the wizard's Other field.
  const [perDoseValue, setPerDoseValue] = useState(() =>
    formatUnitsPerDose(unitsPerDose, locale),
  );
  const [packValue, setPackValue] = useState(
    dosesPerUnit === null ? "" : String(dosesPerUnit),
  );
  const [busy, setBusy] = useState(false);
  const formId = useId();

  const parsedPerDose = parseUnitsPerDoseInput(perDoseValue);
  const perDoseValid = parsedPerDose !== null;
  const parsedPack = packValue.trim() === "" ? null : Number(packValue);
  const packValid =
    parsedPack === null ||
    (Number.isInteger(parsedPack) && parsedPack >= 1 && parsedPack <= 1000);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!perDoseValid || !packValid || busy) return;
    setBusy(true);
    try {
      await apiPut(`/api/medications/${medicationId}`, {
        unitsPerDose: parsedPerDose,
        dosesPerUnit: parsedPack,
      });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.medicationDetail(medicationId),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.medications(),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.medicationInventory(medicationId),
        }),
      ]);
      toast.success(t("medications.detail.bestand.packagingSuccess"));
      onClose();
    } catch (failure) {
      showErrorToast(t("medications.detail.bestand.packagingFailed"), {
        cause: failure,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <ResponsiveSheet
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("medications.detail.bestand.packagingTitle")}
      description={t("medications.detail.bestand.packagingDescription")}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={busy}
          >
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={!perDoseValid || !packValid || busy}
          >
            {busy && (
              <Loader2
                aria-hidden="true"
                className="h-4 w-4 animate-spin motion-reduce:animate-none"
              />
            )}
            {t("common.save")}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-4">
        <FieldGroup
          htmlFor="packaging-units-per-dose"
          label={t("medications.detail.bestand.packagingUnitsPerDoseLabel")}
        >
          <Input
            id="packaging-units-per-dose"
            type="text"
            inputMode="decimal"
            maxLength={12}
            required
            autoComplete="off"
            value={perDoseValue}
            onChange={(e) => setPerDoseValue(e.target.value)}
            aria-invalid={
              (perDoseValue.trim() !== "" && !perDoseValid) || undefined
            }
            aria-describedby="packaging-units-per-dose-helper"
          />
          <p
            id="packaging-units-per-dose-helper"
            className="text-muted-foreground text-xs"
          >
            {t("medications.detail.bestand.packagingUnitsPerDoseHelper")}
          </p>
        </FieldGroup>
        <FieldGroup
          htmlFor="packaging-default-pack"
          label={t("medications.detail.bestand.packagingDefaultPackLabel")}
        >
          <Input
            id="packaging-default-pack"
            type="number"
            inputMode="numeric"
            min={1}
            max={1000}
            step={1}
            autoComplete="off"
            value={packValue}
            onChange={(e) => setPackValue(e.target.value)}
            aria-describedby="packaging-default-pack-helper"
          />
          <p
            id="packaging-default-pack-helper"
            className="text-muted-foreground text-xs"
          >
            {t("medications.detail.bestand.packagingDefaultPackHelper")}
          </p>
        </FieldGroup>
      </form>
    </ResponsiveSheet>
  );
}
