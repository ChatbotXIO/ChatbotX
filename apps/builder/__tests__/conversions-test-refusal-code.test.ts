// @vitest-environment node
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { MetaConversionsException } from "@chatbotx.io/integration-meta-conversions"
import { describe, expect, test } from "vitest"
import { browserTestRefusalCodeOf } from "@/features/conversions/lib/test-refusal-code"
import { refusalMessageKey } from "@/features/conversions/lib/test-refusal-labels"
import { CAPI_REQUEST_FAILED_CODE } from "@/features/meta-conversions/lib/surface-capi-error"

const { CapiTestEventError } = await import("@chatbotx.io/business")

describe("browserTestRefusalCodeOf", () => {
  test("a service refusal with a code of its own keeps it", () => {
    expect(
      browserTestRefusalCodeOf(
        new CapiTestEventError("sampleCustomerRequired"),
      ),
    ).toBe("sampleCustomerRequired")
  })

  test("Meta rejecting the test, raw or already surfaced, is the plain testEventFailed code", () => {
    const surfaced = new ChatbotXException(
      "(#100) Param user_data.page_scoped_user_id[0] must be a number",
      CAPI_REQUEST_FAILED_CODE,
      400,
    )
    const raw = new MetaConversionsException({
      httpStatusCode: 400,
      message: "(#100) raw Graph text",
    })

    expect(browserTestRefusalCodeOf(surfaced)).toBe("testEventFailed")
    expect(browserTestRefusalCodeOf(raw)).toBe("testEventFailed")
    expect(refusalMessageKey.testEventFailed).toBe(
      "conversions.send.refusals.testEventFailed",
    )
  })

  test("anything else has no code and is rethrown by the caller", () => {
    expect(browserTestRefusalCodeOf(new Error("db down"))).toBeNull()
    expect(
      browserTestRefusalCodeOf(new CapiTestEventError("capiDisconnected")),
    ).toBeNull()
  })
})
