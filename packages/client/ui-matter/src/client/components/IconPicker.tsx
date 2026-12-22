/**
 * Property icon picker: the edit-property panel icon opens the shared icon
 * catalog picker (DSH system icons and Lucide icons, search, random, recent history)
 * and persists the choice for that property key.
 *
 * @module @matter/ui-matter/client/components/IconPicker
 */

import { useState, type ReactNode } from "react"
import type { Translate } from "../locale.ts"
import type { PropertyFieldKind } from "../detail/property-info.tsx"
import { Popover } from "../views/Popover.tsx"
import { setPropertyIcon } from "../property-icon-store.ts"
import { PropertyIcon, usePropertyIcon } from "./PropertyIcon.tsx"
import { IconCatalogPicker } from "./IconCatalogPicker.tsx"
import css from "./icon-picker.module.css"

/** Props of the property icon picker trigger. */
export interface IconPickerButtonProps {
  /** Property key whose icon override is edited. */
  readonly propertyKey: string
  /** Fallback semantic kind when no override exists. */
  readonly kind: PropertyFieldKind
  /** Dictionary lookup. */
  readonly t: Translate
}

/**
 * Render the clickable property icon and its picker popover.
 * @param props - property key, fallback kind and dictionary.
 * @returns icon trigger and portaled picker.
 */
export function IconPickerButton(props: IconPickerButtonProps): ReactNode {
  const { propertyKey, kind, t } = props
  const current = usePropertyIcon(propertyKey)
  const [open, setOpen] = useState(false)
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label={t("iconPickerTitle")}
      width={312}
      align="start"
      zIndex={1500}
      panelAttrs={{ "data-property-icon-picker": "" }}
      trigger={(toggle) => (
        <button
          type="button"
          className={css.trigger}
          aria-label={t("propertyIconChange")}
          title={t("propertyIconChange")}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={toggle}
        >
          <PropertyIcon propertyKey={propertyKey} kind={kind} />
        </button>
      )}
    >
      <IconCatalogPicker
        current={current}
        title={t("iconPickerTitle")}
        removeLabel={t("iconPickerRemove")}
        t={t}
        onSelect={(icon) => {
          setPropertyIcon(propertyKey, icon)
          setOpen(false)
        }}
        onRemove={() => {
          setPropertyIcon(propertyKey, undefined)
          setOpen(false)
        }}
      />
    </Popover>
  )
}
