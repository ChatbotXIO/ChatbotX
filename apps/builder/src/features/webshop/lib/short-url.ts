import { buildShortLinkUrl } from "@/lib/short-link"

/** The shop page a short link opens, as `webshop.getLink` names it. */
export type ShopShortLinkTarget = {
  page?: "cart" | "categories" | null
  productId?: string | null
  vendorId?: string | null
  categoryId?: string | null
}

/** `/products/<id>`, `/cart`, `/categories`, or "" for the front page. */
const shopPagePath = (target: ShopShortLinkTarget): string => {
  if (target.productId) {
    return `/products/${encodeURIComponent(target.productId)}`
  }
  return target.page ? `/${target.page}` : ""
}

/**
 * The short form of a shop bot-button link:
 * `<short origin>/sp/{{shop_code:<workspaceId>}}[/cart | /categories |
 * /products/<id>][?vendor=…&category=…]`. `{{shop_code:…}}` is filled per
 * contact when a flow sends it; `/sp/` then redirects to the full shop link
 * with a freshly signed `{{shop_token}}`.
 */
export const buildShopShortUrl = (
  workspaceId: string,
  target: ShopShortLinkTarget = {},
): string => {
  const pagePath = shopPagePath(target)
  const query = new URLSearchParams()
  if (target.vendorId) {
    query.set("vendor", target.vendorId)
  }
  if (target.categoryId) {
    query.set("category", target.categoryId)
  }
  const search = query.size ? `?${query.toString()}` : ""
  return `${buildShortLinkUrl("shop", workspaceId)}${pagePath}${search}`
}
