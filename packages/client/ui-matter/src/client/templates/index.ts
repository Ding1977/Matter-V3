/**
 * 模板公开出口：列表模板与详情模板，各自连同其行/字段规格。
 *
 * 两个模板各自拥有一种页面形态：列表拥有「多条记录的浏览」，详情拥有
 * 「一条记录的通读」。业务变体只填插槽，不复制两者的样式。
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
  DetailTemplate,
  type DetailTemplateProps,
  type TemplateDetailState,
  type TemplateField,
  type TemplateSection,
} from "./detail-template.tsx"
