# Contacts and pipelines

Resolve a contact through a filtered list or a stable identifier. Contact tools accept `id:`, `email:`, or `phone:` identifiers; use an observed identifier rather than guessing from a display name.

To find contacts by id, call `contacts.listFilterFields` first. `contactId` and the channel id fields (`whatsappId`, `whatsappBsuid`, `messengerPsid`, `instagramIgsid`, `tiktokUserId`, `telegramChatId`, `zaloUserId`, `zaloPersonalUserId`, `lineUserId`, `threadsUsername`, `webchatGuestId`, `apiExternalId`) take exact matches only: `eq`, `ne`, `in`, `notIn`, and for channel ids also `isEmpty` and `isNotEmpty` (each field lists its `valueShapes`). Ids are matched after normalization (a WhatsApp ID keeps its digits, a Threads username is lowercased), only against a contact's current id, and `in` and `notIn` take up to 500 values per condition. The negative operators (`ne`, `notIn`, `isEmpty`) also match contacts that have no id on that channel. Send a long `in` list through `contacts.search` (the filter in the request body) instead of `contacts.list`.

To find contacts who had an order created in a Page's own inbox (Meta Business Suite), use the `channelOrderCreated` filter field: `isNotEmpty` for any page, or `in` / `notIn` with inbox ids from `inboxes.list`. The same event is a trigger or webhook condition `{"type":"channelOrderCreated"}`.

Inspect existing tags, fields, sequences, and pipeline items before a requested update. A custom field supports only the operations of its type (text: set/append/prepend/clear; number: set/increase/decrease/formula/clear; date and datetime: set/setNow/dateExpression/addMinutes/addHours/addDays/clear); read the field's type first and send one of those, since an unsupported operation fails the whole batch with `invalidFieldOperation`. Additive operations preserve existing data; replacement, block, import, bulk, and delete operations require careful review of the affected set.

For pipeline work, resolve the pipeline, stage, item, and assignees from API results. Confirm a move, assignment, close, or bulk change only after the target stage and affected items are visible in the proposed action.

Do not create duplicate contacts, sequence subscriptions, tags, or pipeline items after a timeout or ambiguous response. Read the resource state first, then explain what is known.
