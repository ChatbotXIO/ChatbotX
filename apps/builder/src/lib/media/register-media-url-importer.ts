import { registerMediaUrlImporter } from "@chatbotx.io/business"
import { createMediaUrlImporter } from "@chatbotx.io/business/net/import-media-from-url"
import { logger } from "@/lib/log"

// Imported for its side effect by the Node route handlers (`/rpc`, `/api`): they
// serve the procedures that import files from a URL. Never import this from the
// Edge-traced router graph.
registerMediaUrlImporter(createMediaUrlImporter(logger))
