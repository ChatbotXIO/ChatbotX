/**
 * The id the Page feed lists a post by and the `feed` webhook reports its
 * comments by: `{page-id}_{post-id}`. A Video node (a video, reel or broadcast)
 * answers `post_id` without the page part (read on a real Page, 2026-12-16),
 * and Graph refuses a post read by that bare id.
 */
export const pagePostId = (pageId: string, postId: string): string =>
  postId.includes("_") ? postId : `${pageId}_${postId}`
