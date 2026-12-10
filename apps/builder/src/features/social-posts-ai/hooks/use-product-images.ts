"use client"

import { useQuery } from "@tanstack/react-query"
import type { ComposerMedia } from "@/features/social-posts/lib/composer-state"
import { orpc } from "@/lib/orpc/query"
import { mediaOfUrl } from "../lib/guided-flow-state"

/** The images of one product, as files of a post; empty when there is no product. */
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
  const images: ComposerMedia[] = (
    product.data?.data.find((item) => item.id === productId)?.images ?? []
  ).map((image) => mediaOfUrl(image.url))
  return { images, isLoading: product.isLoading }
}
