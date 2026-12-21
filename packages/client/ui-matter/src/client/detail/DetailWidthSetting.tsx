/**
 * Detail width setting shown inside the detail display panel. Three named
 * tiers replace the old edge drag handles; the choice persists per user and
 * applies to both issue and project detail pages because both share this
 * control and the `useDetailWidth` hook.
 *
 * @module @matter/ui-matter/client/detail/DetailWidthSetting
 */

import type { ReactNode } from "react"
import type { Translate } from "../locale.ts"
import { DETAIL_WIDTH_TIERS, type DetailWidthTier } from "../domain/index.ts"
import { useDetailWidth } from "../views/useDetailWidth.ts"
import css from "./detail-display.module.css"

/** Props of the width setting section. */
export interface DetailWidthSettingProps {
  readonly t: Translate
}

/** Localized label for one tier. */
function tierLabel(tier: DetailWidthTier, t: Translate): string {
  switch (tier) {
    case "narrow": return t("detailWidthNarrow")
    case "standard": return t("detailWidthStandard")
    default: return t("detailWidthWide")
  }
}

/**
 * Render the named width tier buttons for the active detail page.
 * @param props - dictionary lookup.
 * @returns the setting section.
 */
export function DetailWidthSetting({ t }: DetailWidthSettingProps): ReactNode {
  const width = useDetailWidth()
  return (
    <section className={css.menuSection} data-detail-width-setting="">
      <h3 className={css.menuHeading}>{t("detailWidthLabel")}</h3>
      <div className={css.widthOptions} role="group" aria-label={t("detailWidthLabel")}>
        {DETAIL_WIDTH_TIERS.map((tier) => {
          const selected = tier === width.tier
          return (
            <button
              key={tier}
              type="button"
              className={css.widthOption}
              aria-pressed={selected}
              data-selected={selected ? "true" : "false"}
              data-width-tier={tier}
              onClick={() => { width.setTier(tier) }}
            >
              <span className={css.widthGlyph} data-width-glyph={tier} aria-hidden="true" />
              {tierLabel(tier, t)}
            </button>
          )
        })}
      </div>
    </section>
  )
}
