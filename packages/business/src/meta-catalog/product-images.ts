import {
  UploadValidationError,
  uploader,
  uploadFileFromUrl,
} from "@chatbotx.io/filesystem"
import { toLogSafeError } from "@chatbotx.io/logger"
import { mapWithConcurrency } from "@chatbotx.io/utils"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import { isUrlOnHosts, META_MEDIA_HOSTS } from "@chatbotx.io/utils/live-media"
import { logger } from "../logger"
import { resolveTenantSettings } from "../platform/settings"
import { assertMetaCdnUrl } from "../publish-destination/avatar"
import { getPublicFileUrl } from "../utils"
import type { MetaCatalogImportProduct } from "./import.service"

const IMAGE_MAX_BYTES = 10 * 1024 * 1024
const COPY_CONCURRENCY = 5
/** One deadline for all pictures of an import page: a slow host cannot stall the import. */
const PAGE_DEADLINE_MS = 120_000

/** Query parameters that only sign or route a Meta link: they change on every read. */
const SIGNING_PARAM = /^(_nc_.*|oe|oh|ccb|edm)$/

/** The same picture keeps the same key across imports, so it is stored once. */
const imageKeyOf = (url: string): Promise<string> => {
  const { pathname, searchParams } = new URL(url)
  const stable = [...searchParams]
    .filter(([name]) => !SIGNING_PARAM.test(name))
    .map(([name, value]) => `${name}=${value}`)
    .sort()
  return sha256Hex([pathname, ...stable].join("\n"))
}

/** Any failed lookup reads as "not stored": the upload that follows reports a real outage. */
const isStored = async (path: string): Promise<boolean> => {
  try {
    await uploader.headObject(path)
    return true
  } catch {
    return false
  }
}

const copyImage = async (
  url: string,
  path: string,
  signal: AbortSignal,
): Promise<void> => {
  signal.throwIfAborted()
  if (await isStored(path)) {
    return
  }
  await uploadFileFromUrl(
    url,
    path,
    "public-read",
    IMAGE_MAX_BYTES,
    assertMetaCdnUrl,
    signal,
    ({ mimeType }) => {
      if (!mimeType.startsWith("image/")) {
        throw new UploadValidationError(
          "The catalog picture is not an image",
          "notAnImage",
        )
      }
      return {}
    },
  )
}

/**
 * Meta serves a catalog's uploaded pictures through signed links that stop
 * working after a few days. Copies those pictures to the workspace's storage
 * and returns the products pointing at the copies; pictures on the seller's
 * own site are left alone. A picture that cannot be copied keeps Meta's link:
 * the next import tries again.
 */
export const storeMetaHostedImages = async (
  workspaceId: string,
  products: MetaCatalogImportProduct[],
): Promise<MetaCatalogImportProduct[]> => {
  const urls = [
    ...new Set(
      products.flatMap((product) =>
        (product.images ?? [])
          .map((image) => image.url)
          .filter((url) => isUrlOnHosts(url, META_MEDIA_HOSTS)),
      ),
    ),
  ]
  if (urls.length === 0) {
    return products
  }
  const { storageUrl } = await resolveTenantSettings({ workspaceId })
  const signal = AbortSignal.timeout(PAGE_DEADLINE_MS)
  const results = await mapWithConcurrency(
    urls,
    COPY_CONCURRENCY,
    async (url) => {
      const path = `public/space/${workspaceId}/products/meta/${await imageKeyOf(url)}`
      await copyImage(url, path, signal)
      return getPublicFileUrl(path, storageUrl)
    },
  )
  const storedUrls = new Map<string, string>()
  let failed = 0
  let firstError: unknown
  for (const [index, result] of results.entries()) {
    const url = urls[index]
    if (result.status === "fulfilled" && url) {
      storedUrls.set(url, result.value)
    } else if (result.status === "rejected") {
      failed += 1
      firstError ??= result.reason
    }
  }
  if (failed > 0) {
    logger.warn(
      {
        err: toLogSafeError(firstError),
        failed,
        total: urls.length,
        workspaceId,
      },
      "Meta Catalog import kept some pictures on Meta's temporary links",
    )
  }
  return products.map((product) =>
    product.images
      ? {
          ...product,
          images: product.images.map((image) => ({
            ...image,
            url: storedUrls.get(image.url) ?? image.url,
          })),
        }
      : product,
  )
}
