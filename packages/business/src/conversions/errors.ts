import { DeclaredRequestError } from "../declared-error"

import { conversionsErrors } from "./error-table"

export * from "./error-table"

export type ConversionsErrorKey = keyof typeof conversionsErrors

export class ConversionsRequestError extends DeclaredRequestError<ConversionsErrorKey> {
  constructor(key: ConversionsErrorKey, message?: string) {
    super(conversionsErrors, key, message)
  }
}
