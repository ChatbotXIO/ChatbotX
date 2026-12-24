"use client"

import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { type PostLength, postLengths } from "@chatbotx.io/utils/post-format"
import type { PostIdea } from "@chatbotx.io/utils/post-idea"
import { useQueryClient } from "@tanstack/react-query"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { type FormEvent, useState } from "react"
import { MediaLibraryTrigger } from "@/features/media-library/components/media-library-trigger"
import { ProductCombobox } from "@/features/products/components/product-combobox"
import {
  type ComposerMedia,
  fromLibraryFile,
} from "@/features/social-posts/lib/composer-state"
import { orpc } from "@/lib/orpc/query"
import { useAutoPickLanguage } from "../../hooks/use-auto-pick-language"
import { answeredIdea, ownIdea, productIdea } from "../../lib/guided-idea"
import { aiSettingsPath } from "../../lib/integrations-path"
import { MAX_AI_INPUT_CHARS } from "../../lib/limits"
import { IdeaCards } from "../idea-cards"
import { PostFormatChips } from "../post-format-chips"
import { PostLanguageChips } from "../post-language-chips"
import { SelfServeButton } from "../self-serve-button"
import { GroupLabel, GuidedScreen, GuidedTitle } from "./guided-screen"
import { IdeaQuestionSheet } from "./idea-question-sheet"

const MAX_SHOWN = 4

type Question =
  | { kind: "needsInput"; idea: PostIdea }
  | { kind: "ownIdea"; media: ComposerMedia | null }

