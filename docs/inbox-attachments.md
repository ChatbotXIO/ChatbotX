# Inbox attachments

Sending files from the Inbox composer and from the public API: how a file travels, what each channel takes, and what happens when a send fails.

The rules table is one file, `packages/utils/src/inbox-attachment-rules.ts` (`CHANNEL_RULES`). The composer and `messageService.createOutgoing` both read it, so the browser and the server always agree. A file outside the rules is **refused**. It is never shrunk or converted.

## What an agent can do in the composer

- **Paste** files (`Ctrl/Cmd+V`), **pick** them with the paperclip, or **choose** them from the File Manager. All three end in the same tray above the text box.
- Up to **10 files** in one message (`INBOX_MAX_ATTACHMENTS`). A comment reply takes what the channel allows for a comment (`INBOX_IMAGE_SUPPORT`). Files over the limit are left out with a notice that names the channel.
- A paste with files and no text attaches the files. A paste with files and text (Excel, Word and Sheets put a picture of the cells next to the text) pastes the text, unless the text is only a file's name. See `lib/clipboard-files.ts`.
- **Duplicates** are skipped by content, not by name: two copies of one picture are one, two different files both named `image.png` stay two. A toast says how many were skipped.
- A file the channel cannot take is refused when it is added, with the reason (kind, format, size). The agent fixes it before pressing Send.
- Each conversation keeps its own unsent **draft in the browser**: the text, the files and the File Manager picks. A reload brings it back.
- A message that was already handed off when the page reloaded, or whose answer never came, may have reached the customer. It comes back as a **recovery notice**: "This message may already have been sent. Check the conversation first." The agent chooses **Discard** or **Send again**. Nothing is sent by itself. Send again reuses the same uploads, so a copy that already exists is refused (`alreadyUsed`) instead of sent twice. That includes an `alreadyUsed` answer: its upload id stays in the recovery (only the other refusals make the composer upload the file again). The recovery keeps the text and the files together. Only uploaded files are protected against a second send (their upload is claimed once); the text and File Manager files rely on the notice and the agent's explicit choice, so Discard removes both from the box.
- **The reply destination is part of the conversation's draft**, like the text and the files. The draft keeps what the reply chip points at (`replyDestination`: reply message, private reply or not). It is written when the agent picks, changes (private or not) or clears the chip, and when content goes back to the box (a **Cancel** during the upload, a refusal the server proves, a reload before the send). It is cleared when the content is sent (the batch carries it; a text-only send clears it too) and when the agent clears the chip. It is saved with the draft, so after a reload or a visit to another conversation the composer puts the chip back from the loaded thread, also over the thread's own pick of the latest comment, and the next Send goes to the same place. Text-only drafts get the same persistence. Drafts saved before the field existed load without it (the stored draft format did not change). Send waits until the chip is back, so it can never go out as a public reply while a private destination is unresolved. If the replied message is not in the loaded thread, or the thread's messages failed to load, the unsent content is dropped together with its destination (nothing was sent, so there is nothing to recover): text, files and destination are cleared and the draft is empty and editable, with no notice. The text is never kept without its destination, since a private reply would go out as a public one. That drop waits while a batch is running or a recovery already waits (one recovery slot): the destination stays, Send stays off, and the drop happens once the slot is free, so typed content is never overwritten and never sent publicly. When the replied message is in the loaded thread the chip is restored. Content given back by a Cancel, a refusal or a reload goes into the box only when the box is empty or holds the same destination; if the agent typed under another destination meanwhile (for example a public reply typed while the saved draft was still being read after a reload), the agent's draft and destination are left as they are and the given-back content waits as a recovery with its own destination (the same Discard / Send again notice). A recovery slot that is already taken is never overwritten: the content is added to it when it has the same destination; a recovery that waits with another destination is kept as it is and the incoming saved content is dropped (never joined to it, so private text cannot go out with a public reply; the next save of the draft replaces the stored copy). **The composer is not editable until the conversation's saved draft is read.** The saved draft is read once the session user is known, and until then the text box, Send, Attach, File Manager and the reply / private-reply actions (the chip, from the composer and from the message list) are disabled or do nothing, so nothing typed or picked can meet the saved content under a destination of its own. It never waits forever: a session that resolves with no user, a storage that cannot be read (or has no copy) releases the composer to memory-only editing. The merge above therefore normally runs with an empty current draft; it holds content only when the session user arrives after the composer was released that way.
- **Leaving a conversation that would lose its draft asks first.** The drop above only happens when the conversation is opened again, and a fresh load brings back only the newest page of messages (`INBOX_MESSAGES_PER_PAGE`). So when the draft has content (text or files), replies to a message, no batch or recovery holds the slot, and that message is not among the newest page of the loaded thread (older, or not loaded), leaving would lose the draft. `wouldLoseDraftOnLeave` (`composer-draft-send.ts`) is the one rule (no network call; it asks `dropUnresolvedDestination` itself, so a drop that waits asks nothing). Changing the open conversation always goes through `setActiveConversationId` in the chat store (list click, search result, notification or call-panel open, the URL, mobile back, mark as unread): when the rule holds it does not switch, returns false and records `pendingConversationSwitch`; `DraftLeaveGuard` (mounted in the inbox layout) shows the "Discard the message you're writing?" dialog. **Stay** forgets the switch; **Leave** repeats it with `discardDraft` and moves the URL, and the draft is dropped the way it always was, when the conversation is opened again (one code path). Callers move the URL only when the call returned true. The actions that close the open conversation (More: Complete, Reopen, Block, Unblock, Mark as unread on the open conversation) go through `leaveActiveConversation(run)` in the chat store: when the rule holds the action does not run, the same dialog opens, **Stay** drops it (nothing happened) and **Leave** runs it once (Mark as unread pins, writes and closes only then, with `discardDraft` so the close does not ask again; marking a conversation that is not open never asks); the list reset those actions do afterwards (`resetState`) and system closes (conversation deleted, access lost, workspace switch) never ask. Leaving the page through an in-app link asks with the same wording, and reload or closing the tab shows the browser's own warning, both through `useLeaveGuard(…, { interceptBack: false })` while the rule holds. **The browser's Back button is not held in the Inbox**: the Inbox rewrites its own URL in place (conversation, filters), so a history entry pushed for the guard would misread those changes as leaving. No other case asks: switching with a recent comment or no reply target keeps the draft as before.
- **The tray shows the message only while it uploads** ("Uploading x of y" and Cancel). Once every file is uploaded and the parts are handed to the send queue (draft phase `sending`) the tray is gone: the thread bubbles carry the state (pending, sent, failed with Resend), exactly like a text send. Until every part is answered the agent can keep typing, but Send shows a spinner and waits, and the attach / File Manager buttons stay off (the draft has one batch slot). Nothing is queued behind a running batch, so a later message can never overtake, outlive or skip a failed or "may have been sent" part. A failure after the hand-off still gives the unsent content back to the composer, or shows the "may have been sent" recovery notice (with the file thumbnails).
- When outgoing translation would apply to the conversation, text sent together with files is not translated, so Send is refused before anything uploads (the text and files stay; the notice says to send the text on its own or turn translation off for the conversation). Files alone send as usual.

