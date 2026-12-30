"use client";

/**
 * The two questions of the invitation: what the person may do, and what they
 * may open. The form owns the answers; these draw them.
 */

import type { GrantAccessLevel } from "@/components/settings/access/grant-invite-form";
import { Checkbox } from "@/components/ui/checkbox";
import { InfoPopover } from "@/components/ui/info-popover";
import { Label } from "@/components/ui/label";
import { useModuleEnabled } from "@/hooks/use-module-enabled";
import { useTranslations } from "@/lib/i18n/context";
import { SHARE_DOMAINS, type ShareDomain } from "@/lib/sharing/scope";

/** What they may do: one radio per level, each with one line. */
export function AccessFieldset({
  access,
  onChange,
}: {
  access: GrantAccessLevel;
  onChange: (level: GrantAccessLevel) => void;
}) {
  const { t } = useTranslations();
  return (
    <fieldset className="space-y-1.5" data-slot="grant-invite-access">
      {/* The `Label` primitive is a `<label>` and cannot name a group, so
              the legend mirrors its type by hand rather
              than mislabelling one radio as the heading of both. */}
      <legend className="text-sm leading-none font-medium">
        {t("recordSharing.invite.accessLegend")}
      </legend>
      <div className="divide-border/70 divide-y">
        <AccessOption
          level="READ"
          selected={access === "READ"}
          onSelect={() => onChange("READ")}
          label={t("recordSharing.invite.accessReadLabel")}
          capability={t("recordSharing.invite.accessReadCapability")}
        />
        <AccessOption
          level="WRITE"
          selected={access === "WRITE"}
          onSelect={() => onChange("WRITE")}
          label={t("recordSharing.invite.accessWriteLabel")}
          capability={t("recordSharing.invite.accessWriteCapability")}
          detail={t("recordSharing.invite.accessWriteDetail")}
        />
        <AccessOption
          level="MANAGE"
          selected={access === "MANAGE"}
          onSelect={() => onChange("MANAGE")}
          label={t("recordSharing.invite.accessManageLabel")}
          capability={t("recordSharing.invite.accessManageCapability")}
          detail={t("recordSharing.invite.accessManageDetail")}
        />
      </div>
    </fieldset>
  );
}

/** What they may open: the entire record, or the sections ticked below. */
export function ScopeFieldset({
  narrowed,
  onNarrow,
  sections,
  onToggleSection,
  nothingPicked,
}: {
  /** null: not answered yet. */
  narrowed: boolean | null;
  onNarrow: (narrowed: boolean) => void;
  sections: ShareDomain[];
  onToggleSection: (domain: ShareDomain) => void;
  /** Narrowed with no section ticked, which would open nothing. */
  nothingPicked: boolean;
}) {
  const { t } = useTranslations();
  // Cycle tracking is offered as a section only to somebody who tracks it.
  // Listing it otherwise would put a subject on the consent screen that has no
  // data behind it and, for many accounts, no relevance either.
  const tracksCycle = useModuleEnabled("cycle");
  const offered = SHARE_DOMAINS.filter(
    (domain) => domain !== "cycle" || tracksCycle,
  );

  return (
    <fieldset className="space-y-1.5" data-slot="grant-invite-scope">
      <legend className="text-sm leading-none font-medium">
        {t("recordSharing.invite.scopeLegend")}
      </legend>
      <div className="divide-border/70 divide-y">
        <ScopeOption
          mode="all"
          selected={narrowed === false}
          onSelect={() => onNarrow(false)}
          label={t("recordSharing.invite.scopeAllLabel")}
        />
        <ScopeOption
          mode="some"
          selected={narrowed === true}
          onSelect={() => onNarrow(true)}
          label={t("recordSharing.invite.scopeSomeLabel")}
        />
      </div>
      {narrowed === true && (
        <div data-slot="grant-invite-sections" className="space-y-3 pt-2">
          {/* Both limits are stated ABOVE the checkboxes. A caveat under
                    a control somebody has already ticked is a disclaimer; the
                    same sentence above it is part of the decision. */}
          <div className="text-muted-foreground space-y-1 text-xs">
            <p data-slot="grant-invite-scope-leak">
              {t("recordSharing.invite.scopeLeakNote")}
            </p>
            <p data-slot="grant-invite-scope-aggregates">
              {t("recordSharing.invite.scopeAggregateNote")}
            </p>
          </div>
          <div className="space-y-2">
            {offered.map((domain) => (
              <SectionOption
                key={domain}
                domain={domain}
                checked={sections.includes(domain)}
                onToggle={() => onToggleSection(domain)}
                label={t(`recordSharing.section.${domain}.label`)}
                // A document can hold anything somebody else wrote: the
                // one section whose name does not bound its content.
                detail={
                  domain === "documents"
                    ? t("recordSharing.invite.scopeDocumentsNote")
                    : t(`recordSharing.section.${domain}.detail`)
                }
              />
            ))}
          </div>
          {nothingPicked && (
            <p
              data-slot="grant-invite-scope-empty"
              className="text-muted-foreground text-xs"
            >
              {t("recordSharing.invite.scopeEmptyHint")}
            </p>
          )}
        </div>
      )}
    </fieldset>
  );
}

