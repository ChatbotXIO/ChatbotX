import { ChatbotXException } from "../errors"

/** A 4xx that tells the caller what to do next (`data.fix`). */
export const withFix = (
  message: string,
  code: string,
  status: number,
  fix: string,
): ChatbotXException => {
  const error = new ChatbotXException(message, code, status)
  error.data = { fix }
  return error
}
