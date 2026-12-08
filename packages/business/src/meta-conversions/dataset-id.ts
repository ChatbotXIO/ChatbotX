import { z } from "zod"

const MAX_DATASET_ID_LENGTH = 64

/** A Meta dataset (pixel) id: Meta issues digits only, so anything else cannot be one. The one schema every route and form takes it with. */
export const capiDatasetIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_DATASET_ID_LENGTH)
  .regex(/^\d+$/)
