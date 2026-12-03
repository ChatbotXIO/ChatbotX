export type NoReplyCopy = {
  messageKey: string
  /** True when a new chat fixes it: the note then offers "Start a new chat". */
  canStartNewChat: boolean
}

/** Unknown codes get a generic sentence: a raw code is never the only text. */
export const noReplyCopy = (reason: string): NoReplyCopy => {
  if (reason === "ELIGIBILITY_CHECK_FAILED") {
    return {
      messageKey: "metaBusinessAgent.testChat.noReplyReasons.handedOver",
      canStartNewChat: true,
    }
  }
  return {
    messageKey: "metaBusinessAgent.testChat.noReplyReasons.generic",
    canStartNewChat: false,
  }
}
