import { downloadOutgoingFile } from "@chatbotx.io/utils/net/channel-media"

/** The workspace's image, as a blob that keeps the content type it was served with. */
export const downloadImage = async (imageUrl: string): Promise<Blob> => {
  const file = await downloadOutgoingFile({
    fail: (failure, cause) =>
      new Error(`Failed to fetch image: ${failure}`, { cause }),
    url: imageUrl,
  })
  if (!file.ok) {
    throw new Error(`Failed to fetch image: ${imageUrl}`)
  }
  return new Blob([file.bytes], { type: file.contentType ?? "" })
}
