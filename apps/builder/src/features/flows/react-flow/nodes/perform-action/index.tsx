import {
  nodeTypeSchema,
  performActionNodeDefaultFn,
  performActionNodeSchema,
} from "@chatbotx.io/flow-config"
import { ZapIcon } from "lucide-react"
import type { MenuData, TranslationFn } from "../types"
import { performActionMenus } from "./menu"

const performActionNodeConfig = (t: TranslationFn) => ({
  defaultFn: performActionNodeDefaultFn,
  icon: ZapIcon,
  label: t("flows.actions.performAction"),
  menus: (menuT: TranslationFn, menuData?: MenuData) =>
    performActionMenus(
      menuT,
      menuData?.beforeStep?.channel,
      menuData?.aiPlatform,
      menuData?.leadConnector,
    ),
  type: nodeTypeSchema.enum.performAction,
  validator: performActionNodeSchema,
})

export default performActionNodeConfig
