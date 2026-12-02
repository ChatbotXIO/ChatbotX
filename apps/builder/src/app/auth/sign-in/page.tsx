import { SignInForm } from "@/features/auth/sign-in"
import {
  isOAuthResumeQuery,
  resolveAuthPageOptions,
} from "@/lib/auth/auth-page-options"

export const dynamic = "force-dynamic"

export default async function SignInPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const options = await resolveAuthPageOptions({
    oauthResume: isOAuthResumeQuery(await props.searchParams),
  })

  return <SignInForm {...options} />
}
