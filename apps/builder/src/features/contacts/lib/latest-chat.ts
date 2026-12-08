/** The conversation a contact chatted on last: its channel and the name of the inbox (the Page). */
export type ContactLatestChat = { channel: string; inboxName: string }

type RowInbox = {
  channel: string
  lastMessageAt?: Date | string | null
  inbox: { name: string }
}

/** The inbox with the newest message; an inbox that never had one comes last. */
export function latestChatOf(
  inboxes: readonly RowInbox[],
): ContactLatestChat | null {
  const timeOf = (inbox: RowInbox) =>
    inbox.lastMessageAt ? new Date(inbox.lastMessageAt).getTime() : -1
  const [latest] = [...inboxes].sort((a, b) => timeOf(b) - timeOf(a))
  return latest
    ? { channel: latest.channel, inboxName: latest.inbox.name }
    : null
}
