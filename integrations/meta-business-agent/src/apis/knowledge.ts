import { z } from "zod"
import {
  type MetaBusinessAgentCredentials,
  metaBusinessAgentClient,
} from "../lib/http-client"
import { pathSegment } from "../lib/path-segment"
import {
  type BusinessInfo,
  type BusinessInfoInput,
  businessInfoSchema,
  type Faq,
  type FaqInput,
  faqListSchema,
  faqSchema,
  type KnowledgeFile,
  knowledgeFileListSchema,
  knowledgeFileSchema,
  type Skill,
  type SkillInput,
  skillListSchema,
  skillSchema,
  type Website,
  type WebsiteInput,
  websiteListSchema,
  websiteSchema,
} from "../schemas"

const noContentSchema = z.undefined()
const BUSINESS_INFO_PATH = "agent_config/business_info"
const FAQ_PATH = "agent_config/faq"
const SKILLS_PATH = "agent_config/skills"
const WEBSITES_PATH = "agent_config/websites"
const FILES_PATH = "agent_config/files"

export const getBusinessInfo = (
  credentials: MetaBusinessAgentCredentials,
): Promise<BusinessInfo> =>
  metaBusinessAgentClient.request(businessInfoSchema, {
    ...credentials,
    method: "get",
    path: BUSINESS_INFO_PATH,
  })

/**
 * Creates or overwrites the singleton. Verified live: an omitted field is kept, `null` is
 * a 400, `""` clears a top-level field but is ignored inside `contact_info`.
 * Callers merge their change into the current value first and send every field.
 */
export const putBusinessInfo = (
  credentials: MetaBusinessAgentCredentials,
  info: BusinessInfoInput,
): Promise<BusinessInfo> =>
  metaBusinessAgentClient.request(businessInfoSchema, {
    ...credentials,
    method: "put",
    path: BUSINESS_INFO_PATH,
    json: info,
  })

/** Resets the whole object to defaults (the only way to empty a `contact_info` field). */
export const deleteBusinessInfo = (
  credentials: MetaBusinessAgentCredentials,
): Promise<void> =>
  metaBusinessAgentClient.request(noContentSchema, {
    ...credentials,
    method: "delete",
    path: BUSINESS_INFO_PATH,
  })

export const listFaqs = (
  credentials: MetaBusinessAgentCredentials,
): Promise<Faq[]> =>
  metaBusinessAgentClient.request(faqListSchema, {
    ...credentials,
    method: "get",
    path: FAQ_PATH,
  })

export const createFaq = (
  credentials: MetaBusinessAgentCredentials,
  input: FaqInput,
): Promise<Faq> =>
  metaBusinessAgentClient.request(faqSchema, {
    ...credentials,
    method: "post",
    path: FAQ_PATH,
    json: input,
  })

/** An update can return a new id; always use the one from the response. */
export const updateFaq = async (
  credentials: MetaBusinessAgentCredentials,
  faqId: string,
  input: FaqInput,
): Promise<Faq> =>
  metaBusinessAgentClient.request(faqSchema, {
    ...credentials,
    method: "put",
    path: `${FAQ_PATH}/${pathSegment(faqId)}`,
    json: input,
  })

export const deleteFaq = async (
  credentials: MetaBusinessAgentCredentials,
  faqId: string,
): Promise<void> =>
  metaBusinessAgentClient.request(noContentSchema, {
    ...credentials,
    method: "delete",
    path: `${FAQ_PATH}/${pathSegment(faqId)}`,
  })

export const listSkills = (
  credentials: MetaBusinessAgentCredentials,
): Promise<Skill[]> =>
  metaBusinessAgentClient.request(skillListSchema, {
    ...credentials,
    method: "get",
    path: SKILLS_PATH,
  })

export const createSkill = (
  credentials: MetaBusinessAgentCredentials,
  input: Required<SkillInput>,
): Promise<Skill> =>
  metaBusinessAgentClient.request(skillSchema, {
    ...credentials,
    method: "post",
    path: SKILLS_PATH,
    json: input,
  })

export const updateSkill = async (
  credentials: MetaBusinessAgentCredentials,
  skillId: string,
  input: SkillInput,
): Promise<Skill> =>
  metaBusinessAgentClient.request(skillSchema, {
    ...credentials,
    method: "put",
    path: `${SKILLS_PATH}/${pathSegment(skillId)}`,
    json: input,
  })

export const deleteSkill = async (
  credentials: MetaBusinessAgentCredentials,
  skillId: string,
): Promise<void> =>
  metaBusinessAgentClient.request(noContentSchema, {
    ...credentials,
    method: "delete",
    path: `${SKILLS_PATH}/${pathSegment(skillId)}`,
  })

export const listWebsites = (
  credentials: MetaBusinessAgentCredentials,
): Promise<Website[]> =>
  metaBusinessAgentClient.request(websiteListSchema, {
    ...credentials,
    method: "get",
    path: WEBSITES_PATH,
  })

export const getWebsite = async (
  credentials: MetaBusinessAgentCredentials,
  websiteId: string,
): Promise<Website> =>
  metaBusinessAgentClient.request(websiteSchema, {
    ...credentials,
    method: "get",
    path: `${WEBSITES_PATH}/${pathSegment(websiteId)}`,
  })

/** Starts in `pending`; Meta accepts any URL here (it does not check the host). */
export const createWebsite = (
  credentials: MetaBusinessAgentCredentials,
  input: WebsiteInput,
): Promise<Website> =>
  metaBusinessAgentClient.request(websiteSchema, {
    ...credentials,
    method: "post",
    path: WEBSITES_PATH,
    json: input,
  })

/** Saving restarts the crawl (status goes back to `pending`); send every field. */
export const updateWebsite = async (
  credentials: MetaBusinessAgentCredentials,
  websiteId: string,
  input: WebsiteInput,
): Promise<Website> =>
  metaBusinessAgentClient.request(websiteSchema, {
    ...credentials,
    method: "put",
    path: `${WEBSITES_PATH}/${pathSegment(websiteId)}`,
    json: input,
  })

/** Deleting twice is a 500 (not a 404): treat a 5xx as unknown and re-list. */
export const deleteWebsite = async (
  credentials: MetaBusinessAgentCredentials,
  websiteId: string,
): Promise<void> =>
  metaBusinessAgentClient.request(noContentSchema, {
    ...credentials,
    method: "delete",
    path: `${WEBSITES_PATH}/${pathSegment(websiteId)}`,
  })

/** Uploading goes through `node/file-upload`, which is Node-only. */
export const listFiles = (
  credentials: MetaBusinessAgentCredentials,
): Promise<KnowledgeFile[]> =>
  metaBusinessAgentClient.request(knowledgeFileListSchema, {
    ...credentials,
    method: "get",
    path: FILES_PATH,
  })

export const getFile = async (
  credentials: MetaBusinessAgentCredentials,
  fileId: string,
): Promise<KnowledgeFile> =>
  metaBusinessAgentClient.request(knowledgeFileSchema, {
    ...credentials,
    method: "get",
    path: `${FILES_PATH}/${pathSegment(fileId)}`,
  })

/** A second delete is a 404 (`notFound`). */
export const deleteFile = async (
  credentials: MetaBusinessAgentCredentials,
  fileId: string,
): Promise<void> =>
  metaBusinessAgentClient.request(noContentSchema, {
    ...credentials,
    method: "delete",
    path: `${FILES_PATH}/${pathSegment(fileId)}`,
  })