## From Send to the customer

1. **Upload on Send.** Local files are uploaded when the agent presses Send, up to 3 at a time, each with its own presigned URL made just before its PUT (the URL lives 5 minutes). A File Manager file is already stored and is sent by id. Progress shows per file. A file that fails can be retried.
2. **Temporary place.** An upload first lands at `tmp/message-attachments/<workspaceId>/<userId>/<uploadId>` (`api` instead of the user id for a token with no user). A `File` row (`subType: "messageAttachment"`, `pending`) records who asked for it.
3. **The message goes only when every file is uploaded.** The server checks each upload (it exists, is the caller's, is unused, is not empty, is at most 50 MB, and holds the declared type: the content type must match and an image or video must start with its format's bytes), then checks the whole message against the channel rules.
4. **Move to the final place.** Each upload is copied to its own object `public/space/<workspaceId>/media-library/messages/<uploadId>/<attemptId>` (the attempt id is new for every send, so two sends of one upload never write the same object), requiring the ETag that was checked, so a file replaced meanwhile is refused. If any copy fails, every destination of this attempt is deleted again, including the failed one (its response may have been lost after the object was written). The same happens when the claim is lost to another message. If the claim itself throws, the rows are read again: when one already points at this attempt's copy the claim committed, so the copies are kept and the send goes on; otherwise the copies are deleted and the error is raised; when the rows cannot be read the copies are kept (an orphan object is cheaper than a message whose files are gone). Cleanup is best effort and a failure is logged, never replacing the original error. File Manager files of the same send are copied first into `public/space/<workspaceId>/conversations/<conversationId>/<new id>` (a path new for every copy); when a File Manager copy, an upload copy or the claim fails, the File Manager copies of this attempt are deleted too, since no message will reference them (the claim error is final either way: a claim that may have committed is never retried by the send). Then the rows are claimed (`pending` to `uploaded`), the message is created and the temporary objects are deleted.
5. **One object per sent file.** The message points at its own object. Files sent from the composer are **not listed in the File Manager**, so deleting a File Manager file never breaks an old message. A File Manager file that is attached is **copied** to the conversation, as before.

