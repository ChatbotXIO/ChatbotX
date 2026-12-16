"use client"

import { useQuery } from "@tanstack/react-query"
import type { ComposerMedia } from "@/features/social-posts/lib/composer-state"
import { orpc } from "@/lib/orpc/query"
import { mediaOfUrl } from "../lib/guided-flow-state"

/** The images of one product, as files of a post (empty when there is no product), with its name and source catalog. */
export const useProductImages = (
  workspaceId: string,
  productId: string | null,
) => {
  const product = useQuery(
    orpc.productsAPI.listProductsAuthorizedAPI.queryOptions({
      enabled: productId !== null,
      input: {
        ids: productId ? [productId] : undefined,
        perPage: 1,
        workspaceId,
      },
    }),
  )
  const found = product.data?.data.find((item) => item.id === productId)
  const images: ComposerMedia[] = (found?.images ?? []).map((image) =>
    mediaOfUrl(image.url),
  )
  return {
    /** The Meta catalog the product came from: named when one of its images stops loading. */
    catalog: found?.importedFromCatalog ?? null,
    images,
    isLoading: product.isLoading,
    name: found?.name ?? null,
  }
}
