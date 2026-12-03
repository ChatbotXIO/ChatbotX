import { describe, expect, test } from "vitest"
import {
  createToolShape,
  listToolsResponse,
} from "@/features/meta-business-agent/schema/tools"

const tool = (path: string) => ({
  id: "t-1",
  name: "read_wiki_structure",
  description: "Get a list of documentation topics for a GitHub repository.",
  request: { method: "POST", path },
  requiresUserAuth: false,
  transformationSpec: null,
  userAuthAction: null,
})

describe("tool schemas", () => {
  test("a tool an MCP connection discovered has an empty path, and the list still validates", () => {
    expect(listToolsResponse.safeParse({ tools: [tool("")] }).success).toBe(
      true,
    )
  })

  test("a tool created here still needs a path", () => {
    const request = createToolShape.request

    expect(request.safeParse({ method: "POST", path: "" }).success).toBe(false)
    expect(request.safeParse({ method: "POST", path: "/a" }).success).toBe(true)
  })
})