An upload not sent within a day is gone (see the deploy note). Its row is still `pending`, which proves no message used it. The composer then uploads that file again by itself from the draft and goes on.

## Limits and formats per channel

Vendors write limits in MB. The table reads them as decimal MB to keep a margin. `Any` means the 50 MB upload limit (`MAX_UPLOAD_FILE_BYTES` in `packages/utils/src/file-upload-limit.ts`) is the only limit.

| Channel | Image | Video | Audio | Other file |
|---|---|---|---|---|
| Messenger | 25 MB | 25 MB | 25 MB | 25 MB |
| Instagram | PNG, JPEG, GIF, 8 MB | 25 MB | 25 MB | PDF only, 25 MB |
| WhatsApp | JPEG, PNG, 5 MB | 16 MB | 16 MB | Any |
| Telegram | 5 MB | 20 MB | 20 MB | PDF or ZIP only, 20 MB |
| TikTok | JPEG, PNG, 3 MB | not taken | not taken | not taken |
| Zalo OA | JPEG, PNG, 1 MB; GIF up to 5 MB | not taken | not taken | PDF, DOC, DOCX, CSV, 5 MB |
| Zalo personal | 25 MB | 25 MB | 25 MB | 25 MB |
| LINE | 40 MB | Any | Any | Any |
| Webchat, API, Omnichannel, SMTP | Any | Any | Any | Any |
| Threads, Voice, SMS | not taken | not taken | not taken | not taken |

Notes:

- **Telegram documents** are sent by URL, and the Bot API says that "in sendDocument, sending by URL will currently only work for .PDF and .ZIP files". Any other document is refused up front.
- **Instagram** takes PDF as its only document.
- A file is "image", "video" or "audio" by its MIME type prefix, otherwise "file". An SVG is a "file": it is stored and sent as one. `image/jpg` counts as JPEG.
- A public comment reply carries a picture or nothing, within the channel's own comment limit.
- A message the channel cannot take as composed is refused **before** anything is copied or claimed. The composer words the refusal in the agent's language. The API answers `validation` (422) with a sentence naming the file and the limit.

## Splitting into parts

