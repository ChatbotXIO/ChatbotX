/** What is missing before a post can be made here, and the buttons that fix it. The same card on every way to make a post. */
export const SetupCard = ({
  actions,
  hint,
  title,
}: {
  actions: React.ReactNode
  hint?: string
  title: string
}) => (
  <section className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-8 text-center">
    <p className="font-medium">{title}</p>
    {hint ? <p className="text-muted-foreground text-sm">{hint}</p> : null}
    <div className="flex flex-wrap justify-center gap-2">{actions}</div>
  </section>
)
