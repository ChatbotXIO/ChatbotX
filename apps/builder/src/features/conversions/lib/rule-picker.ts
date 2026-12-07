/** The integration a template picker is filtered by: a template belongs to one WhatsApp number or Messenger Page. */
export function templateSourceOf(
  destination: {
    channel: "messenger" | "instagram" | "whatsapp" | null
    integrationId: string
  } | null,
): { channel: "whatsapp" | "messenger"; integrationId: string } | undefined {
  return destination?.channel === "whatsapp" ||
    destination?.channel === "messenger"
    ? {
        channel: destination.channel,
        integrationId: destination.integrationId,
      }
    : undefined
}
