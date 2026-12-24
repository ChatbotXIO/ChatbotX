import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, test } from "vitest"
import { getAccountRecommendations } from "../src/apis/recommendations"
import { DEFAULT_API_VERSION } from "../src/constants"

const BASE = `https://graph.facebook.com/${DEFAULT_API_VERSION}`

describe("getAccountRecommendations", () => {
  test("reads the documented items of every group; drops items naming no object", async () => {
    server.use(
      http.get(`${BASE}/act_9/recommendations`, () =>
        HttpResponse.json({
          data: [
            {
              recommendations: [
                {
                  recommendation_signature: "1234567",
                  type: "MUSIC",
                  object_ids: ["7656787679008", 2_345_678],
                  recommendation_content: {
                    lift_estimate: "Up to 3% more Traffic",
                    body: "2 of your ad sets have similar objectives",
                    opportunity_score_lift: "14",
                  },
                  url: "https://adsmanager.facebook.com/adsmanager/x",
                },
                { type: "EMPTY", object_ids: [] },
                "not an object",
              ],
            },
            { unexpected: true },
          ],
        }),
      ),
    )

    const { data, truncated } = await getAccountRecommendations({
      accessToken: "T",
      adAccountId: "act_9",
    })

    expect(truncated).toBe(false)
    expect(data).toEqual([
      {
        type: "MUSIC",
        objectIds: ["7656787679008", "2345678"],
        url: "https://adsmanager.facebook.com/adsmanager/x",
        body: "2 of your ad sets have similar objectives",
        liftEstimate: "Up to 3% more Traffic",
      },
    ])
  })
})
