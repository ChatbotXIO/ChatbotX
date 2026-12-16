"use client"

import { useQuery } from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"
import { appendSignature, splitSignature } from "../lib/signature-text"

/** The workspace's signatures: `signNew` ends a new text with the default one, `split` takes one off a text that has it. */
export const useSignatures = (workspaceId: string) => {
  const snippets = useQuery(
    orpc.postSnippetsAPIs.privateListPostSnippetsAPI.queryOptions({
      input: { workspaceId },
    }),
  )
  const signatures = (snippets.data?.items ?? []).filter(
    (item) => item.kind === "signature",
  )
  return {
    signNew: (text: string) =>
      appendSignature(text, signatures.find((item) => item.isDefault)?.content),
    split: (text: string) =>
      splitSignature(
        text,
        signatures.map((item) => item.content),
      ),
  }
}

/** The text's words without the workspace signature it ends with, and how to put that signature back. */
export const useSignedWords = (workspaceId: string, text: string) =>
  useSignatures(workspaceId).split(text)
