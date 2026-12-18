// @vitest-environment node
import { describe, expect, test } from "vitest"
import { filesOfClipboard, filesToAttachOnPaste } from "../clipboard-files"

const file = (name: string, size = 5): File =>
  new File([new Uint8Array(size)], name, { type: "image/png" })

describe("filesToAttachOnPaste", () => {
  test("no file is a normal text paste", () => {
    expect(filesToAttachOnPaste({ files: [], text: "hello" })).toEqual([])
    expect(filesToAttachOnPaste({ files: [], text: "" })).toEqual([])
  })

  test("files and no text attach the files", () => {
    const files = [file("a.png"), file("b.png")]
    expect(filesToAttachOnPaste({ files, text: "" })).toEqual(files)
  })

  test("files and only whitespace attach the files", () => {
    const files = [file("a.png")]
    expect(filesToAttachOnPaste({ files, text: " \n " })).toEqual(files)
  })

  test("files plus real text paste the text (cells copied from Excel)", () => {
    expect(
      filesToAttachOnPaste({
        files: [file("image.png")],
        text: "A1\tB1\n2\t3",
      }),
    ).toEqual([])
  })

  test("text that is just the file name attaches the file", () => {
    const files = [file("report.png")]
    expect(filesToAttachOnPaste({ files, text: "report.png" })).toEqual(files)
  })

  test("an empty file next to text never blocks the text", () => {
    expect(
      filesToAttachOnPaste({ files: [file("numbers.png", 0)], text: "A1\tB1" }),
    ).toEqual([])
  })

  test("a file named like the text is attached without its empty siblings", () => {
    const real = file("report.png")
    expect(
      filesToAttachOnPaste({
        files: [real, file("empty.png", 0)],
        text: "report.png",
      }),
    ).toEqual([real])
  })

  test("an empty file alone is passed on so it is refused by name", () => {
    const empty = file("empty.png", 0)
    expect(filesToAttachOnPaste({ files: [empty], text: "" })).toEqual([empty])
  })
})

describe("filesOfClipboard", () => {
  test("reads the files list, else the file items", () => {
    const a = file("a.png")
    const fromList = filesOfClipboard({
      files: [a] as unknown as FileList,
      items: [] as unknown as DataTransferItemList,
    })
    expect(fromList).toEqual([a])
    const b = file("b.png")
    const fromItems = filesOfClipboard({
      files: [] as unknown as FileList,
      items: [
        { kind: "string", getAsFile: () => null },
        { kind: "file", getAsFile: () => b },
      ] as unknown as DataTransferItemList,
    })
    expect(fromItems).toEqual([b])
  })
})
