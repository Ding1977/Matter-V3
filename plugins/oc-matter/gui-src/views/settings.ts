/**
 * Matter plugin settings page: connection diagnostics, test button and the
 * configuration snippet. The token itself is never displayed or stored here.
 *
 * @module @matter/oc-matter/gui-src/views/settings
 */

import ui from "@opencode/ui"
import { failureDescription, tt, versionOf, type ViewEnv } from "./common"

const CONFIG_SNIPPET = `{
  "plugins": [
    {
      "package": "./plugins/oc-matter",
      "options": {
        "url": "http://127.0.0.1:3211",
        "tokenEnv": "MATTER_TOKEN"
      }
    }
  ]
}`

function StatusBadge(env: ViewEnv, text: string, variant: "neutral" | "success" | "warning" | "danger"): UiNode {
  return ui.badge({ key: "settings-status-badge", text, variant })
}

/** Settings page body. */
export function MatterSettingsView(env: ViewEnv, view: View): UiNode | null {
  const controller = env.controller
  return view.Memo("matter-settings-view", versionOf(env, JSON.stringify(controller.state.system)), () => {
    const system = controller.state.system
    const status = system.status
    const configured = status?.configured === true
    const statusText = status === undefined
      ? tt(env, "settings.unknown")
      : configured
        ? tt(env, "settings.configured")
        : tt(env, "settings.notConfigured")
    const statusVariant: "neutral" | "success" | "warning" | "danger" =
      status === undefined ? "neutral" : configured ? "success" : "warning"
    const baseUrl = status?.baseUrl ?? tt(env, "settings.baseUrlUnset")
    const tokenEnv = status?.tokenEnv ?? "MATTER_TOKEN"
    const events = status?.events
    const eventsText = events === undefined
      ? tt(env, "settings.eventsIdle")
      : events.state === "connected"
        ? tt(env, "settings.eventsConnected")
        : events.message ?? tt(env, "settings.eventsState", { state: events.state })
    const problem = status?.problem ?? system.statusFailure?.message

    const rows: UiNode[] = [
      ui.settingsRow(
        {
          id: "matter-connection-state",
          title: tt(env, "settings.connectionTitle"),
          description: problem ?? tt(env, "settings.connectionDescription"),
        },
        StatusBadge(env, statusText, statusVariant),
      ),
      ui.settingsRow(
        {
          id: "matter-base-url",
          title: tt(env, "settings.baseUrl"),
          description: baseUrl,
        },
        StatusBadge(env, status?.hasToken === true ? tt(env, "settings.tokenPresent") : tt(env, "settings.tokenMissing"), status?.hasToken === true ? "success" : "warning"),
      ),
      ui.settingsRow(
        {
          id: "matter-token-env",
          title: tt(env, "settings.tokenEnv"),
          description: tt(env, "settings.tokenEnvDescription", { env: tokenEnv }),
        },
        ui.button({
          key: "settings-test",
          text: tt(env, "settings.test"),
          size: "small",
          variant: "outline",
          loading: system.testing,
          disabled: system.testing,
          onPress: () => {
            void controller.testConnection()
          },
        }),
      ),
      ui.settingsRow(
        {
          id: "matter-events-state",
          title: tt(env, "settings.eventsTitle"),
          description: eventsText,
        },
        ui.button({
          key: "settings-refresh",
          text: tt(env, "settings.refresh"),
          size: "small",
          variant: "ghost",
          onPress: () => {
            void controller.loadSystemStatus()
          },
        }),
      ),
    ]

    const testResult = system.testResult
    const resultNode: UiNode | null =
      testResult === undefined
        ? null
        : testResult.ok
          ? ui.row({ key: "settings-test-ok", w: "full", gap: 8, align: "center", px: 10, py: 8, radius: 4, fill: "status-success-bg", role: "status" }, [
              ui.icon("matter-check", { size: 14, color: "status-success" }),
              ui.text(tt(env, "settings.testSuccess"), { size: 12, lineHeight: 18, color: "text-base", wrap: true, grow: 1 }),
            ])
          : ui.row({ key: "settings-test-fail", w: "full", gap: 8, align: "center", px: 10, py: 8, radius: 4, fill: "status-danger-bg", role: "alert" }, [
              ui.icon("matter-alert", { size: 14, color: "status-danger" }),
              ui.text(failureDescription(env, testResult.failure), { size: 12, lineHeight: 18, color: "text-base", wrap: true, grow: 1 }),
            ])

    return ui.col({ key: "matter-settings", w: "full", gap: 14, pad: 16, scrollY: true }, [
      ui.settingsList({ key: "settings-connection-list", title: tt(env, "settings.connectionTitle") }, rows),
      resultNode,
      ui.settingsList({ key: "settings-config-list", title: tt(env, "settings.configTitle") }, [
        ui.settingsRow({
          id: "matter-config-row",
          title: tt(env, "settings.configRowTitle"),
          description: tt(env, "settings.configRowDescription"),
        }),
      ]),
      ui.code({ key: "settings-config-snippet", content: CONFIG_SNIPPET, language: "json", wrap: true }),
      ui.text(tt(env, "settings.securityNote"), { key: "settings-security-note", size: 12, lineHeight: 18, color: "text-weak", wrap: true }),
    ])
  })
}
