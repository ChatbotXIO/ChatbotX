/** The public delete of an ad object (`ads.deleteEntity`): the object's own id in the path; its network and level are in the body. */
export const ADS_DELETE_ENTITY_PATH = "/v1/ads/entities/{id}"
/** The public copy of an ad object (`ads.duplicateEntity`). */
export const ADS_DUPLICATE_ENTITY_PATH = "/v1/ads/entities/duplicate"
/** The public bulk change of ad objects (`ads.bulkUpdateEntities`). */
export const ADS_BULK_UPDATE_ENTITIES_PATH = "/v1/ads/entities/bulk"
/** The public dry run of a bulk change (`ads.previewBulkChange`). */
export const ADS_PREVIEW_BULK_CHANGE_PATH = "/v1/ads/entities/bulk-preview"
