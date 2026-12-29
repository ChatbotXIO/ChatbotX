import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, test, vi } from "vitest"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}))
// A native select standing in for the popup select, so a choice is one event.
vi.mock("@chatbotx.io/ui/components/ui/select", () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string
    onValueChange: (value: string) => void
    children: React.ReactNode
  }) => (
    <select
      data-testid="select"
      onChange={(event) => onValueChange(event.target.value)}
      value={value}
    >
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  SelectItem: ({
    value,
    children,
  }: {
    value: string
    children: React.ReactNode
  }) => <option value={value}>{children}</option>,
}))

const { ContentSetSelect } = await import(
  "@/features/broadcasts/components/content-set-select"
)

let container: HTMLDivElement
let root: Root
const onChange = vi.fn()

const render = (editedCount: number, value: string | undefined = "Tết") => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  act(() =>
    root.render(
      <ContentSetSelect
        defaultLabel="Default"
        editedCount={editedCount}
        label="Set"
        onChange={onChange}
        options={[
          { value: "Tết", label: "Tết" },
          { value: "Mid-Autumn", label: "Mid-Autumn" },
        ]}
        value={value}
      />,
    ),
  )
}

const choose = (value: string) => {
  const select = container.querySelector("select") as HTMLSelectElement
  act(() => {
    select.value = value
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
}
const buttonWith = (label: string) =>
  Array.from(document.body.querySelectorAll("button")).find((button) =>
    button.textContent?.includes(label),
  )

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ""
  onChange.mockClear()
})

describe("ContentSetSelect", () => {
  test("a choice applies at once when no card holds hand-edited values", () => {
    render(0)

    choose("Mid-Autumn")

    expect(onChange).toHaveBeenCalledWith("Mid-Autumn")
  })

  test("choosing the default means no set", () => {
    render(0)

    choose("__default__")

    expect(onChange).toHaveBeenCalledWith(undefined)
  })

  test("with hand-edited cards it asks first, and cancelling changes nothing", () => {
    render(2)

    choose("Mid-Autumn")

    expect(document.body.textContent).toContain("replaceEdited.title")
    expect(document.body.textContent).toContain('"count":2')
    expect(onChange).not.toHaveBeenCalled()

    act(() => buttonWith("actions.cancel")?.click())
    expect(onChange).not.toHaveBeenCalled()
  })

  test("confirming replaces the hand-edited cards", () => {
    render(1)

    choose("Mid-Autumn")
    act(() => buttonWith("replaceEdited.confirm")?.click())

    expect(onChange).toHaveBeenCalledWith("Mid-Autumn")
  })
})
