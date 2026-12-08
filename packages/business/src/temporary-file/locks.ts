type LockSpec = {
  key: string
  timeoutInSeconds: number
  retryTimeoutInSeconds: number
}

export const TEMPORARY_FILE_LOCKS = {
  /** Serialises the admission count and the insert of a new file of the workspace. */
  admission: (workspaceId: string): LockSpec => ({
    key: `temporary-file:admission:${workspaceId}`,
    timeoutInSeconds: 10,
    retryTimeoutInSeconds: 5,
  }),
  /** One worker at a time per file; the claim's lease (15 min) is longer than a delivery. */
  file: (fileId: string): LockSpec => ({
    key: `temporary-file:file:${fileId}`,
    timeoutInSeconds: 900,
    retryTimeoutInSeconds: 0,
  }),
} as const
