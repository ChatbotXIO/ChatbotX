import {
  FILE_ROW_STATUSES,
  FILE_UPLOAD_ERROR_CODES,
  FILE_UPLOAD_STATUSES,
  WEBSITE_STATUSES,
} from "@chatbotx.io/business/meta-business-agent/constants"
import {
  KNOWLEDGE_FILE_EXTENSIONS,
  MAX_KNOWLEDGE_FILE_BYTES,
} from "@chatbotx.io/integration-meta-business-agent/constants"
import { z } from "zod"
import { RESOURCE_ID_PATTERN } from "./knowledge"

const MAX_URL_LENGTH = 2048
const MAX_URL_LIST = 100
const MAX_PATTERNS = 50
const MAX_FILE_NAME_LENGTH = 255

// ------------------------------------------------------------------ Websites

export const websiteIdShape = {
  websiteId: z
    .string()
    .regex(RESOURCE_ID_PATTERN)
    .describe(
      "Website id. Get it from metaBusinessAgent.listWebsites. Saving restarts the crawl.",
    ),
}

const urlField = (what: string) =>
  z
    .string()
    .min(1)
    .max(MAX_URL_LENGTH)
    .describe(
      `${what} Must be an https address without a user name or password, and a public one: addresses that resolve to a private network are refused.`,
    )

const patternList = (what: string) =>
  z
    .array(z.string().min(1).max(MAX_URL_LENGTH))
    .max(MAX_PATTERNS)
    .optional()
    .describe(`${what} Omit it for none.`)

/** Meta keeps these with either crawl, so a list of pages keeps them too. */
const crawlFilterShape = {
  includeSubdomains: patternList("Only read these subdomains."),
  includeUrlPatterns: patternList("Only read addresses matching these."),
  excludeSubdomains: patternList("Skip these subdomains."),
  excludeUrlPatterns: patternList("Skip addresses matching these."),
}

const wholeSiteWebsiteSchema = z.object({
  crawl: z
    .literal("wholeSite")
    .describe("Read the whole site, starting at `url`."),
  url: urlField("Where the crawl starts."),
  ...crawlFilterShape,
})

const onlyTheseUrlsWebsiteSchema = z.object({
  crawl: z
    .literal("onlyTheseUrls")
    .describe("Read only the pages listed in `urls`."),
  url: urlField("The site these pages belong to."),
  urls: z
    .array(urlField("One page to read."))
    .min(1)
    .max(MAX_URL_LIST)
    .describe("The pages to read, at least one."),
  ...crawlFilterShape,
})

/**
 * The input of a website create or update: `crawl` decides which fields apply.
 * `pathShape` adds the ids of the route (inbox, workspace, website) to both variants.
 */
export const websiteInput = <TShape extends z.ZodRawShape>(pathShape: TShape) =>
  z.discriminatedUnion("crawl", [
    wholeSiteWebsiteSchema.extend(pathShape),
    onlyTheseUrlsWebsiteSchema.extend(pathShape),
  ])

export const websiteResource = z.object({
  id: z.string(),
  url: z.string(),
  crawl: z.enum(["wholeSite", "onlyTheseUrls"]),
  status: z
    .enum(WEBSITE_STATUSES)
    .describe(
      "`waitingToStart` and `reading`: the crawl is running, check again in a few seconds. `stillReading`: Meta has been reading for over an hour; check the site opens publicly, or remove and add it again. `ready`: pages were read. `readyNoData`: the crawl finished but found nothing. `failed`: see `crawlError`.",
    ),
  crawlError: z.string().nullable(),
  pagesCrawled: z.number().int().nullable(),
  lastCrawledAt: z.coerce.date().nullable(),
  includeSubdomains: z.array(z.string()),
  includeUrlPatterns: z.array(z.string()),
  excludeSubdomains: z.array(z.string()),
  excludeUrlPatterns: z.array(z.string()),
  urls: z.array(z.string()),
})

export const listWebsitesResponse = z.object({
  websites: z.array(websiteResource),
})

// --------------------------------------------------------------------- Files

export const fileIdShape = {
  fileId: z
    .string()
    .regex(RESOURCE_ID_PATTERN)
    .describe("File id at Meta. Get it from metaBusinessAgent.listFiles (id)."),
}

export const uploadIdShape = {
  uploadId: z
    .string()
    .regex(RESOURCE_ID_PATTERN)
    .describe(
      "Upload id from metaBusinessAgent.createFileUpload (uploadId) or listFiles (uploadId).",
    ),
}

export const createFileUploadShape = {
  fileName: z
    .string()
    .min(1)
    .max(MAX_FILE_NAME_LENGTH)
    .describe(
      `File name with its extension: ${KNOWLEDGE_FILE_EXTENSIONS.join(", ")}.`,
    ),
  sizeBytes: z
    .number()
    .int()
    .min(1)
    .describe(
      `Exact size of the file in bytes, at most ${MAX_KNOWLEDGE_FILE_BYTES}. It must match the bytes you upload.`,
    ),
}

export const createdFileUploadResource = z.object({
  uploadId: z.string(),
  uploadUrl: z
    .string()
    .describe(
      "Send the file bytes here with a plain HTTP PUT (no extra headers needed), then call `completeFileUpload`.",
    ),
  expiresAt: z.coerce.date().describe("The URL stops working at this time."),
  maxBytes: z.number().int(),
})

export const fileUploadStateResource = z.object({
  uploadId: z.string(),
  status: z
    .enum(FILE_UPLOAD_STATUSES)
    .describe(
      "`awaitingUpload`: no bytes received yet. `queued` and `processing`: this platform is sending the file to Meta. `completed`: Meta has it (see `fileId`). `outcomeUnknown`: Meta may have it: call `checkFileUpload`. `failed`: see `errorCode`.",
    ),
  fileId: z.string().nullable().describe("Meta's file id once `completed`."),
  errorCode: z
    .enum(FILE_UPLOAD_ERROR_CODES)
    .nullable()
    .describe("Why a `failed` upload failed."),
})

const fileRowResource = z.object({
  id: z
    .string()
    .nullable()
    .describe("Meta's id; `null` while it is uploading."),
  uploadId: z
    .string()
    .nullable()
    .describe(
      "The upload record, when the file was uploaded through this API.",
    ),
  name: z.string(),
  source: z
    .enum(["chatbotx", "other"])
    .describe("`other`: added at Meta, outside this platform."),
  status: z
    .enum(FILE_ROW_STATUSES)
    .describe(
      "`added` only means Meta returned an id: Meta reports no reading status.",
    ),
  errorCode: z.enum(FILE_UPLOAD_ERROR_CODES).nullable(),
})

export const listFilesResponse = z.object({ files: z.array(fileRowResource) })
