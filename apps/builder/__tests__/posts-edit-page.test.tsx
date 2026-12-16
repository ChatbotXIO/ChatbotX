// @vitest-environment jsdom

import { NextIntlClientProvider } from "next-intl"
import { act, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import { expect, test, vi } from "vitest"
import messages from "../messages/en.json"

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}))
vi.mock("next/navigation", () => ({ notFound: vi.fn() }))
vi.mock("@/features/social-posts/lib/posts-page-context", () => ({
  resolvePostsPageContext: async () => ({ readOnly: false }),
}))
vi.mock("@/features/social-posts/components/composer-view", () => ({
  ComposerView: () => <div data-composer />,
}))

const { default: EditPostPage } = await import(
  "../src/app/space/[workspaceId]/posts/[socialPostId]/edit/page"
)

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

test("the edit page is the composer alone (it titles itself by the post's state), with no breadcrumb", async () => {
  const page = await EditPostPage({
    params: Promise.resolve({
      socialPostId: "11640681410281473",
      workspaceId: "11640681410281472",
    }),
  })
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  await act(() => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages}>
        {page}
      </NextIntlClientProvider>,
    )
  })

  expect(container.querySelector("nav[aria-label=breadcrumb]")).toBeNull()
  expect(container.querySelector("[data-composer]")).not.toBeNull()
  await act(() => root.unmount())
  container.remove()
})
