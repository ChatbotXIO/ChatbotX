import { describe, expect, test } from "vitest"
import { generatedFileName } from "../src/post-studio/generated-file-name"

describe("generatedFileName", () => {
  test("is the first whole words of what the file was made from", () => {
    expect(
      generatedFileName(
        "Một chiếc quần jean nữ ống rộng lưng cao màu xanh treo trên giá gỗ",
        "ai-video",
        "mp4",
      ),
    ).toBe("Một chiếc quần jean nữ ống rộng lưng cao màu.mp4")
  })

  test("a short text is kept whole, without its full stop or characters a file name may not have", () => {
    expect(generatedFileName('Giá: 35k/ly\n"mới".', "ai-image", "png")).toBe(
      "Giá 35k ly mới.png",
    )
  })

  test.each([null, "", " / "])("%j falls back", (text) => {
    expect(generatedFileName(text, "ai-image", "png")).toBe("ai-image.png")
  })
})
