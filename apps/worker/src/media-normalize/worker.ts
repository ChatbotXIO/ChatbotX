// The dedicated entry: `worker media-normalize` runs only the re-encode queue.
// Not needed by default: `heavy/worker.ts` hosts the queue unless
// MEDIA_NORMALIZE_IN_CORE is false.
import { runWorker } from "../lib/shutdown"
import { startMediaNormalizeWorker } from "./start"

runWorker("media-normalize", startMediaNormalizeWorker)
