/**
 * The Muse SAM segmentation model. Split out of the Node-only
 * `@chatbotx.io/ai/sam` so the client-safe platform model catalog can name it.
 */
export const SAM_MODEL = "sam-3.1" as const
export type SamModel = typeof SAM_MODEL
