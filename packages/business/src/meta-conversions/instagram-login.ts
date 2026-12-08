type InstagramLoginType = { type: "instagram" | "facebook" }

/** The one Instagram Conversions API rule: only accounts that log in with Facebook have one. */
export const isFacebookLoginIntegration = (input: InstagramLoginType) =>
  input.type === "facebook"
