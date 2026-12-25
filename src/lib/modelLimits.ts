import type { ModelOption } from './api'

export type OutputLimitSetting = number | 'max' | 'auto'

const PRESET_STEPS = [1024, 4096, 8192, 16384, 32768, 65536, 131072]

/**
 * Resolve the `max_tokens` we actually send.
 *
 * - `'max'`   → the ceiling the provider declares for this model
 * - `number`  → the chosen value, clamped to that ceiling
 * - `'auto'`  → generous headroom bounded by the model's published limits,
 *               giving reasoning models extra budget so hidden thoughts do not
 *               starve the visible answer.
 */
export function resolveOutputLimit(
  model: ModelOption | undefined,
  setting: OutputLimitSetting,
  reasoningActive = false,
): number | undefined {
  const ceiling = model?.outputTokens
  if (setting === 'max') return ceiling
  if (typeof setting === 'number') return ceiling ? Math.min(setting, ceiling) : setting
  const target = reasoningActive ? 32_768 : 24_576
  const automaticLimit = model?.contextTokens
    ? Math.max(256, Math.min(target, Math.floor(model.contextTokens * 0.25)))
    : target
  if (ceiling) return Math.min(ceiling, model?.contextTokens ? automaticLimit : target)
  if (model?.contextTokens) return automaticLimit
  return undefined
}

/** Steps that make sense for this model; the model's own ceiling is appended. */
export function outputPresetsFor(model: ModelOption | undefined): number[] {
  const ceiling = model?.outputTokens
  if (!ceiling) return PRESET_STEPS
  const within = PRESET_STEPS.filter((step) => step < ceiling)
  return within.includes(ceiling) ? within : [...within, ceiling]
}

/** True when the provider told us nothing about this model's limits. */
export function limitsUnknown(model: ModelOption | undefined): boolean {
  return !model?.outputTokens && !model?.contextTokens
}
