import StarterKit from "@tiptap/starter-kit"

// Keeps only plain paragraphs, so typed Markdown or channel syntax
// (`**bold**`, WhatsApp `*bold*` / `_italic_`, `# title`, `- item`,
// backticks) is saved exactly as typed instead of being turned into marks or
// blocks that `getText()` then drops. Every editor here saves plain text, so
// a mark would only ever erase the characters the channel needs.
export const plainTextStarterKit = StarterKit.configure({
  blockquote: false,
  bold: false,
  bulletList: false,
  code: false,
  codeBlock: false,
  heading: false,
  horizontalRule: false,
  italic: false,
  link: false,
  listItem: false,
  listKeymap: false,
  orderedList: false,
  strike: false,
  underline: false,
})
