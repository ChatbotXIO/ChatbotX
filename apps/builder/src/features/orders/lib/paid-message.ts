/** Which `orders.*` message says what marking an order paid did for its Purchase. */
export const paidMessageKeyOf = (data?: { purchaseQueued: boolean }) =>
  data?.purchaseQueued
    ? "inboxPanel.paidAndPurchaseQueued"
    : "inboxPanel.paidMarked"
