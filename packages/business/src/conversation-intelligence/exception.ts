import { ChatbotXException } from "../errors"
export const intelligenceException = (reason: string, status = 422) => {
  const error = new ChatbotXException(
    "Conversation intelligence request refused",
    (
      {
        403: "conversationIntelligenceForbidden",
        409: "conversationIntelligenceConflict",
        503: "conversationIntelligenceUnavailable",
      } as Record<number, string>
    )[status] ?? "conversationIntelligence",
    status,
  )
  error.data = { reason }
  return error
}
