import { describe, expect, test } from "vitest"
import {
  claimsForEvidence,
  computeIdeaClaimFacts,
} from "../src/post-idea-claims"

const post = (id: string, commentCount: number | null, daysAgo: number) => ({
  commentCount,
  id,
  publishedAt: new Date(Date.UTC(2026, 10, 27) - daysAgo * 86_400_000),
})

const none = { channelPostId: null, commentIndexes: [], productId: null }

describe("bestSeller", () => {
  test("goes to the product with the most units, from 5 units up", () => {
    const facts = computeIdeaClaimFacts({
      comments: [],
      posts: [],
      products: [
        { id: "a", unitsSold: 4 },
        { id: "b", unitsSold: 9 },
        { id: "c", unitsSold: null },
      ],
    })

    expect(claimsForEvidence(facts, { ...none, productId: "b" })).toEqual([
      "bestSeller",
    ])
    expect(claimsForEvidence(facts, { ...none, productId: "a" })).toEqual([])
  })

  test("is not given below 5 units, when units are unknown, or on a tie", () => {
    const small = computeIdeaClaimFacts({
      comments: [],
      posts: [],
      products: [{ id: "a", unitsSold: 4 }],
    })
    const unknown = computeIdeaClaimFacts({
      comments: [],
      posts: [],
      products: [{ id: "a", unitsSold: null }],
    })
    const tie = computeIdeaClaimFacts({
      comments: [],
      posts: [],
      products: [
        { id: "a", unitsSold: 7 },
        { id: "b", unitsSold: 7 },
      ],
    })

    for (const facts of [small, unknown, tie]) {
      expect(facts.bestSellerProductId).toBeNull()
    }
  })
})

describe("customerQuestion", () => {
  const comments = [
    "Giá bao nhiêu vậy shop?",
    "giá bao nhiêu shop ơi?",
    "Cho mình hỏi giá bao nhiêu?",
    "Quán mở cửa đến mấy giờ?",
    "Đẹp quá",
  ]

  test("needs the same question in at least 3 different comments", () => {
    const facts = computeIdeaClaimFacts({ comments, posts: [], products: [] })

    expect(
      claimsForEvidence(facts, { ...none, commentIndexes: [0, 1, 2] }),
    ).toEqual(["customerQuestion"])
    expect(
      claimsForEvidence(facts, { ...none, commentIndexes: [0, 1] }),
    ).toEqual([])
    expect(
      claimsForEvidence(facts, { ...none, commentIndexes: [0, 3, 4] }),
    ).toEqual([])
  })

  test("unrelated questions that only share filler words do not cluster", () => {
    const facts = computeIdeaClaimFacts({
      comments: [
        "shop ơi có ship không?",
        "shop ơi còn size M không?",
        "shop ơi có màu đen không?",
        "giá?",
      ],
      posts: [],
      products: [],
    })

    expect(facts.questionClusters).toEqual([])
  })

  test("a repeated index or an index out of range does not count", () => {
    const facts = computeIdeaClaimFacts({ comments, posts: [], products: [] })

    expect(
      claimsForEvidence(facts, { ...none, commentIndexes: [0, 0, 1, 99] }),
    ).toEqual([])
  })

  test("two comments are not enough to cluster", () => {
    const facts = computeIdeaClaimFacts({
      comments: comments.slice(0, 2),
      posts: [],
      products: [],
    })

    expect(facts.questionClusters).toEqual([])
  })
})

describe("popularPost", () => {
  test("needs more comments than the median of the 10 most recent posts", () => {
    const posts = [
      post("p1", 2, 1),
      post("p2", 2, 2),
      post("p3", 2, 3),
      post("p4", 2, 4),
      post("p5", 2, 5),
      post("p6", 2, 6),
      post("p7", 2, 7),
      post("p8", 2, 8),
      post("p9", 2, 9),
      post("p10", 9, 10),
      post("old", 50, 400),
    ]
    const facts = computeIdeaClaimFacts({ comments: [], posts, products: [] })

    expect(claimsForEvidence(facts, { ...none, channelPostId: "p10" })).toEqual(
      ["popularPost"],
    )
    expect(claimsForEvidence(facts, { ...none, channelPostId: "p1" })).toEqual(
      [],
    )
  })

  test("a post whose comment count is unknown is left out of the median and never popular", () => {
    const facts = computeIdeaClaimFacts({
      comments: [],
      posts: [
        post("unknown1", null, 1),
        post("unknown2", null, 2),
        post("unknown3", null, 3),
        post("a", 3, 4),
        post("b", 3, 5),
        post("c", 3, 6),
      ],
      products: [],
    })

    // Counted as 0 the unknowns would pull the median down and make the 3s popular.
    expect(facts.popularPostIds).toEqual([])
  })

  test("a post with fewer than 3 comments is never popular, even above a zero median", () => {
    const facts = computeIdeaClaimFacts({
      comments: [],
      posts: [post("a", 1, 1), post("b", 0, 2), post("c", 0, 3)],
      products: [],
    })

    expect(facts.popularPostIds).toEqual([])
  })

  test("a page with no posts has no popular post", () => {
    const facts = computeIdeaClaimFacts({
      comments: [],
      posts: [],
      products: [],
    })

    expect(facts.popularPostIds).toEqual([])
  })
})
