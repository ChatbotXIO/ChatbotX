import { ChatbotXException } from "../errors"

/** Every failure the lead signal operations throw, by code. */
export const adsLeadSignalErrors = {
  signalNotFound: {
    code: "adsLeadSignalNotFound",
    status: 404,
    message: "Lead signal not found in this workspace",
  },
  signalNotRetryable: {
    code: "adsLeadSignalNotRetryable",
    status: 409,
    message:
      "Only a signal that failed can be retried; a sent, waiting, expired or skipped one cannot",
  },
  signalTooOld: {
    code: "adsLeadSignalTooOld",
    status: 409,
    message:
      "This signal is too old for the network to use, so it is expired and cannot be retried",
  },
  signalLeadErased: {
    code: "adsLeadSignalLeadErased",
    status: 409,
    message: "The lead was erased, so its signal is never sent",
  },
  networkNotAvailable: {
    code: "adsLeadSignalNetworkNotAvailable",
    status: 409,
    message:
      "Lead status cannot be sent to this network yet; the answer says what it needs",
  },
  stageNotSupported: {
    code: "adsLeadSignalStageNotSupported",
    status: 422,
    message: "This network does not take that lead stage",
  },
  accountNotConnected: {
    code: "adsLeadSignalAccountNotConnected",
    status: 409,
    message:
      "That ad account is not the connected Google Ads account of this workspace",
  },
  actionNotUsable: {
    code: "adsLeadSignalActionNotUsable",
    status: 422,
    message:
      "That conversion action cannot receive conversions; pick one from `ads.listLeadSignalDestinations`",
  },
  sameActionForStages: {
    code: "adsLeadSignalSameActionForStages",
    status: 422,
    message:
      "Qualified and converted need different conversion actions, or Google cannot tell them apart",
  },
  noClickToTest: {
    code: "adsLeadSignalNoClickToTest",
    status: 409,
    message:
      "There is no lead with a click id of this account to test with; pass `clickId` or wait for a lead",
  },
  stageNotSet: {
    code: "adsLeadSignalStageNotSet",
    status: 409,
    message: "That stage is not set up for this ad account",
  },
} as const

export const adsLeadSignalException = (
  key: keyof typeof adsLeadSignalErrors,
): ChatbotXException => {
  const { code, status, message } = adsLeadSignalErrors[key]
  return new ChatbotXException(message, code, status)
}
