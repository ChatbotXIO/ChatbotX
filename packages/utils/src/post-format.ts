import { z } from "zod"
import { MAX_POST_PARTS, POST_PUBLISHING_RULES } from "./post-publishing-rules"
import type { SocialProvider } from "./social-account"

/**
 * How long the AI writes a post: `short`, `long`, or a `thread` of several
 * pieces (a network with thread parts gets them as replies; any other network
 * gets one post with the pieces joined).
 */
export const postFormats = z.enum(["short", "long", "thread"])
export type PostFormat = z.infer<typeof postFormats>

/** A length the AI writes one post at: the formats but `thread`. */
export const postLengths = postFormats.exclude(["thread"])
export type PostLength = z.infer<typeof postLengths>

/** Pieces of a thread, the head included. */
export const MIN_THREAD_PIECES = 2
export const MAX_THREAD_PIECES = MAX_POST_PARTS
export const DEFAULT_THREAD_PIECES = 3

/** The blank line a thread's pieces are joined with on a network without parts. */
export const THREAD_JOINER = "\n\n"

/** Whether a network publishes a thread's pieces as replies after the head (Threads today). */
export const takesThreadParts = (provider: SocialProvider): boolean =>
  POST_PUBLISHING_RULES[provider].parts?.threadParts === true
