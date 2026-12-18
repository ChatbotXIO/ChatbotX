/**
 * Largest file a person can add to the Media Library or attach to an Inbox
 * message (50 MB). Enforced by the server; the browser checks it first so
 * nobody uploads a file that will be refused.
 */
export const MAX_UPLOAD_FILE_BYTES = 50 * 1024 * 1024
