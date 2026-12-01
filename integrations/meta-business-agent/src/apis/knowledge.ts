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
  type Skill,
  type SkillInput,
  skillListSchema,
  skillSchema,
} from "../schemas"

const noContentSchema = z.undefined()
const BUSINESS_INFO_PATH = "agent_config/business_info"
const FAQ_PATH = "agent_config/faq"
const SKILLS_PATH = "agent_config/skills"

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
