import { Document } from "whatsapp-api-js/messages"

/**
 * A file WhatsApp should show under its real name.
 * Without `filename`, Meta labels the document "Untitled". The storage URL
 * has no extension, so the name has to travel on the message itself.
 */
export function whatsappDocumentMessage(attachment: {
  url?: string | null
  name?: string | null
}): Document {
  const filename = attachment.name?.trim() || undefined
  return new Document(attachment.url ?? "", false, undefined, filename)
}
