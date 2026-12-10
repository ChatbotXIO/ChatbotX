// The dedicated entry: `worker post-studio` runs only the Posts AI queue. The
// image's default modes load it through `core.ts` unless POST_STUDIO_IN_CORE
// is false.
import { runWorker } from "../lib/shutdown"
import { startPostStudioWorker } from "./start"

runWorker("post-studio", startPostStudioWorker)
