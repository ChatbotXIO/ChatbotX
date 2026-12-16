import type { z } from "zod"

/**
 * What the Posts AI screens remember in this browser tab (session storage):
 * only what belongs to the tab, never a post's state (the server keeps that,
 * `SocialPost.aiStudio`). Storage that is missing, full or refused never
 * breaks a screen: a read finds nothing and a write is skipped.
 */

export const readText = (key: string): string | null => {
  try {
    return sessionStorage.getItem(key)
  } catch {
    return null
  }
}

/** `null` removes the key. */
export const writeText = (key: string, value: string | null): void => {
  try {
    if (value === null) {
      sessionStorage.removeItem(key)
    } else {
      sessionStorage.setItem(key, value)
    }
  } catch {
    // Storage refused (private mode, quota): nothing depends on it.
  }
}

/** The value under `key` as the schema reads it; `null` when it is missing or a value this code did not write. */
export const readJson = <Schema extends z.ZodType>(
  key: string,
  schema: Schema,
): z.output<Schema> | null => {
  const raw = readText(key)
  if (raw === null) {
    return null
  }
  try {
    const parsed = schema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export const writeJson = (key: string, value: unknown): void =>
  writeText(key, JSON.stringify(value))

/** Every key that starts with `prefix`. */
export const keysWithPrefix = (prefix: string): string[] => {
  try {
    const storage = sessionStorage
    const found: string[] = []
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index)
      if (key?.startsWith(prefix)) {
        found.push(key)
      }
    }
    return found
  } catch {
    return []
  }
}
