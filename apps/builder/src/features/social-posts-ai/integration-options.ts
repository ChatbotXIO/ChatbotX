import type { AiModelChoice } from "@chatbotx.io/business/post-ai-model-choice"

const STORAGE_PREFIX = "composer-ai-model:"

export const readStoredChoice = (workspaceId: string): AiModelChoice | null => {
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${workspaceId}`)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    if (
      parsed &&
      typeof parsed === "object" &&
      "integrationId" in parsed &&
      "model" in parsed &&
      typeof parsed.integrationId === "string" &&
      typeof parsed.model === "string" &&
      parsed.integrationId &&
      parsed.model
    ) {
      return { integrationId: parsed.integrationId, model: parsed.model }
    }
  } catch {
    // Storage unavailable or corrupt: there is no browser copy to move.
  }
  return null
}

/** Removes the browser copy once the server holds the choice (see `useMoveBrowserChoice`). */
export const clearStoredChoice = (workspaceId: string): void => {
  try {
    window.localStorage.removeItem(`${STORAGE_PREFIX}${workspaceId}`)
  } catch {
    // Storage unavailable: nothing to remove.
  }
}
