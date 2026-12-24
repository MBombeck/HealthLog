import { apiError } from "@/lib/api-response";

/** The answer to an admin act on a managed profile that only an account has. */
export function managedProfileRefusal(): Response {
  return apiError(
    "A managed profile has no sign-in of its own; its Guardians manage it",
    409,
    { errorCode: "admin.users.managed_profile" },
  );
}
