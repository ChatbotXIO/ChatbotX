import { z } from "zod"

// Its own file: `orpc-error-helper.ts` (imported by every API) needs this
// schema, and must not pull the request schemas (and `database/partials`) in.
/** What changed in the product a post names, sent with 409 `factsChanged`. */
export const factsChangedDataSchema = z.object({
  available: z
    .number()
    .describe("1 when the product is still in the shop, 0 when it is gone."),
  newName: z.string(),
  newPrice: z.string(),
  oldName: z.string(),
  oldPrice: z.string(),
})
