/** esbuild's local-css loader emits a map from local class names to hashes. */
declare module "*.module.css" {
  const classes: Readonly<Record<string, string>>
  export default classes
}

/** Global stylesheet imports are side effects in the browser build. */
declare module "*.css"
