/**
 * HealthLog's own FHIR export, read back.
 *
 * It numbers its resources by their place in the list (`med-1`, `obs-4`), and
 * the place says nothing about the record: in the next export, or in another
 * person's, `med-1` is a different medication. Such a resource is identified
 * by what it says. Another program's ids are its own, `med-1` included.
 */
import { BUNDLE_IDENTIFIER_SYSTEM } from "@/lib/fhir/build-bundle";

import { arr, obj, str, type Json } from "./fields";

/** The issuer such a resource is keyed under, whatever address it came from. */
export const OWN_EXPORT = "healthlog";

const LIST_POSITION =
  /^(?:obs|med|condition|encounter|seizure-encounter)-\d+$/u;

/**
 * True for a file HealthLog wrote: every export since the import exists
 * (1.49.0) carries the document identifier, and the whole-record answer of the
 * FHIR interface carries the Device that authored it.
 */
export function isOwnExport(bundle: Json): boolean {
  if (obj(bundle.identifier)?.system === BUNDLE_IDENTIFIER_SYSTEM) return true;
  return arr(bundle.entry).some((entry) => {
    const device = obj(obj(entry)?.resource);
    return (
      device?.resourceType === "Device" && device.manufacturer === "HealthLog"
    );
  });
}

/** True for an id that is a place in the list of HealthLog's own export. */
export function isListPosition(ownExport: boolean, resource: Json): boolean {
  return ownExport && LIST_POSITION.test(str(resource.id, 128) ?? "");
}
