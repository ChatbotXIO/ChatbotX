import { allTimezoneOptions } from "../schema/types"

const collator = new Intl.Collator("en")
const timezonesByRegion = new Map<string, typeof allTimezoneOptions>()

for (const option of allTimezoneOptions) {
  const separator = option.value.indexOf("/")
  // IANA IDs without an area prefix (such as Factory) go with Etc.
  const region = separator === -1 ? "Etc" : option.value.slice(0, separator)
  const options = timezonesByRegion.get(region)
  if (options) {
    options.push(option)
  } else {
    timezonesByRegion.set(region, [option])
  }
}

export const groupedTimezoneOptions = [...timezonesByRegion.entries()]
  .sort(([left], [right]) => collator.compare(left, right))
  .map(([region, options]) => ({
    label: region,
    value: region,
    children: options.sort((left, right) =>
      collator.compare(left.label, right.label),
    ),
  }))
