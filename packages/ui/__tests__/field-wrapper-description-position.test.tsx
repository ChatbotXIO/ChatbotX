import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { FormProvider, useForm } from "react-hook-form"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { InputField } from "../src/components/form/input-field"

type NameForm = {
  name: string
}

const FieldHarness = ({
  descriptionPosition,
}: {
  descriptionPosition?: "above" | "below"
}) => {
  const form = useForm<NameForm>({ defaultValues: { name: "" } })
  return (
    <FormProvider {...form}>
      <InputField<NameForm>
        description="A hint"
        descriptionPosition={descriptionPosition}
        label="Name"
        name="name"
      />
    </FormProvider>
  )
}

describe("FormFieldWrapper description position", () => {
  let container: HTMLDivElement
  let root: Root

  const slotsOfItem = () =>
    Array.from(
      container.querySelector("[data-slot='form-item']")?.children ?? [],
    ).map((element) => element.getAttribute("data-slot"))

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  test("puts the hint under the control by default", () => {
    act(() => {
      root.render(<FieldHarness />)
    })

    expect(slotsOfItem()).toEqual([
      "form-label",
      "form-control",
      "form-description",
    ])
  })

  test("puts the hint between the label and the control when asked", () => {
    act(() => {
      root.render(<FieldHarness descriptionPosition="above" />)
    })

    expect(slotsOfItem()).toEqual([
      "form-label",
      "form-description",
      "form-control",
    ])
  })
})
