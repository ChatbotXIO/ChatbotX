import { ChatbotXException } from "./errors"

/** One declared failure: a stable code (an API contract), the HTTP status of a whole-request failure, and the message that says how to fix it. */
export type DeclaredErrorEntry = {
  code: string
  status: number
  message: string
}

/** The `{ code, message }` a per-item result carries for a declared failure; `message` overrides the declared text. */
export const declaredErrorBody = <Key extends string>(
  table: Record<Key, Pick<DeclaredErrorEntry, "code" | "message">>,
  key: Key,
  message?: string,
): { code: string; message: string } => ({
  code: table[key].code,
  message: message ?? table[key].message,
})

/** A declared failure of a whole request, thrown with the code, status and message its table declares. */
export class DeclaredRequestError<
  Key extends string = string,
> extends ChatbotXException {
  readonly key: Key

  constructor(
    table: Record<Key, DeclaredErrorEntry>,
    key: Key,
    message?: string,
  ) {
    const entry = table[key]
    super(message ?? entry.message, entry.code, entry.status)
    this.key = key
  }
}
