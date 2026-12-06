import { z } from "zod"
import { allTimezoneCodes } from "./types"

const timezoneCodes = new Set(allTimezoneCodes)

const workspaceIdField = z
  .string()
  .describe(
    "Workspace id, returned as `id` by `workspaces.create` or `workspaces.list`.",
  )

export const createWorkspaceRequest = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe(
      "Workspace name — typically one per private client. Store the returned `id` against your own client id; it is the key for every later call.",
    ),
  timezone: z
    .string()
    .refine((value) => timezoneCodes.has(value), {
      message: "Must be an IANA timezone such as Asia/Ho_Chi_Minh",
    })
    .optional()
    .describe("IANA timezone. Defaults to UTC."),
})

export const getWorkspaceRequest = z.object({ id: workspaceIdField })

export const renameWorkspaceRequest = z.object({
  id: workspaceIdField,
  name: z.string().trim().min(1).max(100).describe("New workspace name."),
})

export const listWorkspacesRequest = z.object({
  cursor: z
    .string()
    .optional()
    .describe("`nextCursor` from the previous page."),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(50)
    .describe("Workspaces per page, up to 100."),
})
