import { HttpResponse, http } from "msw"
import { describe, expect, test } from "vitest"
import { getBudgets, setBudgets } from "../src/apis/budget"
import { credentials, entityUrl, fixture, useMswServer } from "./support/server"

const server = useMswServer()

describe("budget", () => {
  test("getBudgets reads an empty set as no limit", async () => {
    server.use(
      http.get(entityUrl("agent_budget"), () =>
        HttpResponse.json(fixture("budget-empty")),
      ),
    )
    await expect(getBudgets(credentials)).resolves.toEqual({ budgets: [] })
  })

  test("getBudgets parses an ai_turn budget without dates", async () => {
    server.use(
      http.get(entityUrl("agent_budget"), () =>
        HttpResponse.json(fixture("budget-ai-turn")),
      ),
    )
    const { budgets } = await getBudgets(credentials)
    expect(budgets).toEqual([
      {
        budget_id: "<id>",
        unit_type: "ai_turn",
        time_window: "one_day",
        max_budget: 500,
      },
    ])
  })

  test("setBudgets posts the whole set as { budgets } and leaves absent dates out", async () => {
    let body: unknown
    let method = ""
    server.use(
      http.post(entityUrl("agent_budget"), async ({ request }) => {
        method = request.method
        body = await request.json()
        return HttpResponse.json(fixture("budget-ai-turn"))
      }),
    )
    const input = [
      {
        unit_type: "ai_turn" as const,
        time_window: "one_day" as const,
        max_budget: 500,
      },
      {
        budget_id: "b1",
        unit_type: "token" as const,
        time_window: "seven_days" as const,
        max_budget: 9,
        start_date: "2026-12-02",
        end_date: "2026-12-05",
      },
    ]
    await setBudgets(credentials, input)
    expect(method).toBe("POST")
    expect(body).toEqual({ budgets: input })
    expect(JSON.stringify(body)).not.toContain("null")
  })

  test("an empty set clears every budget", async () => {
    let body: unknown
    server.use(
      http.post(entityUrl("agent_budget"), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json(fixture("budget-empty"))
      }),
    )
    await setBudgets(credentials, [])
    expect(body).toEqual({ budgets: [] })
  })

  test.each([
    "error-budget-duplicate",
    "error-budget-start-without-end",
    "error-budget-too-long",
    "error-budget-zero",
  ])("%s is a definite invalidRequest", async (name) => {
    server.use(
      http.post(entityUrl("agent_budget"), () =>
        HttpResponse.json(fixture(name), { status: 400 }),
      ),
    )
    await expect(setBudgets(credentials, [])).rejects.toMatchObject({
      code: "invalidRequest",
      outcomeUnknown: false,
    })
  })
})
