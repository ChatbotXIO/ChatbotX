import { uploadAttachment } from "../../../apis/attachment"
import type { TiktokSendMessageRequest } from "../../../schema"

export const uploadAndBuildImagePayload = async (
  accessToken: string,
  businessId: string,
  conversationId: string,
  imageUrl: string,
  fileName?: string,
): Promise<TiktokSendMessageRequest> => {
  const mediaId = await uploadAttachment(
    accessToken,
    businessId,
    imageUrl,
    // Without a name the flow-step call keeps its 3-argument form.
    ...(fileName ? [fileName] : []),
  )
  return {
    business_id: businessId,
    recipient_type: "CONVERSATION",
    recipient: conversationId,
    message_type: "IMAGE",
    image: { media_id: mediaId },
  }
}
