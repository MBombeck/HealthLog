/**
 * `GET /api/documents/folders` (#1617): the folders this person's documents
 * are read from, and which kinds can be set up here.
 *
 * `driveAvailable` follows the documents module; `serverAvailable` also needs
 * the operator's `DOCUMENT_FOLDER_ROOT` and an administrator. `sources` are the
 * person's stored folders, never with a key (`hasKey` says whether one is
 * stored). No request leaves the server here.
 *
 * Cookie-only and owner-only like every route under this path. It needs
 * neither the module nor the root: a stored folder stays visible so it can be
 * removed.
 */
import { apiHandler, requireSelfAuth } from "@/lib/api-handler";
import { apiSuccess } from "@/lib/api-response";
import {
  admitFolderCaller,
  readFoldersStatus,
} from "@/lib/documents/folders/route-support";
import { annotate } from "@/lib/logging/context";

export const dynamic = "force-dynamic";

export const GET = apiHandler(async () => {
  const auth = await requireSelfAuth();
  const refused = await admitFolderCaller(auth, null, { needsModule: false });
  if (refused) return refused;
  annotate({ action: { name: "documents.folders.status" } });
  return apiSuccess(await readFoldersStatus(auth));
});
