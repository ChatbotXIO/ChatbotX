import { describe, expect, test } from "vitest"
import {
  CAROUSEL_MIN_SLIDES,
  carouselKinds,
  carouselKindsFor,
  POST_STUDIO_CAROUSEL_KINDS,
} from "../src/post-studio-catalog"

describe("post studio catalog", () => {
  test("declares every carousel kind exactly once, in the order of the kind list", () => {
    expect(POST_STUDIO_CAROUSEL_KINDS.map((kind) => kind.id)).toEqual([
      ...carouselKinds,
    ])
  })

  test("a kind that needs the seller's photos is offered only with enough of them", () => {
    const ids = (photos: number) =>
      carouselKindsFor(photos).map((kind) => kind.id)

    expect(ids(0)).not.toContain("fromPhotos")
    expect(ids(CAROUSEL_MIN_SLIDES - 1)).not.toContain("fromPhotos")
    expect(ids(CAROUSEL_MIN_SLIDES)).toContain("fromPhotos")
    expect(ids(0)).toEqual(["sales", "educational", "story"])
  })
})
