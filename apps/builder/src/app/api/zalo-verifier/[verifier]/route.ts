import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"

/** The format of a Zalo domain verification code. */
const ZALO_VERIFIER_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ verifier: string }> },
) {
  const { verifier } = await params

  if (!ZALO_VERIFIER_PATTERN.test(verifier)) {
    return new NextResponse(null, { status: 404 })
  }

  // Return the HTML with the verifier meta tag
  return new NextResponse(
    `
<!DOCTYPE html>
<html lang="en">

<head>
    <meta property="zalo-platform-site-verification" content="${verifier}" />
</head>

<body>
There Is No Limit To What You Can Accomplish Using Zalo!
</body>

</html>
    `,
    {
      status: 200,
      headers: {
        "Content-Type": "text/html",
      },
    },
  )
}
