import { toast } from "sonner"

/** How long "Undo" stays: long enough to read the new text first, unlike the toast default of about 4 seconds. */
export const UNDO_TOAST_MS = 10_000

/** A toast with an "Undo" action: one tap puts back what an AI result replaced, so no question is asked first. */
export const showUndoToast = (props: {
  message: string
  onUndo: () => void
  undoLabel: string
}): void => {
  toast(props.message, {
    action: { label: props.undoLabel, onClick: props.onUndo },
    duration: UNDO_TOAST_MS,
  })
}
