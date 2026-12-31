import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, test, vi } from "vitest"

const tenantSettings = vi.hoisted(() => ({
  current: {} as { policyUrl: string | null; termsOfServiceUrl: string | null },
}))
vi.mock("@/features/tenant", () => ({
  useTenantSettings: () => tenantSettings.current,
}))
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("@/hooks/use-current-theme", () => ({ useCurrentTheme: () => "light" }))

const { AcceptTermsAndPolicy } = await import(
  "../src/features/auth/components/shared"
)

const PLATFORM = {
  policyUrl: "https://chatbotx.io/privacy/",
  termsOfServiceUrl: "https://chatbotx.io/terms/",
}
const HOSTED = {
  policyUrl: "https://app.acme.test/legal/privacy",
  termsOfServiceUrl: "https://app.acme.test/legal/terms",
}
const OWN = {
  policyUrl: "https://acme.test/p",
  termsOfServiceUrl: "https://acme.test/t",
}

describe("AcceptTermsAndPolicy links", () => {
  test.each([
    ["hosted pages beat the agency's own links", HOSTED, OWN, HOSTED],
    ["own links when nothing is hosted", null, OWN, OWN],
    [
      "each own link decides on its own",
      null,
      { policyUrl: "https://acme.test/p", termsOfServiceUrl: null },
      {
        policyUrl: "https://acme.test/p",
        termsOfServiceUrl: PLATFORM.termsOfServiceUrl,
      },
    ],
    [
      "blank own links fall to the platform default",
      null,
      { policyUrl: "", termsOfServiceUrl: "" },
      PLATFORM,
    ],
    [
      "null own links fall to the platform default",
      null,
      { policyUrl: null, termsOfServiceUrl: null },
      PLATFORM,
    ],
  ])("%s", (_name, hosted, own, expected) => {
    tenantSettings.current = own
    const html = renderToStaticMarkup(
      <AcceptTermsAndPolicy hostedLinks={hosted} />,
    )

    expect(html).toContain(`href="${expected.termsOfServiceUrl}"`)
    expect(html).toContain(`href="${expected.policyUrl}"`)
  })
})