Some channels cannot put everything in one delivery. The composer splits the message with `splitInboxMessage` and sends the parts **in order, one message each**, so a failure (and its Resend) concerns only the part that failed. The server uses the same function only to count parts (TikTok's 10-message limit, a private reply as one part). An API send stays one message: `createOutgoing` creates one message with all its files, and the channel handler may deliver it as several sends.

| Channel | Images | Text |
|---|---|---|
| Messenger, Instagram | All images in one delivery, ahead of the other files; each other file on its own | A separate first part |
| Telegram | Same as above | With exactly one image, the text is that image's caption; otherwise a separate first part |
| WhatsApp, TikTok, Zalo OA | One delivery per file, in order | A separate first part |
| Zalo personal | Neighbouring images share a delivery; a GIF is never in a group (it would lose its animation); other files keep their order | A separate first part |
| LINE, Webchat, API, Omnichannel, SMTP | One delivery with the text and all files | With the files |

- With no text, the first group is the first part.
- **TikTok** takes at most 10 parts in one send, the text included (the channel allows 10 messages within 48 hours of the customer's message). More is refused with `tooManyMessages`.
- **Private replies are one part.** Meta accepts a single private reply per comment. Text alone, images alone, or one file. Anything that would split is refused with `singleMessageOnly`.

### Which inbox the message goes through

A reply with files goes to the contact's inbox, exactly as a text reply does: no part names an `inboxId`, and the server resolves the conversation's inbox for every part. A contact has one inbox in this product (Contact and ContactInbox are 1:1, nothing merges or reassigns them), so all the parts of one message go through the same Page or number and nothing needs to be remembered between parts. A review thread uses the review's own inbox, as for text.

- A refusal from the server that created nothing (conversation or inbox not found, review unavailable or mismatched, a closed window) is a typed `sendRefused` answer for any part of a message with files, whatever its code, and the files go back to the composer.
- The wait between parts is the send queue's own: the next part goes out once the channel's answer for the previous one arrives and the short gap has passed, bounded by the 30 s confirm deadline (see below).

### When a part fails

- A part the channel finally rejects is **kept** on the conversation with its error and a **Resend** button (it is an Inbox send, see `docs/failed-outgoing-messages.md`).
- The remaining parts **wait**. A later part never overtakes a failed earlier one. The composer locks while the queue is held.
- **Resend** sends only that part again. The agent can then press **Keep sending** to let the waiting parts go, or **Discard queued messages** to drop them (they are not sent and not returned).
- When the answer for a part never comes in time, the queue holds with "We couldn't confirm the last message was sent". The part that got no answer and every part still waiting behind it come back together as one recovery notice (Discard or Send again), because the unanswered part may already have reached the customer. Check the conversation first.
- A refusal from the server that created nothing (a 4xx) returns what was not sent to the composer.

## Channel specifics

### TikTok image check

Some TikTok conversations do not accept images. Before the first image of a send, the TikTok handler asks `business/message/capabilities/get/` for `IMAGE_SEND` (`integrations/tiktok/src/apis/capability.ts`).

- The answer is cached in **Redis for one day** per business and conversation (`tiktok:image-send:<businessId>:<conversationId>`). It is a shared store with a TTL, never process memory.
- For one message (an API send), a `false` answer fails the whole message before anything goes out ("TikTok does not accept images in this conversation"). From the composer, the text is a separate earlier part and is already sent; then the image part fails with that reason.
- A failed call or an unknown answer is **not cached** and does not block the send: images are allowed.
- The file name is passed to the upload so the image keeps it.

### Zalo OA

- Images are JPEG or PNG up to 1 MB through Zalo's image upload.
- A **GIF** goes through Zalo's GIF upload (up to 5 MB, sent with its width and height), so it stays animated.
- Documents keep their name (the file name is sent with the upload).

## Public API

Sending files is a three step flow. Every step is a public procedure, so agents, the CLI and MCP can do what the composer does.

1. `messages.createAttachmentUpload` (`POST /v1/messages/attachment-uploads`, scope `inbox`) with `fileName`, `mimeType` and `size` (1 byte to 50 MB). It returns `uploadId`, `uploadUrl`, `contentType`, `expiresAt` and `maxBytes`.
2. `PUT` the bytes to `uploadUrl` within 5 minutes with exactly the returned `contentType` as the `Content-Type` (it is the registered form of `mimeType`: `image/jpg` becomes `image/jpeg`). A different type answers `attachmentUploadInvalid` (`contentTypeMismatch`) when you send.
3. Send within **24 hours** with `attachments` in `messages.create` (`POST /v1/conversations/{conversationId}/messages`) or `contacts.sendMessage` (`POST /v1/contacts/{identifier}/messages`).

`attachments` is a list of 1 to 10 entries, in the order they are sent: `{ "uploadId": "..." }` or `{ "mediaFileId": "..." }` (a File Manager file, copied on send). It goes with or without `text`. It cannot be combined with `files`, `mediaFile`, `mediaFileId`, `mediaFileIds`, `products`, `channelPost` or `flowId`. An `uploadId` can appear only once in a list.

```bash
# 1. create the upload
curl -X POST "$API/v1/messages/attachment-uploads" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"fileName":"price-list.pdf","mimeType":"application/pdf","size":182340}'
# -> {"uploadId":"123","uploadUrl":"https://...","contentType":"application/pdf",...}

# 2. PUT the bytes, with the returned contentType
curl -X PUT "$UPLOAD_URL" -H "Content-Type: application/pdf" --data-binary @price-list.pdf

# 3. send
curl -X POST "$API/v1/conversations/$CONVERSATION_ID/messages" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"text":"Our prices","attachments":[{"uploadId":"123"}]}'
```

CLI: `chatbotx messages attachment-upload create ...`, then `chatbotx conversations message send <conversationId> --attachments '[{"uploadId":"123"}]'`.

### Rules for API callers

- **Ownership.** An upload belongs to the workspace and to the caller (the member, or the token when it has no user), not to a conversation. It can be made before the conversation is known. Only its owner can send it. A caller with no user matches only token uploads.
- **One message per call.** One call creates one message. When each file must succeed or fail on its own, send **one file per call**. The call creates one message with all its files, even when the channel delivers it as several sends. If a later send fails, the whole message is removed from the conversation and logged to the Error Log, while files already delivered stay with the customer.
- **Retries.** Send the `Idempotency-Key` header on a retry. An upload is used by at most one message.
- **Asynchronous delivery.** As for any API send, a message the channel finally rejects is removed and written to the workspace Error Log (not kept on the conversation, see `docs/failed-outgoing-messages.md`).

### Errors

`attachmentUploadInvalid` (422): `data.uploadId` and `data.reason`.

| `reason` | Meaning |
|---|---|
| `notFound` | No such upload for this caller. |
| `notUploaded` | Nothing was PUT, the upload expired (it was removed after a day), or the object was replaced after it was checked. Create the upload again. When the object is missing, the upload's row is read again: if another message claimed it meanwhile, the answer is `alreadyUsed`, never `notUploaded`. The composer does this once per file; a second `notUploaded` for the same file gives the message back to the composer with a toast. |
| `empty` | The stored file has no bytes. |
| `tooLarge` | The stored file is over 50 MB. It is deleted. |
| `contentTypeMismatch` | The PUT used another `Content-Type`, or the bytes are not the declared image or video type. |
| `alreadyUsed` | A message already used it. **It may have been sent**: check the conversation before sending again. |

A file the channel cannot take (size, format, kind, too many files or parts) refuses the whole message with `validation` (422), naming the file, and nothing is sent.

A `mediaFileId` that is not in the workspace answers 400 `systemError` with the message "Media library file not found".

`mediaLibraryFileInvalid` (422): `data.reason` is `notUploaded`, `empty` or `tooLarge`. It comes from the File Manager calls below.

## File Manager check on the server

The 50 MB limit is the same for the File Manager and for message attachments.

- `mediaLibrary.createUploadUrl` takes an optional `size` and answers `maxBytes`. An empty or oversized `size` is refused before anything is signed.
- When the file is registered (`mediaLibrary.createFile` and the dialog's action), the server **measures the stored object**. A missing, empty or over-50 MB object answers `mediaLibraryFileInvalid`. The registered `size` is the measured one, not the declared one. An oversized object is deleted, but only when it is a File Manager upload of this workspace that no File Manager row uses (the path comes from the client).
- **Behaviour change for API clients.** Before, the declared `size` was trusted and an object that was missing, empty or larger than the limit could still be registered. Now it is refused with 422. A client that sent a wrong `size` keeps working when the object is valid, because the measured size replaces it.
- The File Manager dialog shows its own message in the agent's language for these refusals.

## Security

- **Ownership.** Every upload is read from its `File` row by workspace, owner and `subType`. An `uploadId` from another workspace or another caller is `notFound`.
- **Server-derived paths.** The temporary and final paths are built on the server from the workspace id, the owner and the upload id. A client never names them. A File Manager id is looked up in the workspace, so another workspace's object cannot be referenced.
- **ETag-checked read and copy.** The signature (magic bytes) read and the copy to the final place both require the ETag of the object that was checked. A file replaced through the short-lived upload URL after the check is refused (`notUploaded`).
- **Content check.** The stored object must match the declared type (content type and, for images and videos, the file's own bytes).
- **The claim is never released.** The claim marks an upload used. `File` is in the main database and messages are sharded, so an error after the claim does not prove the message is missing. A second copy sent to a customer is worse than an upload the composer has to repeat, so a claimed upload stays claimed and answers `alreadyUsed` (the message may have been sent).
- **Private replies** are one part, as Meta takes one per comment.

## Drafts on shared computers

The draft is kept in the browser's IndexedDB (`chatbotx-composer-drafts`), one record per user, workspace and conversation (`lib/composer-draft-storage.ts`). The composer notes the workspace of each conversation's draft; uploads, reads and saves use that workspace, never the one open when they run, so a late save after switching workspace cannot write one workspace's draft under another's key.

- It holds the text, the files and the File Manager picks. While the agent is editing it never holds an upload id. Each file is stored once, in its own store keyed by its tray id; the record only names it. A save whose record is already the stored one (an upload progress tick) writes nothing: that is judged inside the write transaction against what is on disk, never from this tab's memory, so a draft another tab replaced or deleted is written again. A file no record names any more is deleted. Each write, delete and the reload read of an entry with its files is one IndexedDB transaction over both stores, so another tab cannot interleave; a file missing at reload drops only that attachment.
- **Cleared** on sign-out and on account deletion, in **every open tab**, and **a clear is a session boundary**. Only a sign-out or an account deletion in this browser clears, so the session of every other tab is invalid too, and a tab never "recovers in place": it stops and reloads.
  - The clearing tab works in two steps. **First**, before anything is signed out, it ends its own session (`endComposerSession`: store reset, uploads aborted, timers stopped, queued parts of a message with files removed and never submitted; no storage write, no broadcast, no reload). **Then** it signs out (and, for account deletion, after the request succeeded). **Once that has settled, success or error**, it empties IndexedDB and, **once the clear has committed**, posts a `BroadcastChannel` message carrying the committed epoch (`discardAllComposerDrafts`). Telling the other tabs earlier would reload them into a session that is still valid, where they would start saving the account's drafts again. On success the tab goes to sign-in; a failed sign-out reloads it, still signed in. A reloaded signed-out tab lands on sign-in (`proxy.ts` redirects every non-public route without a valid session).
  - Every other tab learns of the clear in one of two ways: the broadcast, or a save or delete the database refused for its epoch (proof of a clear it missed: no broadcast, a closed channel). Either way the storage is **invalidated for good** (`ComposerDraftStorage.invalidate`): memory-only drafts and every pending save or delete are dropped, and no operation reaches the database again. The draft store resets, the runner aborts its uploads, stops its timers and removes the waiting parts of a message with files from the send queues, and the page reloads once (`restartComposerSession` is the injectable reload; a second notification does nothing). The reload lands a signed-out tab on sign-in.
  - Because nothing recovers in place, no tab can write the old account's drafts back, even under the next user, and a clear handled twice cannot wipe fresh edits (there are none: the tab is gone). A read, a file check, an epoch read or a write that was running during the clear is dropped through a clear generation the storage counts.
  - **Epoch fence kept.** Every clear raises a persisted counter, the clear epoch, in the same transaction that empties the entries and the files; each tab reads it **once, when its storage starts, before any draft of the tab exists** (the session epoch, never replaced except by the tab's own clear) and every write **and every delete a save or a remove makes** carries it, and the database refuses it inside its own transaction when the stored epoch differs. That fence is what stops a tab that has not reloaded yet (it has not heard the broadcast) from writing the old account's draft back or deleting the next account's fresh draft; nothing depends on clocks. Deletes guarded by `revision` (expiry and sweeps) need no epoch. The database is usable (read and write) only once the session epoch is established, and only for content that came after that point. Every operation (load, save, delete, purge, sweep) waits for the read. A conversation edited, saved or removed **while the read was still in flight** predates the epoch: if another tab cleared meanwhile and this tab missed it, the delayed read would return the new epoch and the old content would be written (or its delete would hit the next account's draft). Such a conversation stays memory-only (and its drafts are never deleted from the database) for the tab's life, and a later save does not change that. The mark is by conversation id, not by draft key, so it holds for any user and workspace that arrives later. If the first read fails, the tab is pure memory: loads return nothing from the database, saves report `memoryOnly` (the warning), and emptying or removing a draft never reports `stored` for a database copy it cannot delete. The read is retried (on the next load, purge or sweep) only while the tab has never accepted content, because nothing then predates the new read; after that it is never retried. The runner calls `noteEdit(conversationId)` the moment the draft store accepts any change, before the debounce and the restore delay the `save`, and even while the user or the workspace is not known yet; if the epoch is not known then, the conversation predates it (memory-only for the tab's life), and the edit counts as accepted content for the retry rule. A conversation loaded while the disk could not be read (read pending or failed, or the draft read itself failed) is memory-only too, so a later save never overwrites a disk copy the agent never saw. A delete the disk refuses (emptying, sending, removing) is never reported as `stored`: the save returns `memoryOnly`, the tab keeps a tombstone that stops it restoring the stale copy, `hasMemoryOnlyWork()` warns, and the next storage operation retries the delete (a successful delete or a save of the key replaces the stale copy and drops the tombstone). The tab tracks, per key, the `revision` of the disk copy it last saved or loaded (a unique `crypto.randomUUID()` token written with every saved entry and kept by an `unchanged` save; `updatedAt` is only the expiry and ordering time, because two tabs can save in the same millisecond and would share it; the IndexedDB version was raised so older entries without a token are dropped), and takes it **before** it tries a delete (never after a failure, when the disk may already hold another tab's newer draft). The tombstone keeps that revision unchanged across retries and the retry deletes only with it as `expectedRevision` (checked inside the delete transaction), so a draft another tab saved since is kept and the tombstone is dropped. Every per-draft delete this tab issues (empty save, remove, the memory fallback's cleanup, the tombstone retry) is guarded by the revision of a copy this tab saved or loaded, never unconditional. When it has no such revision (it never saved or loaded that key, or an earlier delete was refused because another tab's newer copy was there) no delete is sent: the disk copy is not known to be ours, and the tab keeps nothing of its own there, so the save reports `stored` (no warning), the newer copy is loaded normally later, and the tab still learns of a clear it missed by comparing the epoch. Only the expiry and other-user sweeps delete with the revision they read themselves.
  - **An ended session cannot hang.** Once a session has ended (sign-out here, or a clear learned from another tab) the page's `beforeunload` guard never asks "Leave site?" (it would leave a tab that cannot send or save if the agent chose Stay), and the composer disables Send, the paperclip and the File Manager button and ignores pastes and picks until the reload or the redirect.
  - Drafts also go when a different user opens the Inbox (the other users' drafts go), and after **7 days**.
- **Not encrypted.** Customer files stay on that computer until one of those happens. Agents on a shared computer should sign out.
- The saved draft of every conversation with work in the store is read by the runner once the session user is known, whether or not its composer is still mounted (the composer asks for the same read; it runs once). A change made before that read finished is remembered as unsaved and written when it finishes, even if the draft never changes again.
- A message is handed to the send queue only after the session user is known, the conversation's saved draft was read (even if the agent has since left that conversation) and the batch was written (or fell back to memory); a skipped or discarded save hands nothing over, so a reload right after Send always brings back the files and the "may have been sent" notice.
- At most **200 MB** of files in total, checked in the same transaction as the write (two tabs cannot both fit). Over the cap, or on any storage error (no IndexedDB, private mode, quota), the draft stays in memory, and the browser asks before the tab is closed.

## Deploy note: the storage lifecycle rule

Each environment's object storage needs a **storage lifecycle rule** that deletes objects under the prefix `tmp/` after **1 day**.

- Without it, an upload that was never sent (a cancelled send, an API upload that was not used, a failed copy) stays in storage for good.
- A rule matches the start of a key, so `tmp/` is the prefix. Nothing else is written under `tmp/` today.
- Set it on the storage of **every** environment (local, staging, production). The code does not clean up later, and there is no sweep job.
- The sent files are not under `tmp/`, so the rule never touches them. The 24-hour send window of the API comes from this rule.
- The small `pending` rows in `File` that are never used remain.

## Known limits

- The browser draft is lost when the browser cannot keep it (see above) and the tab is closed.
- Deleting a message or a workspace does not delete its sent files under `media-library/messages/`.
- TikTok's 10 messages in 48 hours: messages already sent in the window also count, and the composer does not count them. TikTok's refusal shows on the part.
- Zalo OA quota is not counted by the composer. Zalo's refusal shows on the part.
- The File Manager size is checked by measuring after the upload, so an oversized file is fully uploaded before the 422 (the declared `size` lets a client fail early).
- An API call with several files is one message. If a later send of its delivery fails, the whole message is removed, but files already delivered stay with the customer. Send one file per call when each must succeed or fail alone.