export const StepIdeas = ({
  canWrite,
  current,
  destinationId,
  header,
  language,
  length,
  onChooseForMe,
  onContinue,
  onLanguageChange,
  onLengthChange,
  onPick,
  onPickWithoutAi,
  workspaceId,
}: {
  canWrite: boolean
  /** The idea the post is already built on (coming back to step 1), or null. */
  current: PostIdea | null
  /** The first page of the post: its profile names the languages to offer. */
  destinationId?: string
  header: React.ReactNode
  /** The language the AI writes in; `null`: the page's. */
  language: string | null
  /** The post style the AI writes at; `null`: each network's usual length. */
  length: PostLength | null
  onChooseForMe: () => void
  /** Goes on with `current` and keeps what was written from it. */
  onContinue: () => void
  onLanguageChange: (language: string | null) => void
  onLengthChange: (length: PostLength | null) => void
  onPick: (idea: PostIdea, media: ComposerMedia | null) => void
  /** With no AI the seller's own idea or image goes straight to a draft. */
  onPickWithoutAi: (text: string, media: ComposerMedia | null) => void
  workspaceId: string
}) => {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const [sellText, setSellText] = useState("")
  const [sellAnswer, setSellAnswer] = useState<string | null>(null)
  const [question, setQuestion] = useState<Question | null>(null)
  useAutoPickLanguage(sellText, onLanguageChange)

  const pick = (idea: PostIdea) => {
    if (idea.needsInput) {
      setQuestion({ idea, kind: "needsInput" })
      return
    }
    onPick(idea, null)
  }
  const pickProduct = async (productId: string | null) => {
    if (!productId) {
      return
    }
    const found = await queryClient.fetchQuery(
      orpc.productsAPI.listProductsAuthorizedAPI.queryOptions({
        input: { ids: [productId], perPage: 1, workspaceId },
      }),
    )
    const product = found.data.find((item) => item.id === productId)
    if (!product) {
      return
    }
    if (canWrite) {
      onPick(productIdea(product), null)
    } else {
      onPickWithoutAi(product.name, null)
    }
  }
  const answerOwn = (text: string, media: ComposerMedia | null) => {
    if (canWrite) {
      onPick(ownIdea(text), media)
    } else {
      onPickWithoutAi(text, media)
    }
  }
  const submitSell = (event: FormEvent) => {
    event.preventDefault()
    if (sellText.trim()) {
      setSellAnswer(sellText.trim())
    }
  }

  const sellForm = (
    <form className="space-y-2" onSubmit={submitSell}>
      <div className="space-y-1.5">
        <span className="font-semibold text-[15px]">
          {t("socialPostsAi.pageProfile.sellsQuestion")}
        </span>
        <Textarea
          aria-label={t("socialPostsAi.pageProfile.sellsQuestion")}
          className="min-h-[78px] rounded-xl bg-card px-3.5 py-3 text-[15px] leading-normal"
          maxLength={MAX_AI_INPUT_CHARS}
          onChange={(event) => setSellText(event.target.value)}
          placeholder={t("socialPostsAi.pageProfile.sellsPlaceholder")}
          value={sellText}
        />
      </div>
      <Button disabled={!sellText.trim()} type="submit">
        {t("socialPostsAi.guided.step1.sellsContinue")}
      </Button>
    </form>
  )

  const body = (() => {
    if (!canWrite) {
      return (
        <div className="space-y-3 rounded-xl bg-primary/10 px-3.5 py-3">
          <p className="font-semibold text-[15px] leading-snug">
            {t("socialPostsAi.guided.noAi.title")}
          </p>
          <p className="text-[13px] text-foreground/80">
            {t("socialPostsAi.guided.noAi.body")}
          </p>
          <Link
            className={buttonVariants({ size: "sm" })}
            href={aiSettingsPath(workspaceId)}
          >
            {t("socialPostsAi.prompt.connectAi")}
          </Link>
        </div>
      )
    }
    return (
      <IdeaCards
        count={MAX_SHOWN}
        from={sellAnswer ?? undefined}
        language={language}
        more
        needsDescription={sellForm}
        noteOf={(idea) =>
          idea.needsInput ? t("socialPostsAi.guided.step1.askNote") : undefined
        }
        onPick={pick}
        workspaceId={workspaceId}
      />
    )
  })()

  return (
    <GuidedScreen
      footer={
        canWrite ? (
          <>
            {current ? (
              <Button onClick={onContinue} type="button">
                {t("socialPostsAi.guided.step1.next")}
              </Button>
            ) : null}
            <Button
              onClick={onChooseForMe}
              type="button"
              variant={current ? "outline" : "default"}
            >
              {t("socialPostsAi.guided.createForMe")}
            </Button>
            <p className="text-center text-muted-foreground text-xs sm:order-first sm:flex-1 sm:text-start">
              {t("socialPostsAi.guided.step1.createForMeHint")}
            </p>
          </>
        ) : null
      }
      header={header}
    >
      <GuidedTitle
        description={
          canWrite ? t("socialPostsAi.guided.step1.description") : undefined
        }
        title={t("socialPostsAi.guided.step1.title")}
      />
      {current ? (
        <div className="space-y-1 rounded-xl border border-primary/40 bg-primary/10 px-3.5 py-3">
          <p className="font-semibold text-muted-foreground text-xs uppercase tracking-wider">
            {t("socialPostsAi.guided.step1.current")}
          </p>
          <p className="font-semibold text-[15px] leading-snug">
            {current.title}
          </p>
        </div>
      ) : null}
      {canWrite ? (
        <>
          <PostLanguageChips
            destinationId={destinationId}
            onChange={onLanguageChange}
            value={language}
            workspaceId={workspaceId}
          />
          <PostFormatChips
            disabled={false}
            onChange={(next) =>
              onLengthChange(postLengths.safeParse(next).data ?? null)
            }
            threadAvailable={false}
            value={length}
          />
        </>
      ) : null}
      {body}
      <GroupLabel>{t("socialPostsAi.guided.step1.haveOwn")}</GroupLabel>
      <div className="flex flex-wrap gap-2">
        <SelfServeButton
          onClick={() => setQuestion({ kind: "ownIdea", media: null })}
        >
          {t("socialPostsAi.guided.step1.ownIdea")}
        </SelfServeButton>
        <MediaLibraryTrigger
          fileType="image"
          onSelect={(file) =>
            setQuestion({ kind: "ownIdea", media: fromLibraryFile(file) })
          }
          workspaceId={workspaceId}
        >
          <SelfServeButton>
            {t("socialPostsAi.guided.step1.myImage")}
          </SelfServeButton>
        </MediaLibraryTrigger>
        {/* On the same row as the seller's own idea and image, so the step fits without scrolling. */}
        <div className="w-full max-w-md sm:w-auto sm:min-w-64 sm:flex-1">
          <ProductCombobox
            onChange={pickProduct}
            placeholder={t("socialPostsAi.guided.step1.oneProduct")}
            value={null}
          />
        </div>
      </div>
      <IdeaQuestionSheet
        allowSkip={question?.kind === "needsInput"}
        description={
          question?.kind === "needsInput"
            ? t("socialPostsAi.guided.question.description")
            : undefined
        }
        extraLabel={
          question?.kind === "needsInput"
            ? t("socialPostsAi.guided.question.extra")
            : undefined
        }
        firstLabel={
          question?.kind === "needsInput"
            ? (question.idea.needsInput ?? "")
            : t("socialPostsAi.guided.question.ownLabel")
        }
        key={
          question?.kind === "needsInput" ? question.idea.id : question?.kind
        }
        onClose={() => setQuestion(null)}
        onSkip={() => {
          if (question?.kind === "needsInput") {
            onPick(question.idea, null)
          }
          setQuestion(null)
        }}
        onSubmit={(answers) => {
          if (question?.kind === "needsInput") {
            onPick(answeredIdea(question.idea, answers), null)
          } else if (question?.kind === "ownIdea") {
            answerOwn(answers[0] ?? "", question.media)
          }
          setQuestion(null)
        }}
        open={question !== null}
        title={
          question?.kind === "needsInput"
            ? t("socialPostsAi.guided.question.title")
            : t("socialPostsAi.guided.question.ownTitle")
        }
      />
    </GuidedScreen>
  )
}
