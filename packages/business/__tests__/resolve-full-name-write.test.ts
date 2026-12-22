import { describe, expect, test } from "vitest"
import { resolveFullNameWrite } from "../src/contact/utils"

const SHOWN = "Bence Nagy"
const STORED = "Nagy Laszlo Bence"
const computed = { displayName: null, fullName: SHOWN }
const stored = { displayName: STORED, fullName: STORED }

describe("resolveFullNameWrite", () => {
  test.each([
    {
      name: "a changed part writes the submitted name with it, even the stored one",
      submittedFullName: STORED,
      existing: stored,
      hasChangedPart: true,
      hasOtherWrite: true,
      expected: { displayName: STORED },
    },
    {
      name: "a changed part with a blank name clears it",
      submittedFullName: "   ",
      existing: stored,
      hasChangedPart: true,
      hasOtherWrite: true,
      expected: { displayName: null },
    },
    {
      name: "the stored name alone is no change",
      submittedFullName: STORED,
      existing: stored,
      hasChangedPart: false,
      hasOtherWrite: false,
      expected: {},
    },
    {
      name: "the stored name rides along with any other write",
      submittedFullName: STORED,
      existing: stored,
      hasChangedPart: false,
      hasOtherWrite: true,
      expected: { displayName: STORED },
    },
    {
      name: "the name shown, computed from the parts, is not frozen",
      submittedFullName: `  ${SHOWN} `,
      existing: computed,
      hasChangedPart: false,
      hasOtherWrite: false,
      expected: {},
    },
    {
      name: "clearing a name that is not stored changes nothing",
      submittedFullName: "",
      existing: computed,
      hasChangedPart: false,
      hasOtherWrite: false,
      expected: {},
    },
    {
      name: "clearing a stored name writes null",
      submittedFullName: "",
      existing: stored,
      hasChangedPart: false,
      hasOtherWrite: false,
      expected: { displayName: null },
    },
    {
      name: "a different name is trimmed and stored",
      submittedFullName: ` ${STORED} `,
      existing: computed,
      hasChangedPart: false,
      hasOtherWrite: false,
      expected: { displayName: STORED },
    },
  ])("$name", ({ name: _name, expected, ...props }) => {
    expect(resolveFullNameWrite(props)).toEqual(expected)
  })
})
