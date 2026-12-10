/** Seconds added after a spoken sentence, so the next scene does not start on its last word. */
const VOICE_TAIL_SECONDS = 0.4
/** Silent reading speed. */
const READ_CHARS_PER_SECOND = 15
const MIN_SCENE_SECONDS = 2.5
export const SILENT_SCENE_MAX_SECONDS = 6
/**
 * A voiced scene may run longer than a silent one so the sentence is never cut
 * off (the plan's 6 s would clip a 120-character sentence); 6 scenes of 10 s
 * still fit the default video limit: the settings refuse a pair of limits where they would not (`checkPostAiLimits`).
 */
export const VOICED_SCENE_MAX_SECONDS = 10

/**
 * How much faster a voice-over is played so it fits a voiced scene (1: as
 * spoken). A sentence read slower than the longest scene allows is sped up,
 * never cut mid-word, and the video stays within its length limit.
 */
export function voiceTempo(voiceSeconds: number): number {
  return Math.max(
    1,
    voiceSeconds / (VOICED_SCENE_MAX_SECONDS - VOICE_TAIL_SECONDS),
  )
}

export function sceneDurationSeconds(props: {
  text: string
  voiceSeconds: number | null
}): number {
  if (props.voiceSeconds === null) {
    return Math.min(
      SILENT_SCENE_MAX_SECONDS,
      Math.max(MIN_SCENE_SECONDS, props.text.length / READ_CHARS_PER_SECOND),
    )
  }
  return Math.min(
    VOICED_SCENE_MAX_SECONDS,
    Math.max(MIN_SCENE_SECONDS, props.voiceSeconds + VOICE_TAIL_SECONDS),
  )
}
