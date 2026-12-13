/**
 * Host half: settings schema and pre-application theme injection.
 *
 * @module @dsh/ui-appearance/host
 */

import z from "@deepseek-ai/schemastery"
import { bootAppearanceInjections, type AppearanceIndexInjection } from "./boot.ts"
import { APPEARANCE_THEME_FIELD, DEFAULT_THEME_ID } from "./settings.ts"

/** Reactive Host config entry. */
export interface AppearanceVolatile<T> {
  /** Current value. */
  get(): T
}

/** Live Host config accepted by {@link apply}. */
export interface AppearanceHostConfig {
  /** Selected theme family id. */
  theme: AppearanceVolatile<string>
}

/** DSH settings schema for the durable appearance section. */
export const Config = z.object({
  theme: z.string().max(64).default(DEFAULT_THEME_ID).volatile(),
})

/** Minimal settings context used by the Host half. */
export interface AppearanceHostContext {
  /** DSH plugin fiber; passed through to the settings scope. */
  readonly fiber?: unknown
  /** Run when the settings service is available. */
  inject(services: readonly string[], callback: (child: AppearanceSettingsChild) => void): void
  /** Subscribe to the webserver index table. */
  on(event: "webserver/index-inject", listener: (table: AppearanceIndexInjection[]) => void): void
}

/** Child context exposed by the settings injection. */
export interface AppearanceSettingsChild {
  /** Release a listener with the child fiber. */
  effect?(listener: () => void): void
  /** Settings service. */
  settings: {
    /** Register the Host-owned namespace. */
    configure(options: { auto: boolean }, fiber?: unknown): void
  }
}

/**
 * Register the appearance settings namespace and append the selected theme
 * rows to each index response.
 * @param ctx - DSH Host plugin context.
 * @param config - validated live config.
 */
export function apply(ctx: AppearanceHostContext, config: AppearanceHostConfig): void {
  ctx.inject(["settings"], (child) => {
    const configure = (): void => { child.settings.configure({ auto: false }, ctx.fiber) }
    if (child.effect === undefined) configure()
    else child.effect(configure)
  })
  ctx.on("webserver/index-inject", (table) => {
    table.push(...bootAppearanceInjections(config.theme.get()))
  })
}

/** Field name owned by this Host schema. */
export const THEME_FIELD = APPEARANCE_THEME_FIELD
