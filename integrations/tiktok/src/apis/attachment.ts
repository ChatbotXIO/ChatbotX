import { rescue, throwBusinessApiError } from "../exception"
import { downloadImage } from "../lib/download-image"
import { createTiktokBusinessClient } from "../lib/http-client"
import type { BusinessApiResponse } from "../schema"

type UploadMediaResult = {
  media_id?: string
}

export const uploadAttachment = (
  accessToken: string,
  businessId: string,
  imageUrl: string,
  /** The image's name; without it TikTok gets an unnamed blob. */
  fileName?: string,
): Promise<string> =>
  rescue("business/message/media/upload", async () => {
    const blob = await downloadImage(imageUrl)

    const form = new FormData()
    form.append("business_id", businessId)
    form.append("file", blob, ...(fileName ? [fileName] : []))
    form.append("media_type", "IMAGE")

    const client = createTiktokBusinessClient(accessToken)
    const response = await client.postFormData<
      BusinessApiResponse<UploadMediaResult>
    >("business/message/media/upload/", form)

    if (response.code !== 0) {
      throwBusinessApiError(response, "TikTok media upload failed")
    }

    const mediaId = response.data?.media_id
    if (!mediaId) {
      throw new Error("No media_id in TikTok upload response")
    }
    return mediaId
  })
