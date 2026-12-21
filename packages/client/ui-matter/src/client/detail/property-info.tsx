/**
 * Field metadata for the property row menu: semantic kind, type glyph and
 * read-only option lists derived from the domain vocabularies.
 *
 * @module @matter/ui-matter/client/detail/property-info
 */

import type { ReactNode } from "react"
import {
  ArrowUpRight,
  Calendar,
  CircleChevronDown,
  CircleDot,
  Hash,
  Link as LinkIcon,
  List,
  SquareCheck,
  Type as TypeIcon,
  User,
} from "lucide-react"
import type { Translate } from "../locale.ts"

/** Semantic property kind used for its type glyph and label. */
export type PropertyFieldKind =
  | "status"
  | "select"
  | "number"
  | "multi"
  | "person"
  | "date"
  | "url"
  | "relation"
  | "text"
  | "checkbox"

/** One read-only option shown in the edit-property cascade panel. */
export interface PropertyOption {
  readonly id: string
  readonly label: string
  readonly icon?: ReactNode
}

/** Metadata one property row needs for its menu and cascade panels. */
export interface PropertyInfo {
  readonly key: string
  /** Localized field name. */
  readonly name: string
  readonly kind: PropertyFieldKind
  /** Options when the field draws from a fixed or loaded vocabulary. */
  readonly options?: readonly PropertyOption[]
  /** True for workspace custom properties (not fixed business fields). */
  readonly custom?: boolean
}

/**
 * Localized type name for a property kind.
 * @param kind - semantic property kind.
 * @param t - dictionary lookup.
 * @returns localized type label.
 */
export function propertyTypeLabel(kind: PropertyFieldKind, t: Translate): string {
  switch (kind) {
    case "status": return t("propertyTypeStatus")
    case "select": return t("propertyTypeSelect")
    case "number": return t("propertyTypeNumber")
    case "multi": return t("propertyTypeMulti")
    case "person": return t("propertyTypePerson")
    case "date": return t("propertyTypeDate")
    case "url": return t("propertyTypeUrl")
    case "relation": return t("propertyTypeRelation")
    case "text": return t("propertyTypeText")
    case "checkbox": return t("propertyTypeCheckbox")
  }
}

/**
 * Decorative 14px type glyph for a property kind.
 * @param props - semantic kind.
 * @returns glyph element.
 */
export function PropertyTypeIcon(props: { readonly kind: PropertyFieldKind }): ReactNode {
  const common = { size: 14, strokeWidth: 1.5, "aria-hidden": true as const }
  switch (props.kind) {
    case "status": return <CircleDot {...common} />
    case "select": return <CircleChevronDown {...common} />
    case "number": return <Hash {...common} />
    case "multi": return <List {...common} />
    case "person": return <User {...common} />
    case "date": return <Calendar {...common} />
    case "url": return <LinkIcon {...common} />
    case "relation": return <ArrowUpRight {...common} />
    case "text": return <TypeIcon {...common} />
    case "checkbox": return <SquareCheck {...common} />
  }
}
