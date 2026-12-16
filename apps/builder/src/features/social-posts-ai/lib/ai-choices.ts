import { postAiCatalog } from "@chatbotx.io/ai/models"
import { postAiChoiceService } from "@chatbotx.io/business"
import type { z } from "zod"
import type { updateAiChoicesFields } from "../schema"

/**
 * The model lists come from the AI package's catalog, which business cannot
 * import, so the two calls that need them pass it in here (one place).
 */
export const getAiChoicesFor = (workspaceId: string) =>
  postAiChoiceService.choices({ catalog: postAiCatalog, workspaceId })

export const updateAiChoicesFor = async (
  workspaceId: string,
  input: z.output<typeof updateAiChoicesFields>,
): Promise<{ saved: boolean }> => {
  const { onlyIfUnset, task, ...choice } = input
  return {
    saved: await postAiChoiceService.update({
      catalog: postAiCatalog,
      choice,
      onlyIfUnset,
      task,
      workspaceId,
    }),
  }
}
