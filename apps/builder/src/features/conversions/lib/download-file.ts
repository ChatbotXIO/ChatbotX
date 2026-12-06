function save(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = fileName
  anchor.click()
  URL.revokeObjectURL(url)
}

/** Saves a base64 file the server returned (the import template) through the browser. */
export function downloadBase64File(file: {
  fileName: string
  mimeType: string
  contentBase64: string
}): void {
  const bytes = Uint8Array.from(atob(file.contentBase64), (character) =>
    character.charCodeAt(0),
  )
  save(new Blob([bytes], { type: file.mimeType }), file.fileName)
}

/** Saves text built in the browser as a file. */
export function downloadTextFile(file: {
  fileName: string
  mimeType: string
  content: string
}): void {
  save(new Blob([file.content], { type: file.mimeType }), file.fileName)
}
