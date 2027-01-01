import {
  fileService,
  isPlatformAdmin,
  resolveTenantSettings,
  resolveTenantSettingsByDomain,
} from "@chatbotx.io/business"
import { fileContextTypes, uploadTypes } from "@chatbotx.io/database/partials"
import { toStoredContentHeaders, uploader } from "@chatbotx.io/filesystem"
import { encodeStorageKey } from "@chatbotx.io/filesystem/storage-key"
import { type NextRequest, NextResponse } from "next/server"
import { presignImportUploadRequest } from "@/features/import/schema/presign"
import { assertWorkspacePermission } from "@/lib/auth/assert-workspace-super-admin"
import {
  assertCurrentUserCanAccessChatbot,
  getCurrentUser,
  getCurrentUserId,
} from "@/lib/auth/utils"
import { getDomainFromHeader } from "@/lib/domain"
import { serverErrorHandler } from "@/lib/errors/server-handler"
import { safeJsonParse } from "@/lib/serialize"
import { getUploadHandler } from "@/lib/upload/handlers"
import { loadServableWorkspace } from "@/lib/workspace/load-servable-workspace"

export async function POST(req: NextRequest) {
  try {
    const body = await safeJsonParse(req)
    const input = presignImportUploadRequest.parse(body)

    const userId = await getCurrentUserId()
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    let storageUrl: string

    if (input.workspaceId) {
      await assertCurrentUserCanAccessChatbot(input.workspaceId)

      // Membership alone is not enough: a scheduled-for-deletion (or already
      // purged) workspace must not accumulate new storage objects and File rows
      // that the purge cron has no chance of cleaning up.
      const { servable } = await loadServableWorkspace(input.workspaceId)
      if (!servable) {
        return NextResponse.json(
          { error: "Workspace deletion scheduled" },
          { status: 403 },
        )
      }

      // Ads-creative uploads need the `ads` permission, the one that gates
      // creating the ad they feed (a super admin always has it) — membership
      // alone (this route's default) would be a real authz downgrade.
      // Gate on `subType` too, not just `type`: a member could otherwise send
      // `type: "generic"` + `subType: "adsCampaignCreative"` and mint a File
      // row that later passes the create-time ownership preflight.
      const targetsAdsCreative =
        input.type === uploadTypes.enum.adsCampaignCreative ||
        input.subType === uploadTypes.enum.adsCampaignCreative
      if (targetsAdsCreative) {
        await assertWorkspacePermission(input.workspaceId, "ads")
      }

      ;({ storageUrl } = await resolveTenantSettings({
        workspaceId: input.workspaceId,
      }))
    } else {
      if (input.type === "import") {
        return NextResponse.json(
          { error: "workspaceId is required for import uploads" },
          { status: 400 },
        )
      }

      // A user's own avatar is scoped to their own storage namespace by
      // genericHandler (public/platform/${userId}/...), so any authenticated
      // user may upload one without the platform-admin gate that otherwise
      // protects workspace-less uploads (e.g. platform branding assets).
      const isOwnAvatarUpload = input.path?.startsWith("avatar/")
      if (isOwnAvatarUpload) {
        if (!input.mimeType.startsWith("image/")) {
          return NextResponse.json(
            { error: "Avatar uploads must be an image" },
            { status: 400 },
          )
        }
      } else {
        const user = await getCurrentUser()
        if (!(user && (await isPlatformAdmin(user)))) {
          return NextResponse.json({ error: "Forbidden" }, { status: 403 })
        }
      }
      const domain = await getDomainFromHeader()
      ;({ storageUrl } = await resolveTenantSettingsByDomain(domain))
    }

    const handlerInput = { ...input, userId }

    const handler = getUploadHandler(input.type)
    const result = handler(handlerInput)

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error },
        { status: result.status },
      )
    }

    const { path } = result

    // The link accepts only the type the file is stored with; the client must
    // send it back as `headers`. The `File` row keeps the type that was declared.
    const { ContentType: contentType } = toStoredContentHeaders({
      contentType: input.mimeType,
    })
    const presignedPostUrl = await uploader.getPresignedUpload(path, {
      contentType,
    })
    const publicUrl = new URL(encodeStorageKey(path), storageUrl).toString()

    const file = await fileService.createPending({
      workspaceId: input.workspaceId ?? null,
      userId,
      contextType:
        input.type === "import"
          ? fileContextTypes.enum.import
          : fileContextTypes.enum.generic,
      subType: input.subType,
      path,
      fileName: input.fileName,
      mimeType: input.mimeType,
    })

    return NextResponse.json({
      fileId: file.id,
      presignedPostUrl,
      publicUrl,
      path,
      headers: { "Content-Type": contentType },
    })
  } catch (error) {
    return serverErrorHandler(error)
  }
}
