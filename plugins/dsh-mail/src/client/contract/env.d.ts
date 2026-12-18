declare module '*.css?raw' {
  const css: string
  export default css
}

declare module '*.module.css' {
  const classes: Readonly<Record<string, string>>
  export default classes
}

/** Compiled CSS Modules text injected by scripts/build.mjs. */
declare const __DSH_MAIL_STYLES__: string
