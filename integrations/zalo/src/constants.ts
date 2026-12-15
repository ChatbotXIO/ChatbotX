export const MAX_BUTTONS = 5

export const TOKEN_EXPIRED_CODE = -1001

// API Base URLs
export const ZALO_OAUTH_BASE_URL = "https://oauth.zaloapp.com"
export const ZALO_API_BASE_URL = "https://openapi.zalo.me"
/** Zalo Notification Service (ZNS): template messages sent to a phone number. */
export const ZALO_BUSINESS_API_BASE_URL = "https://business.openapi.zalo.me"

/** Most articles one `article/getslice` call returns. */
export const ZALO_ARTICLE_PAGE_MAX = 10

// API Endpoints
export const ZALO_API_ENDPOINTS = {
  ZNS: {
    SEND_TEMPLATE: "message/template",
    LIST_TEMPLATES: "template/all",
    TEMPLATE_INFO: "template/info/v2",
  },
  AUTH: {
    PERMISSION: "/v4/oa/permission",
    ACCESS_TOKEN: "v4/oa/access_token",
  },
  OA: {
    GET_PROFILE: "v2.0/oa/getoa",
    GET_USER_PROFILE: "v3.0/oa/user/detail",
    SEND_MESSAGE: "v3.0/oa/message/cs",
    UPLOAD_IMAGE: "v2.0/oa/upload/image",
    UPLOAD_FILE: "v2.0/oa/upload/file",
    UPLOAD_GIF: "v2.0/oa/upload/gif",
    TAG_FOLLOWER: "v2.0/oa/tag/tagfollower",
    RM_FOLLOWER_FROM_TAG: "v2.0/oa/tag/rmfollowerfromtag",
    LIST_TAGS: "v2.0/oa/tag/gettagsofoa",
    RM_TAG: "v2.0/oa/tag/rmtag",
  },
  ARTICLE: {
    LIST: "v2.0/article/getslice",
    DETAIL: "v2.0/article/getdetail",
  },
} as const
