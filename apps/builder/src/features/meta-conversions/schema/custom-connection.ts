import { capiDatasetIdSchema } from "@chatbotx.io/business/meta-conversions/dataset-id"
import { z } from "zod"

/** The longest a pasted access token may be; the same bound the other credential routes use. */
const MAX_CREDENTIAL_LENGTH = 512

/**
 * The two values Events Manager shows, as the builder form and the public route
 * take them. The access token is a credential: body only, never echoed, logged
 * or stored in clear (it is encrypted before it is written).
 */
export const customCapiConnectionFields = {
  datasetId: capiDatasetIdSchema.describe(
    "The Meta dataset (pixel) id from Events Manager → Data sources → Settings.",
  ),
  accessToken: z
    .string()
    .trim()
    .min(1)
    .max(MAX_CREDENTIAL_LENGTH)
    .describe(
      "A Conversions API access token for that dataset, generated in Events Manager. Stored encrypted, never returned.",
    ),
}

export const customCapiConnectionSchema = z.object(customCapiConnectionFields)
