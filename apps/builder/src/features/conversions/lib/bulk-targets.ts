import { z } from "zod"

const targetsSchema = z.array(z.string().min(1))

const storageKey = (workspaceId: string): string =>
  `conversions-bulk-targets:${workspaceId}`

/**
 * The destinations chosen for a bulk connect, kept in this tab only: the redirect
 * back carries counts, never ids, so the page cannot otherwise tell which
 * destinations were just connected when it offers the "apply rules" step. Lost
 * storage (another tab, private mode) only hides that step.
 */
export function rememberBulkTargets(
  workspaceId: string,
  destinationKeys: string[],
): void {
  try {
    sessionStorage.setItem(
      storageKey(workspaceId),
      JSON.stringify(destinationKeys),
    )
  } catch {
    // Storage is optional: the connect itself does not depend on it.
  }
}

export function readBulkTargets(workspaceId: string): string[] {
  try {
    const stored = sessionStorage.getItem(storageKey(workspaceId))
    const parsed = targetsSchema.safeParse(stored ? JSON.parse(stored) : null)
    return parsed.success ? parsed.data : []
  } catch {
    return []
  }
}

export function forgetBulkTargets(workspaceId: string): void {
  try {
    sessionStorage.removeItem(storageKey(workspaceId))
  } catch {
    // Nothing to forget.
  }
}
