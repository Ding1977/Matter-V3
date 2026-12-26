/**
 * 模板公开出口：列表模板、详情模板，以及详情页使用的字段型模板。
 *
 * 业务变体只填插槽，不复制模板样式。
 *
 * @module @matter/ui-matter/client/templates
 */

export {
  ListTemplate,
  TemplateCount,
  TemplateHeader,
  TemplateStateSlot,
  type ListTemplateProps,
  type TemplateColumn,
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

export { DetailFields, type DetailFieldsDisplay } from "./detail-template.tsx"

export {
  IssueDetailTemplate,
  type IssueDetailTemplateProps,
  type TemplateDetailState,
  type TemplateField,
  type TemplateSection,
} from "./detail-template.tsx"
