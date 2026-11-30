import { Fragment } from "react"
import { vi } from "vitest"

// Shared mock state and `vi.mock` factories for the
// `meta-business-agent-*.test.tsx` suites. Each spec registers its own
// `vi.mock(...)` calls (mocking is file-scoped) and points them at the
// factories below with a dynamic import, so every file shares ONE `state`.

export type MutationCallbacks = {
  onSuccess: (data?: unknown, variables?: unknown) => Promise<void> | void
  onError: (
    error: Error,
    variables?: unknown,
    context?: unknown,
  ) => Promise<void> | void
  /** Returns the context the request's failure receives. */
  onMutate?: () => unknown
}
export type MutationRecord = {
  options: MutationCallbacks
  mutate: ReturnType<typeof vi.fn>
  isPending: boolean
}
type OverviewQueryOptions = {
  refetchInterval?: (query: {
    state: {
      data?: {
        status: string
        checklist?: { storeConnection: { status: string } }
      }
    }
  }) => number | false
}
type QueryRecord = {
  data?: unknown
  isPending?: boolean
  isFetching?: boolean
  dataUpdatedAt?: number
  isError?: boolean
  error?: unknown
}

export const state = {
  queries: {} as Record<string, QueryRecord>,
  mutations: {} as Record<string, MutationRecord>,
  queryOptions: {} as Record<string, OverviewQueryOptions>,
  pending: {} as Record<string, boolean>,
  invalidate: vi.fn(),
  refetch: vi.fn(),
}

export const resetState = () => {
  state.queries = {}
  state.queryOptions = {}
  state.mutations = {}
  state.pending = {}
}

export const nextIntlMock = () => ({
  useTranslations: () => {
    const t = (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key
    t.rich = (key: string, values: Record<string, unknown> = {}) => (
      <>
        {typeof values.phoneNumber === "string"
          ? `${key}:${values.phoneNumber}`
          : key}
        {Object.entries(values).map(([name, render]) =>
          typeof render === "function" ? (
            <Fragment key={name}>{render(name)}</Fragment>
          ) : null,
        )}
      </>
    )
    return t
  },
})

export const sonnerMock = () => ({
  toast: { success: vi.fn(), error: vi.fn() },
})

export const nextLinkMock = () => ({
  default: ({
    children,
    href,
    className,
  }: {
    children: React.ReactNode
    href: string
    className?: string
  }) => (
    <a className={className} href={href}>
      {children}
    </a>
  ),
})

export const tooltipMock = () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ render }: { render: React.ReactNode }) => render,
  TooltipContent: () => null,
})

export const dialogMock = () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <>{children}</>
  return {
    Dialog: ({
      open,
      onOpenChange,
      children,
    }: {
      open: boolean
      onOpenChange?: (open: boolean) => void
      children: React.ReactNode
    }) =>
      open ? (
        <div data-testid="dialog">
          {children}
          <button
            data-testid="dialog-x"
            onClick={() => onOpenChange?.(false)}
            type="button"
          >
            x
          </button>
        </div>
      ) : null,
    DialogContent: Pass,
    DialogHeader: Pass,
    DialogFooter: Pass,
    DialogTitle: Pass,
    DialogDescription: Pass,
  }
}

export const reactQueryMock = () => ({
  useQuery: (options: { __name: string } & OverviewQueryOptions) => {
    state.queryOptions[options.__name] = options
    return {
      data: undefined,
      isPending: false,
      isError: false,
      isFetching: false,
      dataUpdatedAt: 0,
      refetch: state.refetch,
      ...state.queries[options.__name],
    }
  },
  useMutation: (options: { __name: string } & MutationCallbacks) => {
    const record: MutationRecord = {
      options,
      mutate: state.mutations[options.__name]?.mutate ?? vi.fn(),
      isPending: state.pending[options.__name] ?? false,
    }
    state.mutations[options.__name] = record
    return record
  },
  useQueryClient: () => ({ invalidateQueries: state.invalidate }),
})

const namespace = (name: string) =>
  new Proxy(
    {},
    {
      get: (_target, procedure: string) => ({
        queryOptions: (options: object) => ({
          ...options,
          __name: `${name}.${procedure}`,
        }),
        mutationOptions: (options: object) => ({
          ...options,
          __name: `${name}.${procedure}`,
        }),
        key: () => [name, procedure],
      }),
    },
  )

export const orpcQueryMock = () => ({
  orpc: {
    metaBusinessAgentAPIs: namespace("mba"),
    integrationWhatsappAPIs: namespace("wa"),
  },
})
