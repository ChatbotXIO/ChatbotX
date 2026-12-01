import { sweepStrandedMetaCapiEvents } from "@chatbotx.io/business/meta-conversions/housekeeping"
import { runExclusive } from "../../lib/run-exclusive"

/** Every 10 minutes: rescue stranded, expired and orphaned Meta CAPI sends. */
export const metaCapiHousekeeping = (): Promise<void> =>
  runExclusive("meta-capi-housekeeping", () => sweepStrandedMetaCapiEvents())
