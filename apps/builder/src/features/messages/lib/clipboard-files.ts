/**
 * What a paste into the composer does with the files on the clipboard.
 *
 * 1. No file: a normal text paste, untouched.
 * 2. Files and no real text: attach them.
 * 3. Files and text (Excel, Word and Sheets add a picture of the cells): paste
 *    the text, unless the text is only a file's name: then attach the files.
 *
 * An empty file is never attached next to text (macOS Numbers puts 0-byte
 * files on the clipboard): with text it is ignored so it cannot block the
 * paste; alone it stays in the list, and adding it refuses it by name.
 */

type PasteContent = {
  files: readonly File[]
  /** The plain text on the clipboard. */
  text: string
}

/**
 * The files a paste attaches; empty when the browser should paste the text
 * (an attaching paste always has at least one file).
 */
export const filesToAttachOnPaste = ({ files, text }: PasteContent): File[] => {
  if (files.length === 0) {
    return []
  }
  const realText = text.trim()
  if (realText === "") {
    return [...files]
  }
  const nonEmpty = files.filter((file) => file.size > 0)
  const isJustFileName = nonEmpty.some((file) => file.name.trim() === realText)
  return isJustFileName ? nonEmpty : []
}

/** The files of a paste or a picker event, in order (items without a file skipped). */
export const filesOfClipboard = (
  clipboard: Pick<DataTransfer, "files" | "items">,
): File[] => {
  const fromFiles = Array.from(clipboard.files)
  if (fromFiles.length > 0) {
    return fromFiles
  }
  return Array.from(clipboard.items).flatMap((item) => {
    const file = item.kind === "file" ? item.getAsFile() : null
    return file ? [file] : []
  })
}
