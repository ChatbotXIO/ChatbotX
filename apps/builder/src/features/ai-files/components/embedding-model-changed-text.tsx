import { useTranslations } from "next-intl"
import type { AIFileWithProcessing } from "@/features/ai-files/schema"

/**
 * Why a file with `embeddingOutdated` is skipped by search, naming the model
 * a reprocess would use; on AI Platform it adds that reprocessing spends AI
 * credits.
 */
export function EmbeddingModelChangedText({
  file,
}: {
  file: Pick<AIFileWithProcessing, "embeddingTarget">
}) {
  const t = useTranslations()
  return (
    <>
      {t("aiFiles.chunks.embeddingModelChanged", {
        model: file.embeddingTarget?.model ?? "",
        aiPlatform: file.embeddingTarget?.aiPlatform ? "true" : "false",
      })}
    </>
  )
}
