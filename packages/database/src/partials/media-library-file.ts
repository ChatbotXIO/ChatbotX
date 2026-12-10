/**
 * Where a library file is in normalization.
 * `processing`: the worker is still checking or re-encoding it for the networks;
 * `ready`: usable; `failed`: it cannot be made usable (`statusReason` says why).
 */
export const mediaLibraryFileStatuses = [
  "processing",
  "ready",
  "failed",
] as const
export type MediaLibraryFileStatus = (typeof mediaLibraryFileStatuses)[number]
