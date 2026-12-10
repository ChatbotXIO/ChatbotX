import { maxLimit } from "@chatbotx.io/database/utils"
import { toSafeWebUrl } from "@chatbotx.io/utils/web-url"
import { ChatbotXException } from "../errors"
import { webshopService } from "../webshop/service"
import type { PageSources } from "./page-sources"
import { productFacts } from "./product-facts"

/** What a draft reads of a product: its facts, not its sales. */
export type StudioProduct = Omit<PageSources["products"][number], "unitsSold">

/**
 * One product the shop shows (workspace-scoped), with its first image and its
 * storefront link, or `null` when the shop no longer shows it (hidden or
 * deleted since the idea was suggested): the post is then written without the
 * product. Any other error is thrown. Units sold are left out: no prompt reads
 * them here. Both URLs are checked to be web URLs (`toSafeWebUrl`).
 */
export async function findStudioProduct(
  workspaceId: string,
  productId: string,
): Promise<{
  imageUrl: string | null
  linkUrl: string | null
  product: StudioProduct
} | null> {
  const detail = await webshopService
    .getProduct({ productId, workspaceId })
    .catch((error: unknown) => {
      if (error instanceof ChatbotXException && error.code === "notFound") {
        return null
      }
      throw error
    })
  if (!detail) {
    return null
  }
  return {
    imageUrl: toSafeWebUrl(detail.images[0]?.url),
    linkUrl: toSafeWebUrl(detail.productUrl),
    product: productFacts(detail),
  }
}

/**
 * The shop's current facts for several products in ONE read (a list page of
 * posts waiting for approval), by product id. A product the shop no longer
 * shows is absent from the map, as `findStudioProduct` answers `null` for it.
 */
export async function findStudioProductFacts(
  workspaceId: string,
  productIds: readonly string[],
): Promise<Map<string, StudioProduct>> {
  const ids = [...new Set(productIds)]
  if (ids.length === 0) {
    return new Map()
  }
  // The shop read pages at most `maxLimit` products whatever `perPage` asks, so a
  // longer list is read in chunks: a product beyond the first page must not read as gone.
  const chunks = Array.from(
    { length: Math.ceil(ids.length / maxLimit) },
    (_, index) => ids.slice(index * maxLimit, (index + 1) * maxLimit),
  )
  const pages = await Promise.all(
    chunks.map(
      async (chunk) =>
        await webshopService.listProducts({
          perPage: chunk.length,
          productIds: chunk,
          workspaceId,
        }),
    ),
  )
  return new Map(
    pages.flatMap((page) =>
      page.data.map((product) => {
        const facts = productFacts(product)
        return [facts.id, facts] as const
      }),
    ),
  )
}
