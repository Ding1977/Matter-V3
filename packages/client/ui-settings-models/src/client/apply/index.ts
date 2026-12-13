/**
 * Client plugin: mounts the generated `llmModelsAdmin` Remote namespace and
 * registers the Models section on `settings.section`.
 *
 * @module @matter/ui-settings-models/client/apply
 */

import type { ComponentType } from "react"
import type { TypertRemoteContribution } from "@deepseek-ai/dsh-typert-protocol"
import TYPERT_REMOTE from "@matter/llm-controller/remote"
import type { ModelsSectionProps, ModelsSectionSource, Translate } from "../contract/index.ts"
import { ModelsSection } from "./ModelsSection.ts"
import { createHttpModelsSource } from "./http-source.ts"
import { createRemoteModelsSource, type LlmAdminRemote } from "./remote-source.ts"
import { createTranslator, en, zh } from "./locales.ts"

/** Plugin name. */
export const name = "ui-settings-models"

/** Client services required by the section. */
export const inject = ["slots", "locale", "remote"] as const

/** One registered settings section definition. */
export interface SettingsSectionRegistration {
  /** Slot name. */
  readonly name: "settings.section"
  /** Section id. */
  readonly id: "models"
  /** Nav order. */
  readonly order: number
  /** Nav label. */
  readonly label: () => string
  /** Props injected into the component. */
  readonly inject: () => ModelsSectionProps
}

/** Client Remote gateway surface used by this plugin. */
export interface ModelsRemoteContext {
  /** Mount one generated Host-for-Client contribution in this fiber. */
  $mount(contribution: TypertRemoteContribution): Promise<unknown>
}

/** Minimal client context surface. */
export interface ModelsClientContext {
  /** Slot registry. */
  readonly slots: {
    inject(name: "settings.section", callback: () => unknown): void
    register(definition: SettingsSectionRegistration, component: ComponentType<ModelsSectionProps>): unknown
  }
  /** Locale service. */
  readonly locale?: {
    bind(namespace: "settings.models"): Translate
    register?(namespace: "settings.models", dictionaries: { readonly zh: Readonly<Record<string, string>>; readonly en: Readonly<Record<string, string>> }): void
  }
  /** Client Remote gateway; the desktop shell provides it. */
  readonly remote?: ModelsRemoteContext
  /** Read a provided service without declaring it in `inject`. */
  get?(name: string): unknown
}

/** A plugin config value; the client runtime wraps config entries as reactive sources. */
type ConfigValue<T> = T | { readonly get: () => T }

/** Assembly options. */
export interface ModelsPluginOptions {
  /** Host-side data and write source; overrides the Remote source. */
  readonly source?: ConfigValue<ModelsSectionSource>
  /** Local admin base URL; only used when no Remote gateway is present. */
  readonly baseUrl?: ConfigValue<string>
  /** Initial provider selection. */
  readonly initialProvider?: ConfigValue<string>
}

/** Read a config entry, whether the runtime supplied a reactive source or a plain value. */
function readConfig<T>(value: ConfigValue<T> | undefined): T | undefined {
  if (value !== undefined && typeof (value as { readonly get?: unknown }).get === "function") {
    return (value as { readonly get: () => T }).get()
  }
  return value as T | undefined
}

/** Register the Models section. */
export async function apply(ctx: ModelsClientContext, options: ModelsPluginOptions = {}): Promise<void> {
  if (ctx.locale?.register !== undefined) ctx.locale.register("settings.models", { zh, en })
  const t = ctx.locale?.bind("settings.models") ?? createTranslator()
  const source = readConfig(options.source) ?? await createSource(ctx, readConfig(options.baseUrl))
  const initialProvider = readConfig(options.initialProvider)
  ctx.slots.inject("settings.section", () => ctx.slots.register({
    name: "settings.section",
    id: "models",
    order: 10,
    label: () => t("nav"),
    inject: () => ({
      source,
      t,
      ...(initialProvider === undefined ? {} : { initialProvider }),
    }),
  }, ModelsSection))
}

/** Prefer the generated Remote namespace; the local admin endpoint is a test bridge. */
async function createSource(
  ctx: ModelsClientContext,
  baseUrl: string | undefined,
): Promise<ModelsSectionSource> {
  const remote = ctx.remote
  if (remote === undefined || baseUrl !== undefined) {
    return createHttpModelsSource({ baseUrl: baseUrl ?? "http://127.0.0.1:4319" })
  }
  const mounting = remote.$mount(TYPERT_REMOTE)
  // Attach a handler now so an early mount failure is not reported as unhandled;
  // the section still observes the same rejection when it first loads.
  void mounting.catch(() => undefined)
  return createRemoteModelsSource(() => {
    const namespace = ctx.get?.("remote.llmModelsAdmin") as LlmAdminRemote | undefined
    if (namespace === undefined) throw new Error("llmModelsAdmin Remote namespace is unavailable")
    return namespace
  }, mounting)
}
