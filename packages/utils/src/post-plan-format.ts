import { z } from "zod"

/** What a planned post is made of. */
export const postPlanFormats = z.enum(["image", "carousel", "video"])
export type PostPlanFormat = z.infer<typeof postPlanFormats>
