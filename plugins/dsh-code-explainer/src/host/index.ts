/**
 * `@matter/dsh-code-explainer` Host plugin entry.
 *
 * Registers the owner-only `dshCodeExplainer` Typert Remote facade. Optional
 * services (`llm`, `agentDefaultModel`) are looked up lazily per request, so
 * profiles without them stay active and degrade to the local rule fallback.
 */
import type { Context } from '@deepseek-ai/cordis'
import { Config } from './config.ts'
import type { Config as ExplainerConfig } from './config.ts'
import { ExplainerEngine } from './explainer.ts'
import type { LlmServiceAccess } from './model.ts'
import { CodeExplainerService } from './remote.ts'
import { EXPLAINER_PLUGIN_NAME } from '../shared/remote-types.ts'

export const name = EXPLAINER_PLUGIN_NAME
export const inject: string[] = []
export { Config }
export { ExplainerEngine } from './explainer.ts'
export { CodeExplainerService } from './remote.ts'
export { analyzeSource, detectLanguage, locateSelection } from './analyzer.ts'
export { buildWorkspaceMap } from './workspace-map.ts'
export { buildTour } from './tour.ts'
export type { Config as ExplainerConfig } from './config.ts'

function hostService(ctx: Context, name: string): unknown {
  const get = (ctx as unknown as { get?: (key: string) => unknown }).get
  if (typeof get !== 'function') return undefined
  try { return get.call(ctx, name) } catch { return undefined }
}

/**
 * Activate the code explainer for one plugin fiber. Nothing reads code at
 * activation; files are only read on explicit owner Remote requests.
 */
export function apply(ctx: Context, input: Partial<Config> = {}): void {
  const config = Config({ ...input } as ExplainerConfig) as ExplainerConfig
  if (!config.enabled) return
  const llmAccess = (): LlmServiceAccess => ({
    llm: hostService(ctx, 'llm'),
    defaultModel: hostService(ctx, 'agentDefaultModel'),
  })
  const logger = (ctx as unknown as { logger?: { info?: (message: string) => void } }).logger
  const engine = new ExplainerEngine({
    config,
    llmAccess,
    ...(logger?.info === undefined ? {} : { log: (message: string) => logger.info?.(message) }),
  })
  const service = new CodeExplainerService(ctx, engine)
  void service
}
