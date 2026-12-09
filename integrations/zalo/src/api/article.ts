import { z } from "zod"
import { ZALO_API_ENDPOINTS, ZALO_ARTICLE_PAGE_MAX } from "../constants"
import { handleZaloError } from "../lib/exception"
import { ZaloHttpClient } from "../lib/http-client"
import type { ZaloAuthValue } from "../schema/definition"

/**
 * One article of the OA as `article/getslice` and `article/getdetail` report
 * it. Every field but the id is optional: Zalo's reference does not list the
 * response fields, so a missing one is read as "not reported" rather than
 * failing the whole page. Checked against a real OA: the article's public
 * link is `link_view` (`https://post.oa.zalo.me/d/<pageId>?id=<id>&pageId=…`).
 */
export const zaloArticleSchema = z.looseObject({
  id: z.union([z.string(), z.number()]).transform(String),
  type: z.string().nullish(),
  title: z.string().nullish(),
  description: z.string().nullish(),
  status: z.string().nullish(),
  link_view: z.string().nullish(),
  thumb: z.string().nullish(),
  cover: z
    .looseObject({ photo_url: z.string().nullish() })
    .nullish()
    .catch(null),
  total_view: z.number().nullish(),
  total_share: z.number().nullish(),
  create_date: z.number().nullish(),
})
export type ZaloArticle = z.infer<typeof zaloArticleSchema>

const articleListResponseSchema = z.looseObject({
  data: z
    .looseObject({
      medias: z.array(z.unknown()).nullish(),
      total: z.number().nullish(),
    })
    .nullish(),
})

const articleDetailResponseSchema = z.looseObject({
  data: z.unknown(),
})

/** Keeps the articles that parse; a malformed one is skipped, not fatal. */
const parseArticles = (items: unknown[]): ZaloArticle[] =>
  items.flatMap((item) => {
    const parsed = zaloArticleSchema.safeParse(item)
    return parsed.success ? [parsed.data] : []
  })

/**
 * One page of the OA's normal articles (not videos), newest first. `total` is
 * the count Zalo reports for the whole list, when it reports one.
 */
export const listZaloArticles = (
  auth: ZaloAuthValue,
  input: { offset: number; limit: number },
): Promise<{ articles: ZaloArticle[]; total: number | null }> =>
  handleZaloError("List articles", async () => {
    const client = ZaloHttpClient.createAuthenticatedClient(
      auth.tokens.accessToken,
    )
    const limit = Math.min(Math.max(input.limit, 1), ZALO_ARTICLE_PAGE_MAX)
    const params = new URLSearchParams({
      offset: String(input.offset),
      limit: String(limit),
      type: "normal",
    })
    const response = articleListResponseSchema.parse(
      await client.get<unknown>(`${ZALO_API_ENDPOINTS.ARTICLE.LIST}?${params}`),
    )
    return {
      articles: parseArticles(response.data?.medias ?? []),
      total: response.data?.total ?? null,
    }
  })

/** One article of the OA by its id. */
export const getZaloArticle = (
  auth: ZaloAuthValue,
  articleId: string,
): Promise<ZaloArticle> =>
  handleZaloError("Get article", async () => {
    const client = ZaloHttpClient.createAuthenticatedClient(
      auth.tokens.accessToken,
    )
    const params = new URLSearchParams({ id: articleId })
    const response = articleDetailResponseSchema.parse(
      await client.get<unknown>(
        `${ZALO_API_ENDPOINTS.ARTICLE.DETAIL}?${params}`,
      ),
    )
    return zaloArticleSchema.parse(response.data)
  })
