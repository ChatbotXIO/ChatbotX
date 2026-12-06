/** A "Send test event" precondition the CAPI settings tab must surface. */
export type CapiTestEventErrorReason =
  | "testEventCodeRequired"
  | "testEventCodeInvalid"
  | "capiDisconnected"
  | "invalidMessagingId"
  | "sampleCustomerRequired"
  | "contactNotFound"
  | "contactNoConversation"

export class CapiTestEventError extends Error {
  readonly reason: CapiTestEventErrorReason

  constructor(reason: CapiTestEventErrorReason, options?: ErrorOptions) {
    super(reason, options)
    this.name = "CapiTestEventError"
    this.reason = reason
  }
}
