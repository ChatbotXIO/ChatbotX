import {
  aiEditImageProviderSchema,
  aiEditImageQuality,
} from "@chatbotx.io/flow-config"
import { z } from "zod"

export const editImageInputSchema = z
  .object({
    imageUrl: z
      .string()
      .trim()
      .url("Input image URL must be a valid public URL")
      .refine(
        (val) => val.startsWith("http://") || val.startsWith("https://"),
        "Input image URL must use HTTP or HTTPS",
      ),
    prompt: z.string().trim().min(1, "Prompt is required"),
    provider: aiEditImageProviderSchema,
    // "" = the AI Platform's default model; required for every other provider.
    model: z.string().trim(),
    size: z.string().trim().min(1),
    quality: aiEditImageQuality,
  })
  .refine((input) => input.provider === "aiPlatform" || input.model, {
    path: ["model"],
    message: "Model is required",
  })

export type EditImageInput = z.infer<typeof editImageInputSchema>
