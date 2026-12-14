/**
 * 模板公开出口：列表与详情两套模板及其规格。
 *
 * @module @matter/ui-matter/client/templates
 */

export {
  ListTemplate,
  TemplateCount,
  TemplateHeader,
  TemplateStateSlot,
  type ListTemplateProps,
  type TemplateGroup,
  type TemplateListState,
  type TemplateRow,
  type TemplateSelect,
} from "./list-template.tsx"

export {
  DetailProperties,
  DetailPropertyRow,
  DetailTemplate,
  type DetailBodySpec,
  type DetailPropertiesProps,
  type DetailPropertyRowSpec,
  type DetailRefs,
  type DetailSlot,
  type DetailState,
  type DetailTemplateProps,
} from "./detail/detail-template.tsx"
