/**
 * CSS Module 的类型声明。
 *
 * tsc 不认识 `.module.css` 后缀，没有这份声明会在 `import css from "./x.module.css"`
 * 上报 TS2307。构建面由 `scripts/build-client-bundle.mjs` 处理，运行面不需要配置。
 *
 * @module @matter/ui-matter/client/assets
 */

declare module "*.module.css" {
  const classes: Readonly<Record<string, string>>
  export default classes
}
