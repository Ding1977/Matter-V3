/**
 * Property-block display setting shown inside the detail display panel. The
 * standard style preserves the existing rows; compact follows Linear's dense
 * two-column property list. The choice persists per user through the shared
 * `usePropertiesDisplayMode` hook, so every detail page picks it up.
 *
 * @module @matter/ui-matter/client/detail/DetailPropertiesDisplaySetting
 */

import type { ReactNode } from "react"
import type { Translate } from "../locale.ts"
import {
  PROPERTIES_DISPLAY_MODES,
  usePropertiesDisplayMode,
  type PropertiesDisplayMode,
} from "./property-display.tsx"
import css from "./detail-display.module.css"

/** Props of the property display setting section. */
export interface DetailPropertiesDisplaySettingProps {
  readonly t: Translate
}

/** Localized label for one display mode. */
function modeLabel(mode: PropertiesDisplayMode, t: Translate): string {
  return mode === "compact" ? t("propertiesDisplayCompact") : t("propertiesDisplayStandard")
}

/**
 * Render the standard / compact property display mode buttons.
 * @param props - dictionary lookup.
 * @returns the setting section.
 */
export function DetailPropertiesDisplaySetting({ t }: DetailPropertiesDisplaySettingProps): ReactNode {
  const display = usePropertiesDisplayMode()
  return (
    <section className={css.menuSection} data-properties-display-setting="">
      <h3 className={css.menuHeading}>{t("propertiesDisplayLabel")}</h3>
      <div className={css.propertiesModeOptions} role="group" aria-label={t("propertiesDisplayLabel")}>
        {PROPERTIES_DISPLAY_MODES.map((mode) => {
          const selected = mode === display.mode
          return (
            <button
              key={mode}
              type="button"
              className={css.widthOption}
              aria-pressed={selected}
              data-selected={selected ? "true" : "false"}
              data-properties-display-option={mode}
              onClick={() => { display.setMode(mode) }}
            >
              <span className={css.propertiesModeGlyph} data-properties-display-glyph={mode} aria-hidden="true" />
              {modeLabel(mode, t)}
            </button>
          )
        })}
      </div>
    </section>
  )
}
