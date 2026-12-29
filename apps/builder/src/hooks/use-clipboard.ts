import { useTranslations } from "next-intl"
import { useCallback, useState } from "react"
import { toast } from "sonner"

type CopiedValue = string | null

type CopyFn = (text: string) => Promise<boolean>

export function useClipboard() {
  const [_, setCopiedText] = useState<CopiedValue>(null)
  const t = useTranslations()

  const handleCopy: CopyFn = useCallback(
    async (text) => {
      if (!navigator?.clipboard) {
        console.warn("Clipboard not supported")
        return false
      }

      // Try to save to clipboard then save it in the state if worked
      try {
        await navigator.clipboard.writeText(text)
        toast.success(t("messages.copiedToClipboard"))
        setCopiedText(text)
        return true
      } catch (error) {
        console.warn("Copy failed", error)
        setCopiedText(null)
        return false
      }
    },
    [t],
  )

  /**
   * Copies text that is still being fetched. Safari only allows a clipboard
   * write inside the click that asked for it, so where `ClipboardItem` takes a
   * promise the write starts now and the text arrives later; elsewhere the text
   * is awaited and written (Chrome and Firefox allow that).
   */
  const handleCopyLater = useCallback(
    async (textPromise: Promise<string | null>): Promise<boolean> => {
      const canWriteLater =
        typeof ClipboardItem !== "undefined" &&
        typeof navigator?.clipboard?.write === "function"
      if (!canWriteLater) {
        const text = await textPromise.catch(() => null)
        return text ? await handleCopy(text) : false
      }
      const blobPromise = textPromise.then((text) => {
        if (!text) {
          throw new Error("Nothing to copy")
        }
        return new Blob([text], { type: "text/plain" })
      })
      try {
        await navigator.clipboard.write([
          new ClipboardItem({ "text/plain": blobPromise }),
        ])
        toast.success(t("messages.copiedToClipboard"))
        return true
      } catch (error) {
        console.warn("Copy failed", error)
        return false
      }
    },
    [handleCopy, t],
  )

  return { handleCopy, handleCopyLater }
}
