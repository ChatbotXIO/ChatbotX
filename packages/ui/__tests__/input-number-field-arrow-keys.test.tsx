import { act } from "react"
import { createRoot } from "react-dom/client"
import { useForm } from "react-hook-form"
import { expect, test } from "vitest"
import { InputNumberField } from "../src/components/form/input-number-field"
import { Dialog, DialogContent, DialogTitle } from "../src/components/ui/dialog"
import { Form } from "../src/components/ui/form"

function Harness({ inDialog }: { inDialog: boolean }) {
  const form = useForm<{ n?: number }>({ defaultValues: { n: 4.1 } })
  const field = (
    <Form {...form}>
      <form>
        <InputNumberField decimalScale={6} label="N" min={0} name="n" />
      </form>
    </Form>
  )
  return inDialog ? (
    <Dialog open>
      <DialogContent>
        <DialogTitle>t</DialogTitle>
        {field}
      </DialogContent>
    </Dialog>
  ) : (
    field
  )
}

for (const inDialog of [false, true]) {
  test(`ArrowUp steps a form field${inDialog ? " inside a dialog, which stops arrow keys from bubbling" : ""}`, () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    const c = document.createElement("div")
    document.body.append(c)
    const root = createRoot(c)
    act(() => root.render(<Harness inDialog={inDialog} />))
    const input = document.body.querySelector<HTMLInputElement>(
      "input[min]",
    ) as HTMLInputElement
    act(() => input.focus())
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
      )
    })
    expect(input.value).toBe("5.1")
    act(() => root.unmount())
  })
}
