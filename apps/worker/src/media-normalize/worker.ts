// The dedicated entry: `worker media-normalize` runs only the re-encode queue.
// The image's default modes load it through `core.ts` unless
// MEDIA_NORMALIZE_IN_CORE is false.
import { runWorker } from "../lib/shutdown"
import { startMediaNormalizeWorker } from "./start"

runWorker("media-normalize", startMediaNormalizeWorker)
