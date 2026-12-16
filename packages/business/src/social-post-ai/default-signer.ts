import {
  composeSignedText,
  socialPostSnippetService,
} from "../social-post-snippet/service"

/**
 * Ends a text with the workspace's default signature, like any new post made by
 * hand; texts stay as they are when there is none.
 */
export const defaultSigner = async (
  workspaceId: string,
): Promise<(text: string) => string> => {
  const signature = await socialPostSnippetService.signatureForNewPost({
    signatureId: undefined,
    workspaceId,
  })
  return (text) => (signature ? composeSignedText(text, signature) : text)
}
