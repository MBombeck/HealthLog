"use client";

import {
  Cloud,
  Fingerprint,
  KeyRound,
  ListChecks,
  Mail,
  MessageCircle,
  Pill,
  Plug,
  ServerCog,
  Shield,
  Sparkles,
  Activity,
  User,
  UserPlus,
  Users,
  Bell,
  Bug,
  Play,
  type LucideIcon,
} from "lucide-react";

import { ListItem } from "@/components/ui/list-row";
import { RowValue } from "@/components/ui/row-value";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";
import { pageHref } from "@/lib/links/hrefs";
import { markSetupReturn } from "@/lib/onboarding/setup-return";
import type {
  InstanceTaskId,
  PersonTaskId,
  SetupTask,
} from "@/lib/setup/types";

/** Where each row of the setup card leads, and its glyph. */
export const PERSON_TASK_ROWS: Record<
  PersonTaskId,
  { href: string; Icon: LucideIcon; sub?: boolean }
> = {
  resume: { href: "/onboarding", Icon: Play },
  medication: { href: `${pageHref("medications")}/new`, Icon: Pill },
  "second-factor": { href: "/settings/security", Icon: Fingerprint },
  "about-you": { href: "/settings/account", Icon: User, sub: true },
  reading: { href: pageHref("measurements"), Icon: Activity },
  // The "Add" list holds every service and the file import.
  source: { href: "/settings/integrations?add=1", Icon: Plug },
  "second-channel": {
    href: "/settings/notifications",
    Icon: MessageCircle,
    sub: true,
  },
  coach: { href: "/settings/ai", Icon: Sparkles },
  "managed-profile": { href: "/settings/access", Icon: UserPlus },
};

/** Where each row of Admin › Setup leads, and its glyph. */
export const INSTANCE_TASK_ROWS: Record<
  InstanceTaskId,
  { href: string; Icon: LucideIcon }
> = {
  "second-factor": { href: "/settings/security", Icon: Fingerprint },
  signups: { href: "/admin/general", Icon: Users },
  relay: { href: "/admin/services", Icon: Bell },
  ai: { href: "/admin/coach", Icon: Sparkles },
  recovery: { href: "/admin/encryption", Icon: KeyRound },
  email: { href: "/admin/services", Icon: Mail },
  sso: { href: "/admin/general", Icon: Shield },
  services: { href: "/admin/integrations", Icon: Cloud },
  backups: { href: "/admin/backups", Icon: ServerCog },
  "error-reporting": { href: "/admin/system-status", Icon: Bug },
};

/** A connected source is looked up in the list, not added again. */
export function personTaskHref(task: { id: PersonTaskId; status: string }) {
  return task.id === "source" && task.status === "done"
    ? "/settings/integrations"
    : PERSON_TASK_ROWS[task.id].href;
}

export const SETUP_CARD_ICON = ListChecks;

/** Settled rows: a "no" counts as settled. */
export function isSettled(task: SetupTask): boolean {
  return task.status === "done" || task.status === "declined";
}

/**
 * The rows of one setup card, edge to edge in it: a line between them and the
 * glyphs on the column of the card's title. A name is never cut: it takes a
 * second line, and at large text the value moves under it.
 */
export function SetupTaskList({
  className,
  ...props
}: React.ComponentProps<"ul">) {
  return (
    <ul
      className={cn(
        "divide-border divide-y md:[&_[data-slot=list-item-row]]:px-6",
        "[&_[data-slot=list-item-row]]:flex-wrap [&_[data-slot=list-item-text]]:basis-28 [&_[data-slot=list-item-text]_.truncate]:whitespace-normal [&_[data-slot=list-item-trailing]]:ml-auto",
        className,
      )}
      {...props}
    />
  );
}

/**
 * One row, a `ListItem`: the glyph, the name (and, while it is open, one line
 * under it where the row needs one) and the value on the right; a row with a value carries no
 * chevron. The whole row is the link. Values in foreground; "Not set up" in
 * muted; a deadline under seven days or a detected problem in the warning
 * colour.
 */
export function SetupTaskRow({
  task,
  kind,
  href,
  Icon,
  returnTo,
}: {
  task: SetupTask;
  kind: "person" | "instance";
  href: string;
  Icon: LucideIcon;
  /** Remember this page, so the page the row opens offers a way back. */
  returnTo?: string;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const base = `setup.tasks.${kind}.${task.id}`;
  // The line under the name helps with a row still to do; a settled one is
  // its name and its value.
  const sub = isSettled(task)
    ? null
    : task.id === "second-factor" && task.deadline
      ? t("setup.tasks.requiredHere")
      : task.id === "recovery" && task.status === "warning"
        ? t("setup.tasks.instance.recoveryKeyAdded")
        : kind === "person" && PERSON_TASK_ROWS[task.id as PersonTaskId]?.sub
          ? t(`${base}Sub`)
          : null;

  let value: string;
  if (task.count) {
    value = t("setup.values.count", task.count);
  } else if (task.deadlineDate && !isSettled(task)) {
    // The server's day in the profile's zone, so the web and the app name
    // the same date wherever the browser is.
    value = t("setup.values.until", {
      date: fmt.dateShortSmartCalendar(task.deadlineDate),
    });
  } else if (task.value) {
    value = t(`setup.values.${task.value}`);
  } else if (task.id === "resume") {
    value = t("setup.values.continue");
  } else {
    value = t(isSettled(task) ? "setup.values.done" : "setup.values.notSetUp");
  }
  const tone =
    task.status === "warning"
      ? "text-warning"
      : isSettled(task) || task.deadline || task.id === "resume"
        ? "text-foreground"
        : "text-muted-foreground";

  return (
    <ListItem
      data-slot="setup-task"
      data-task={task.id}
      data-status={task.status}
      icon={<Icon aria-hidden="true" className="text-foreground size-5" />}
      title={t(base)}
      meta={sub}
      trailing={<RowValue className={tone}>{value}</RowValue>}
      href={href}
      onSelect={returnTo ? () => markSetupReturn(returnTo) : undefined}
    />
  );
}
