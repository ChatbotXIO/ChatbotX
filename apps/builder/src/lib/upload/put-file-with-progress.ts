export class UploadAbortedError extends Error {}
export class UploadTransferError extends Error {}

/**
 * Sends the file bytes to the presigned storage URL with a plain PUT (no extra
 * headers unless `contentType` is given: the type the upload was registered with). XMLHttpRequest, not fetch, because only it reports upload progress.
 * Aborting through `signal` rejects with `UploadAbortedError`.
 */
export const putFileWithProgress = (
  uploadUrl: string,
  file: File,
  onProgress: (percent: number) => void,
  signal: AbortSignal,
  contentType?: string,
): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new UploadAbortedError())
      return
    }
    const request = new XMLHttpRequest()
    request.open("PUT", uploadUrl)
    if (contentType) {
      request.setRequestHeader("Content-Type", contentType)
    }
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress(Math.round((event.loaded / event.total) * 100))
      }
    }
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        resolve()
      } else {
        reject(new UploadTransferError())
      }
    }
    request.onerror = () => reject(new UploadTransferError())
    request.onabort = () => reject(new UploadAbortedError())
    signal.addEventListener("abort", () => request.abort(), { once: true })
    request.send(file)
  })
