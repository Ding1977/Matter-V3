/** CSS Modules are transformed into scoped class maps by the Client bundle build. */
declare module "*.module.css" {
  const classes: Readonly<Record<string, string>>
  export default classes
}
