import { BUSINESS_URL } from "@chatbotx.io/integration-whatsapp/constants"
import { describe, expect, test } from "vitest"

import { buildMetaLinks } from "@/features/meta-business-agent/lib/meta-links"

describe("buildMetaLinks", () => {
  test("scopes the WhatsApp Manager link to the business and the WABA", () => {
    const { whatsappManager } = buildMetaLinks({
      businessId: "biz-1",
      wabaId: "waba-1",
    })

    const url = new URL(whatsappManager)
    expect(whatsappManager.startsWith(BUSINESS_URL)).toBe(true)
    expect(url.pathname).toBe("/latest/whatsapp_manager/phone_numbers")
    expect(url.searchParams.get("business_id")).toBe("biz-1")
    expect(url.searchParams.get("asset_id")).toBe("waba-1")
  })
})