/**
 * One level, with the one sentence that says what it actually does.
 *
 * The capability line is the part the owner is consenting to, so it stays
 * inline under the label rather than behind an icon — but it is one line, not a
 * wall. Where a level has more to say than fits on a line (the exact list WRITE
 * may add, the fence MANAGE does NOT reach), that detail rides an `InfoPopover`
 * at the option-heading height. The (i) sits OUTSIDE the `<label>` on purpose:
 * a button inside a label forwards its own tap to the label's control, so the
 * radio and the popover would fight for the same click (the same reason
 * `SectionOption` avoids the wrapping label). Muted, `text-xs` — the meta floor
 * per ui-standards.md §3.
 */
function AccessOption({
  level,
  selected,
  onSelect,
  label,
  capability,
  detail,
}: {
  level: GrantAccessLevel;
  selected: boolean;
  onSelect: () => void;
  label: string;
  capability: string;
  /** The full enumeration, shown behind the (i) when a line is not enough. */
  detail?: string;
}) {
  const id = `grant-invite-access-${level}`;
  return (
    <div
      data-slot="grant-invite-access-option"
      data-access={level}
      data-selected={selected ? "true" : "false"}
      className={optionClass(selected)}
    >
      <Label
        htmlFor={id}
        className="flex flex-1 cursor-pointer items-center gap-3 font-normal"
      >
        <input
          id={id}
          type="radio"
          name="grant-invite-access"
          value={level}
          checked={selected}
          onChange={onSelect}
          className="accent-foreground size-4 shrink-0"
        />
        <span className="space-y-0.5">
          <span className="text-foreground block text-sm font-medium">
            {label}
          </span>
          <span className="text-muted-foreground block text-xs">
            {capability}
          </span>
        </span>
      </Label>
      {detail ? (
        <InfoPopover
          content={detail}
          label={label}
          bodyDataSlot="grant-invite-access-detail"
        />
      ) : null}
    </div>
  );
}

/**
 * Whole record, or the sections you pick.
 *
 * Deliberately the same control as the level above it: the two questions are
 * asked in the same voice, so nothing about the second one reads as advanced
 * or as an exception. The radio is what makes narrowing a branch rather than a
 * checkbox somebody might leave half-answered.
 */
function ScopeOption({
  mode,
  selected,
  onSelect,
  label,
}: {
  mode: "all" | "some";
  selected: boolean;
  onSelect: () => void;
  label: string;
}) {
  return (
    <Label
      data-slot="grant-invite-scope-option"
      data-scope={mode}
      data-selected={selected ? "true" : "false"}
      className={optionClass(selected)}
    >
      <input
        type="radio"
        name="grant-invite-scope"
        value={mode}
        checked={selected}
        onChange={onSelect}
        className="accent-foreground size-4 shrink-0"
      />
      <span className="text-foreground text-sm font-medium">{label}</span>
    </Label>
  );
}

/**
 * One section of the record, with the sentence that says what is in it.
 *
 * A real checkbox rather than a chip or a toggle: eight independent yes/no
 * answers are what a checkbox list is for, and the eight sentences are what
 * make the names mean something to somebody who did not draw the boundaries.
 */
function SectionOption({
  domain,
  checked,
  onToggle,
  label,
  detail,
}: {
  domain: ShareDomain;
  checked: boolean;
  onToggle: () => void;
  label: string;
  detail: string;
}) {
  // Explicit association rather than a wrapping `<label>`: the primitive is a
  // Radix checkbox, which renders a `<button>`. A button is labelable, so an
  // implicit label would forward its own click to it and a tap on the box
  // itself could toggle twice. `htmlFor` gives the sentence a hit target
  // without that.
  const id = `grant-invite-section-${domain}`;
  return (
    <div
      data-slot="grant-invite-section"
      data-section={domain}
      data-checked={checked ? "true" : "false"}
      className="hover:bg-muted/40 has-[:focus-visible]:ring-ring/50 flex min-h-11 items-start gap-3 rounded-md p-1.5 transition-colors has-[:focus-visible]:ring-2"
    >
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={onToggle}
        className="mt-0.5"
      />
      <Label htmlFor={id} className="cursor-pointer space-y-0.5 font-normal">
        <span className="text-foreground block text-sm font-medium">
          {label}
        </span>
        <span
          data-slot="grant-invite-section-detail"
          className="text-muted-foreground block text-xs"
        >
          {detail}
        </span>
      </Label>
    </div>
  );
}

/**
 * The shared look of a choosable option row.
 *
 * A row, not a framed box: the radio shows which one is chosen, a hairline
 * separates the options, and the row is as tall as every other row of a
 * settings card. The row also wears a focus ring (WCAG 2.4.7, on the screen
 * where somebody decides who may write into their health record), and both
 * fieldsets share this function so the second one cannot lose it.
 */
function optionClass(selected: boolean): string {
  return [
    "flex min-h-14 cursor-pointer items-center gap-3 py-2 transition-colors",
    "has-[:focus-visible]:ring-ring/50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset",
    selected ? "" : "hover:bg-muted/40",
  ].join(" ");
}
