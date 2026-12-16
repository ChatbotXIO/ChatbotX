/**
 * The name shown above a text box, so it is still known once the box is filled
 * (a placeholder is gone by then). The box names itself with `aria-label`.
 */
export const FieldName = ({ children }: { children: string }) => (
  <span aria-hidden className="block font-medium text-xs">
    {children}
  </span>
)
