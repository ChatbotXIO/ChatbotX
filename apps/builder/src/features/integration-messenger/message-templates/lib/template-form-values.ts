import { isEditableMessengerTemplateStatus } from "@chatbotx.io/database/partials"
import { z } from "zod"
import {
  extractPlaceholders,
  type UpdateMessengerMessageTemplateRequest,
} from "../schema/mutation"

const storedButtonSchema = z.object({
  type: z.string().optional(),
  text: z.string().optional(),
  url: z.string().optional(),
  phone_number: z.string().optional(),
  example: z.array(z.string()).optional(),
})
const storedComponentSchema = z.object({
  type: z.string().optional(),
  format: z.string().optional(),
  text: z.string().optional(),
  example: z
    .object({
      header_text: z.array(z.string()).optional(),
      header_handle: z.array(z.string()).optional(),
      body_text: z.array(z.array(z.string())).optional(),
    })
    .optional(),
  buttons: z.array(storedButtonSchema).optional(),
})

/** The shape of a stored (Meta) component that the form can show. */
type StoredButton = z.infer<typeof storedButtonSchema>
type StoredComponent = z.infer<typeof storedComponentSchema>

const NAMED_PLACEHOLDER = /{{(?!\d+}})[^{}]*}}/
const HEADER_TYPE_BY_FORMAT: Record<
  string,
  Exclude<UpdateMessengerMessageTemplateRequest["headerType"], "none">
> = {
  TEXT: "text",
  IMAGE: "text_and_image",
}
const HTTP_URL = /^https?:\/\//i
const SUPPORTED_BUTTON_TYPES = new Set(["URL", "PHONE_NUMBER", "POSTBACK"])

const withExamples = (keys: string[], examples: string[] | undefined) =>
  keys.map((key, index) => ({ key, example: examples?.[index] ?? "" }))

/** `https://x.io/{{1}}` with example `https://x.io/abc` -> `abc`. */
const urlSuffixExample = (button: StoredButton): string => {
  const [prefix = ""] = (button.url ?? "").split("{{1}}")
  const example = button.example?.[0] ?? ""
  return example.startsWith(prefix) ? example.slice(prefix.length) : example
}

const toFormButton = (
  button: StoredButton,
): UpdateMessengerMessageTemplateRequest["buttons"][number] | null => {
  const type = button.type?.toUpperCase()
  const title = button.text ?? ""
  if (type === "PHONE_NUMBER") {
    return { type, title, phoneNumber: button.phone_number ?? "" }
  }
  if (type === "POSTBACK") {
    return { type, title }
  }
  if (type === "URL") {
    return {
      type,
      title,
      url: button.url ?? "",
      variables: button.url?.includes("{{1}}")
        ? [urlSuffixExample(button)]
        : [],
    }
  }
  return null
}

/**
 * The form values of a stored template, or null when the form cannot show it
 * without losing something (a FOOTER, a video or document header, a named
 * parameter, a quick-reply button): editing replaces every component on Meta,
 * so such a template is not offered for editing here.
 */
export function messengerTemplateComponentsToForm(
  components: unknown,
): UpdateMessengerMessageTemplateRequest | null {
  const parsed = z.array(storedComponentSchema).safeParse(components)
  if (!parsed.success) {
    return null
  }
  const list: StoredComponent[] = parsed.data
  const header = list.find((item) => item.type?.toUpperCase() === "HEADER")
  const body = list.find((item) => item.type?.toUpperCase() === "BODY")
  const buttons = list
    .filter((item) => item.type?.toUpperCase() === "BUTTONS")
    .flatMap((item) => item.buttons ?? [])
  const headerFormat = header?.format?.toUpperCase()
  const known = list.every((item) =>
    ["HEADER", "BODY", "BUTTONS"].includes(item.type?.toUpperCase() ?? ""),
  )
  const namedPlaceholder = (text: string | undefined) =>
    NAMED_PLACEHOLDER.test(text ?? "")
  if (
    !(body && known) ||
    (header && !(headerFormat && headerFormat in HEADER_TYPE_BY_FORMAT)) ||
    buttons.some(
      (button) => !SUPPORTED_BUTTON_TYPES.has(button.type?.toUpperCase() ?? ""),
    ) ||
    namedPlaceholder(header?.text) ||
    namedPlaceholder(body.text)
  ) {
    return null
  }
  const formButtons = buttons.map(toFormButton).filter((b) => b !== null)
  if (formButtons.length !== buttons.length) {
    return null
  }
  const headerText = header?.text ?? ""
  // A page-owned file handle is not a link the server can download: the form
  // then has no image and asks for one, instead of starting with a broken one.
  const storedHandle = header?.example?.header_handle?.[0]
  return {
    headerType:
      header && headerFormat ? HEADER_TYPE_BY_FORMAT[headerFormat] : "none",
    headerText,
    headerVariables: withExamples(
      extractPlaceholders(headerText),
      header?.example?.header_text,
    ),
    headerImageUrl:
      storedHandle && HTTP_URL.test(storedHandle) ? storedHandle : undefined,
    body: body.text ?? "",
    bodyVariables: withExamples(
      extractPlaceholders(body.text ?? ""),
      body.example?.body_text?.[0],
    ),
    buttons: formButtons,
  }
}

/**
 * Whether a template can be edited here: Meta lets its status be edited and the
 * form shows every component it has (editing replaces them all, so anything
 * the form cannot show would be lost). One rule for the list's Edit action and
 * the shared edit operation behind the app and the public API.
 */
export const canEditMessengerTemplate = (template: {
  status: string
  components: unknown
}): boolean =>
  isEditableMessengerTemplateStatus(template.status) &&
  messengerTemplateComponentsToForm(template.components) !== null
