import type { AdsConversionRuleValueSource } from "@chatbotx.io/database/schema"
import type { AdsConversionRuleModel } from "@chatbotx.io/database/types"
import { sendConversionEvent } from "@chatbotx.io/integration-meta-conversions"
import { notFoundException } from "../errors"
import { capiDatasetProvisioner } from "../meta-conversions/dataset-provisioner"
import { findEventIntegration } from "../meta-conversions/delivery"
import { MetaConversionsRequestError } from "../meta-conversions/errors"
import { metaConversionsService } from "../meta-conversions/service"
import {
  ADS_INTEGRATION_FK_BY_CHANNEL,
  isAdsEligibleChannel,
} from "./channel-fields"
import { adsConversionEventTypeConfig } from "./event-type-config"
import {
  type TestAdsConversionRuleInput,
  testAdsConversionRuleInput,
} from "./schema"
import { adsConversionService } from "./service"

/** The value a rule of each value source would send, for its test. */
const testValueByValueSource = {
  none: () => null,
  fixed: (rule) => rule.value,
  // A test has no order from which to take a total and currency.
  orderTotal: () => null,
} satisfies Record<
  AdsConversionRuleValueSource,
  (rule: AdsConversionRuleModel) => string | null
>

/** What a rule would report, as a Test Events sample: its event and the value it sends. */
function ruleTestSample(rule: AdsConversionRuleModel) {
  const { metaEventName } = adsConversionEventTypeConfig[rule.eventType]
  const value = testValueByValueSource[rule.valueSource](rule)
  return value && rule.currency
    ? { eventName: metaEventName, value, currency: rule.currency }
    : { eventName: metaEventName }
}

/**
 * Sends the rule's event to Meta's Test Events for one contact, with the code of
 * this request (never stored): what the rule would report, so the seller can see
 * it arrive. Nothing is recorded as a conversion. Returns the contact the test
 * was about, never a messaging id.
 */
export async function testAdsConversionRule(
  input: TestAdsConversionRuleInput,
  options: {
    assertContactAccess?: (contactId: string) => Promise<void>
    canMatchByEmailOrPhone?: boolean
  } = {},
): Promise<{ contactId: string | null }> {
  const parsed = testAdsConversionRuleInput.parse(input)
  const rule = await adsConversionService.findOrFail({
    id: parsed.id,
    workspaceId: parsed.workspaceId,
  })
  const { channel } = rule
  const integrationId = isAdsEligibleChannel(channel)
    ? rule[ADS_INTEGRATION_FK_BY_CHANNEL[channel]]
    : null
  if (!(isAdsEligibleChannel(channel) && integrationId)) {
    throw new MetaConversionsRequestError("channelUnsupported")
  }
  const integration = await findEventIntegration(channel, {
    integrationId,
    workspaceId: parsed.workspaceId,
  })
  if (!integration) {
    throw notFoundException("Ads conversion rule not found")
  }
  return await metaConversionsService.sendTestEvent({
    channel,
    integration,
    testEventCode: parsed.testEventCode,
    contact: parsed.contact,
    assertContactAccess: options.assertContactAccess,
    canMatchByEmailOrPhone: options.canMatchByEmailOrPhone,
    sample: ruleTestSample(rule),
    provisionDataset: capiDatasetProvisioner(channel),
    send: sendConversionEvent,
  })
}
