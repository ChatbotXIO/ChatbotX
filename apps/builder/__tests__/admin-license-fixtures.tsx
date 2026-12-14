import type { LicenseOverview } from "@chatbotx.io/business/license/deployment"
import { NextIntlClientProvider } from "next-intl"
import type { ReactNode } from "react"
import { act } from "react"
import { createRoot } from "react-dom/client"
import messages from "../messages/en.json"

export const makeOverview = (
  patch: Partial<LicenseOverview["license"]> = {},
  rest: Partial<Omit<LicenseOverview, "license">> = {},
): LicenseOverview => ({
  installationId: "inst-1234",
  lastRefresh: null,
  online: true,
  limits: [],
  ...rest,
  license: {
    customerName: "Acme",
    daysRemaining: 30,
    delivery: "online",
    error: null,
    expiresAt: "2027-01-01T00:00:00.000Z",
    features: [],
    graceEndsAt: "2027-01-15T00:00:00.000Z",
    issuedAt: null,
    keyId: null,
    licenseEndsAt: "2027-01-01T00:00:00.000Z",
    licenseId: "lic-1",
    limitPolicies: null,
    limits: null,
    planName: "Growth",
    state: "valid",
    tier: null,
    ...patch,
  } as LicenseOverview["license"],
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

export const renderWithIntl = async (node: ReactNode) => {
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  await act(() => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        {node}
      </NextIntlClientProvider>,
    )
  })
  return {
    container,
    unmount: async () => {
      await act(() => {
        root.unmount()
        container.remove()
      })
    },
  }
}
