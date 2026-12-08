"use server";

import { getUserIdOrNull } from "@/server/current-user";
import { deleteImports } from "@/server/services/import-resource";

export async function deleteImportsAction(resourceId?: number): Promise<
  { ok: true; files: number; contents: number; bytesFreed: number } | { ok: false; error: string }
> {
  const userId = await getUserIdOrNull();
  if (!userId) return { ok: false, error: "no user" };
  if (resourceId !== undefined && (!Number.isSafeInteger(resourceId) || resourceId <= 0)) {
    return { ok: false, error: "invalid import" };
  }
  return { ok: true, ...await deleteImports(userId, resourceId) };
}
