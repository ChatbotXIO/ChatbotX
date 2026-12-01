// Optional dedicated entry (`worker zalo-personal`). By default the `low`
// worker hosts Zalo personal (see `start.ts`); run this only in a deployment
// that drops it from `low`, and never import it next to `low/worker.ts` in one
// process (`core.ts`). Separate `low` and `zalo-personal` processes are still
// safe (each account's socket sits under a Redis lease), just redundant.
import { runWorker } from "../lib/shutdown"
import { startZaloPersonalWorker } from "./start"

runWorker("zaloPersonal", startZaloPersonalWorker)
