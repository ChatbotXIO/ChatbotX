# Tags

A workspace tag has a `name` (unique per workspace), an optional `folderId`, an optional `color` and an
optional display `position`.

## Display order

Wherever tags are shown as chips (the composer tag grid and the first tags on a conversation row) they are
ordered by `tagDisplayOrder` in `packages/database/src/repositories/tag/repository.ts`:

1. Tags with a `position`, by position, whatever their color.
2. Then the tags without one: colored before uncolored, each by name (id breaks ties).

- `Tag.position` is a nullable integer. New tags, including the ones flows, channel label sync and templates
  create, start with `null`, so the order of untouched tags stays colored-first by name. A position is
  workspace-local: templates neither carry nor set it.
- The positioned tags of a workspace are always numbered 1..N with no gaps. Giving a tag position `p` (create
  or update) inserts it there: moved up (or newly positioned) it lands ahead of the tag at `p`, moved down it
  lands after it, and the tags it passes shift by one; a number past the end places it last. Clearing a
  position (`null`) or deleting a positioned tag closes its gap.
- `tagService` does this with `tagRepository.renumberPositions` (one `row_number()` update) under
  `tagRepository.lockPositions` (a per-workspace advisory lock). Every position writer takes that lock
  before writing any tag row (`softDelete` too), so two writers cannot deadlock or leave duplicate numbers.
- `position` is not template content: it stays editable on a View-only copy, like the color.
- On `tags.create` / `tags.update` `position` omitted keeps it, `null` clears it, a whole number from 1 sets
  it. `tags.get` and `tags.list` return it; `tags.list` sorts by it with `sort` `position` (the Tags page
  default, positioned tags first).

## Color

- `Tag.color` is nullable text, `#RRGGBB` (either case, no alpha). `null` means the default (uncolored) look; new tags start with `null` (the color picker's first swatch, "None", sets or clears it).
  Validation lives in `@chatbotx.io/utils/color` (`hexColorSchema`, `HEX_COLOR_PATTERN`), which also has
  `readableTextColor(hex)`: dark or light text, whichever has the higher WCAG contrast on that background.
  Every inbox tag chip (composer grid, conversation row, tag filter) is the tag color with white text
  (`tagGridCellStyle` / `solidTagBadgeStyle`); only a nearly white tag gets muted gray text and a faint outline,
  where white would vanish. Light colors such as yellow trade some contrast for that one consistent look. The
  conversation row's tag pills have a fixed 5px corner (`conversation-tag-preview.tsx`).
- On `tags.create` and `tags.update` (public API `POST /v1/tags`, `PATCH /v1/tags/{id}`, and the dialogs; the old `PUT /v1/tags/{id}` is kept as the
  deprecated `tags.updateLegacy` with the same body):
  `color` omitted keeps the current color, `null` clears it, a string sets it. `tags.get`, `tags.list` and
  `contacts.listTags` return `color`.
- `tags.update` takes any of `name`, `color`, `position`, `folderId`, at least one: a color-only or folder-only update is valid
  and omitted fields stay unchanged; an empty body is rejected by the form's schema and the public schema, and
  `tagService.update` treats an empty update as a no-op.
- The lock policy of a template-installed tag is `["name"]`, so its color stays editable. See
  `docs/templates.md` ("Tag color") for how colors travel in a template.
- A color change reaches conversation-list rows of other open clients on their next list refresh (the
  `contactTagsChanged` realtime event covers tag *links*, not tag edits); the acting client refreshes at once.

## Composer tag grid

Above the Inbox composer, every colored workspace tag is shown as a chip (infinite query on the private tag list, 50
per page, with search; collapsed to about three rows, expandable). A dot marks the tags the open contact has.

- **Layout.** Equal-width square cells (11px white text, 20px tall, 2px apart) on a soft `bg-muted` panel whose
  fill shows through the gaps. Rows go bottom-up (`chunkBottomUp`, rendered `flex-col-reverse`): the first tags in
  display order sit on the row nearest the composer and the short remainder row (the last tags) is on top,
  stretched. Collapsed, the overflow is cut at the top, so the first tags always stay visible; focusing a clipped
  cell (`isClippedBy`, above or below the box) expands the grid.
- **Colors.** An applied tag is its full color with a corner dot; an unapplied one is an opaque pastel (70% of
  the color mixed with white, `TAG_GRID_UNAPPLIED_COLOR_SHARE`), which reads the same on a light or a dark page.

- **Only colored tags are shown.** The grid always sends `coloredOnly: true` (also while searching, and even for
  a tag the contact has) to `privateListWorkspaceTagOptionsAPI`; `tagRepository.listOptions` adds
  `color IS NOT NULL` to the shared `where`, so rows and `pageCount` agree. A tag with no color stays on the
  contact and in the contact panel, the Tags page and every other picker; give it a color to surface it in the
  grid. The empty state says only colored tags are listed. The flag is UI plumbing and exempt from the
  public-API rule (like `privateListAppliedTagIdsAPI`); the public `tags.list` is unchanged.

- A click adds or removes the tag through `addContactTagAction` / `removeContactTagAction`. One request per
  tag at a time: clicks during a request only replace the queued intent, which is sent when the request
  settles (`features/messages/lib/tag-toggle-queue.ts`).
- When a tag has nothing left in flight the contact (`getContactAuthenticatedAPI`) is re-read, so the grid
  and the contact panel show the server's state, including changes made meanwhile by other agents or flows.
  There is no rollback from client memory. A failed request shows a toast.
- Read-only (chips disabled, with a reason) when the conversation has no contact, the contact is blocked, or
  the contact cannot be read (no contacts permission, or outside the member's assigned-contacts scope).
