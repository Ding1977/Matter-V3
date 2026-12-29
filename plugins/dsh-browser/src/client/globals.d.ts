declare const __DSH_BROWSER_STYLES__: string | undefined
declare module '*.module.css' {
  const classes: Readonly<Record<string, string>>
  export default classes
}
