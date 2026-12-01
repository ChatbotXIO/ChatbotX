import { describe, expect, test } from "vitest"
import {
  ChannelError,
  ChannelErrorCategory,
  withMetaGraphReadErrors,
} from "../src"

type Case = {
  title: string
  code: number
  subCode?: number
  status?: number
  category: ChannelErrorCategory
}

// What a background read may conclude from each Graph answer: only a clear
// rejection is permanent; transient and ambiguous answers stay retryable.
const CASES: Case[] = [
  {
    title: "auth (190)",
    code: 190,
    category: ChannelErrorCategory.AUTH_FAILED,
  },
  {
    title: "rate limit (4)",
    code: 4,
    category: ChannelErrorCategory.RATE_LIMITED,
  },
  {
    title: "business-use-case limit (80002)",
    code: 80_002,
    category: ChannelErrorCategory.RATE_LIMITED,
  },
  {
    title: "transient (2)",
    code: 2,
    status: 500,
    category: ChannelErrorCategory.NETWORK_ERROR,
  },
  {
    title: "unknown (1)",
    code: 1,
    category: ChannelErrorCategory.NETWORK_ERROR,
  },
  {
    title: "permission (10)",
    code: 10,
    category: ChannelErrorCategory.PERMISSION_DENIED,
  },
  {
    title: "does not exist or missing permission (100/33)",
    code: 100,
    subCode: 33,
    category: ChannelErrorCategory.UNKNOWN,
  },
  {
    title: "bare OAuthException outside the auth codes (code 5)",
    code: 5,
    status: 400,
    category: ChannelErrorCategory.UNKNOWN,
  },
]

describe("withMetaGraphReadErrors", () => {
  test.each(CASES)("maps $title", async ({
    category,
    code,
    status,
    subCode,
  }) => {
    const raw = new Error("raw")
    const mapped = new ChannelError("e", ChannelErrorCategory.UNKNOWN, {
      code,
      httpStatusCode: status ?? 400,
      subCode: subCode ?? null,
    })

    const error = await withMetaGraphReadErrors(
      () => Promise.reject(raw),
      () => mapped,
    ).catch((e: unknown) => e as ChannelError)

    expect(error.category).toBe(category)
    expect(error.getOriginError()).toBe(raw)
  })

  test("returns the read's result unchanged on success", async () => {
    const page = { items: [], nextCursor: null }

    await expect(
      withMetaGraphReadErrors(
        () => Promise.resolve(page),
        () => new ChannelError("e", ChannelErrorCategory.UNKNOWN),
      ),
    ).resolves.toBe(page)
  })

  test("downgrades a NOT_FOUND ChannelError from the read to UNKNOWN", async () => {
    const notFound = new ChannelError("gone", ChannelErrorCategory.NOT_FOUND, {
      code: 100,
    })

    await expect(
      withMetaGraphReadErrors(
        () => Promise.reject(notFound),
        () => {
          throw new Error("the integration mapper must not run")
        },
      ),
    ).rejects.toMatchObject({
      category: ChannelErrorCategory.UNKNOWN,
      message: "gone",
    })
  })

  test("passes any other ChannelError through unchanged", async () => {
    const rateLimited = new ChannelError(
      "slow",
      ChannelErrorCategory.RATE_LIMITED,
    )

    await expect(
      withMetaGraphReadErrors(
        () => Promise.reject(rateLimited),
        () => new ChannelError("x", ChannelErrorCategory.UNKNOWN),
      ),
    ).rejects.toBe(rateLimited)
  })
})
