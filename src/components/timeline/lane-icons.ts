/** The icon of each timeline lane, and of each entry in the phone chronicle. */
import {
  BrainCircuit,
  CalendarHeart,
  FileText,
  Flag,
  FlaskConical,
  HeartPulse,
  Pill,
  Shield,
  Stethoscope,
  Syringe,
  Thermometer,
  type LucideIcon,
} from "lucide-react";

import { RAIL_ICONS } from "@/components/layout/destination-icons/rail";
import type { TimelineItemKind, TimelineLaneKey } from "@/lib/day/contract";

export const LANE_ICON: Readonly<Record<TimelineLaneKey, LucideIcon>> = {
  life: Flag,
  illness: Thermometer,
  allergies: Shield,
  medications: Pill,
  vaccinations: Syringe,
  visits: Stethoscope,
  labs: FlaskConical,
  imaging: RAIL_ICONS.imaging,
  ecg: HeartPulse,
  seizures: BrainCircuit,
  documents: FileText,
  cycle: CalendarHeart,
};

export const KIND_ICON: Partial<Record<TimelineItemKind, LucideIcon>> = {
  lifeEvent: Flag,
  travel: Flag,
  episode: Thermometer,
  chronic: Thermometer,
  allergy: Shield,
  medication: Pill,
  course: Pill,
  doseChange: Pill,
  pause: Pill,
  vaccination: Syringe,
  visit: Stethoscope,
  procedure: Stethoscope,
  labDay: FlaskConical,
  imagingExam: RAIL_ICONS.imaging,
  ecgDay: HeartPulse,
  seizureDay: BrainCircuit,
  document: FileText,
  cycle: CalendarHeart,
};
