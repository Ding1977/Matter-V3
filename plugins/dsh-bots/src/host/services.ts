/**
 * Host service dependencies for the Matter Bots plugin.
 *
 * Hard dependencies activate the plugin; optional services are observed
 * through `ctx.inject` so profiles that omit them keep the plugin active and
 * simply degrade the features that need them.
 */
import type { Context } from '@deepseek-ai/cordis'

/** Services every supported Host profile must provide before activation. */
export const REQUIRED_SERVICES = [
  'storageDomain',
  'tools',
  'systemPrompt',
  'agents',
  'sessions',
  'sessionProjections',
  'agentPresets',
] as const

/** Services mounted only in some profiles; absence never throws. */
export const OPTIONAL_SERVICES = [
  'sessionController',
  'workspaceRegistry',
  'credentials',
  'subagents',
  'remoteAccess',
  'schedule',
  'tokenMeter',
  'webServer',
] as const

/** Names of optional services. */
export type OptionalServiceName = (typeof OPTIONAL_SERVICES)[number]

/** Read-only availability state for optional services. */
export interface OptionalServices {
  /**
   * Whether an optional service is currently mounted in this plugin's root.
   * @param service - optional service name.
   * @returns true while the service is present.
   */
  isAvailable(service: OptionalServiceName): boolean
}

/**
 * Observe optional services without failing activation when they are absent.
 * @param ctx - plugin context with its required services already available.
 * @returns a live availability lookup for the optional services.
 */
export function watchOptionalServices(ctx: Context): OptionalServices {
  const available = new Set<OptionalServiceName>()
  for (const service of OPTIONAL_SERVICES) {
    ctx.inject([service], (scope) => {
      available.add(service)
      scope.effect(() => () => {
        available.delete(service)
      })
    })
  }
  return {
    isAvailable: (service) => available.has(service),
  }
}
