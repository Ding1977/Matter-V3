/**
 * Published TRAE CN token prices.
 *
 * Rates come from the vendor's own billing page ("模型价格参考表"), in CNY per
 * million tokens: https://docs.volcengine.com/docs/trae-cn/billing-items,
 * observed 2026-12-04. A model the page prices by context tier uses its lowest
 * tier here; the page is the authority when a rate changes.
 *
 * @module @matter/llm-agent-trae/prices
 */

import type { AgentTokenCost } from "@matter/llm-agent"

/** Input, output, and cache-read CNY rates per million tokens. */
type Rate = readonly [input: number, output: number, cacheRead?: number]

/** Rates keyed by the App's `config_name`. */
const TRAE_TOKEN_PRICES: Readonly<Record<string, Rate>> = {
  "Doubao-Seed-Evolving": [6, 30, 1.2],
  "Doubao-Seed-2.1-Pro": [6, 30, 1.2],
  "Doubao-Seed-2.1-Turbo": [3, 15, 0.6],
  "Doubao-Seed-Code": [1.2, 8, 0.64],
  "step-5-preview": [7, 20, 0.35],
  "glm-5.4": [8, 28, 2],
  "glm-5.3-flashx": [2, 7, 0.57],
  "glm-5.3-flash": [0.8, 2.8, 0.23],
  "glm-5.3": [8, 28, 2],
  "minimax-m4": [5, 20, 0.3],
  "minimax-m3.1-flash": [1, 4, 0.1],
  "minimax-m3": [2.1, 8.4, 0.42],
  "kimi-k3.1-pro-highspeed": [26, 136, 1.3],
  "kimi-k3.1-pro": [13, 68, 1.3],
  "kimi-k3": [20, 100, 2],
  "kimi-k2.8-preview": [6.5, 27, 1.7],
  "mimo-v2.6-pro": [3, 6, 0.025],
  "mimo-v2.6-flash": [1, 2, 0.02],
  "deepseek-v4.1-flash": [2, 8, 0.04],
  "DeepSeek-V4-Pro-Official": [9, 27, 0.3],
  "qwen4-max": [10, 30, 0.5],
  "qwen3.8-max": [12, 36, 2.4],
}

/**
 * Published rates for one model.
 * @param configName - the App's `config_name`.
 * @returns CNY per-million-token rates, or `undefined` when the page lists none.
 */
export function traeTokenCost(configName: string): AgentTokenCost | undefined {
  const rate = TRAE_TOKEN_PRICES[configName]
  if (rate === undefined) return undefined
  return {
    input: rate[0],
    output: rate[1],
    ...(rate[2] === undefined ? {} : { cacheRead: rate[2] }),
    currency: "CNY",
  }
}
