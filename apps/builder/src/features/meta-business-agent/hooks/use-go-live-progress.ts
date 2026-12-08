import { useEffect, useState } from "react"
import { LAST_GO_LIVE_STEP, type RoutingVerification } from "../lib/go-live"

export type GoLiveProgress = {
  step: number
  verification: RoutingVerification
  goTo: (step: number) => void
  setVerification: (verification: RoutingVerification) => void
}

/**
 * The go-live dialog's place and its routing check, kept by the panel so
 * closing the dialog (to add a test number) does not lose them.
 */
export const useGoLiveProgress = (isOn: boolean): GoLiveProgress => {
  const [step, setStep] = useState(0)
  const [verification, setVerification] = useState<RoutingVerification>({
    status: "notChecked",
  })
  // Turning the agent off voids the routing check: it must be done again.
  useEffect(() => {
    if (!isOn) {
      setVerification({ status: "notChecked" })
    }
  }, [isOn])
  return {
    step,
    verification,
    goTo: (next) => setStep(Math.min(Math.max(next, 0), LAST_GO_LIVE_STEP)),
    setVerification,
  }
}
