import { importService } from "@chatbotx.io/business/import"
import { importTypes } from "@chatbotx.io/database/partials"
import type { JobRunImport } from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"
import {
  importHandlers,
  resolveRunnableImport,
  runImportPipeline,
} from "./imports"
import { runFlowImport } from "./imports/flow-import"

export const runImport = async (data: JobRunImport["data"]): Promise<void> => {
  // Owns this run of the import: a type that claims its runs fences every write by it.
  const claimToken = crypto.randomUUID()
  const row = await importService.findForWorker(data.importId)
  if (!row) {
    logger.warn(`Import row not found: ${data.importId}`)
    return
  }
  const parsedType = importTypes.safeParse(row.type)
  if (!parsedType.success) {
    logger.warn(`Unknown import type: ${row.type}`)
    await importService.fail(row.id, `Unknown import type: ${row.type}`)
    return
  }

  const importType = parsedType.data

  try {
    switch (importType) {
      case "contacts":
        await runImportPipeline(row, importHandlers.contacts, claimToken)
        break
      case "coupons":
        await runImportPipeline(row, importHandlers.coupons, claimToken)
        break
      case "products":
        await runImportPipeline(row, importHandlers.products, claimToken)
        break
      case "flow": {
        // A flow export is a single JSON document, not row data, so it
        // bypasses the row-oriented runImportPipeline entirely.
        const runnable = resolveRunnableImport(row)
        if (!runnable.ok) {
          logger.warn(`Import ${row.id} cannot run: ${runnable.reason}`)
          await importService.fail(row.id, runnable.reason)
          break
        }
        await runFlowImport(runnable.row)
        break
      }
      case "conversionEvents":
        await runImportPipeline(
          row,
          importHandlers.conversionEvents,
          claimToken,
        )
        break
      default: {
        const exhaustiveType: never = importType
        throw new Error(`Unsupported import type: ${exhaustiveType}`)
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error"
    logger.error(error, `Import ${row.id} fatal error`)
    if (importType === importTypes.enum.conversionEvents) {
      await importService.failConversionEventRun(row.id, message, claimToken)
    } else {
      await importService.fail(row.id, message)
    }
  }
}
