// Only `npm run build:legacy` uses this. Keep it out of the project root: with an
// open-next.config there, `wrangler deploy` hands every deployment to OpenNext.
import { defineCloudflareConfig } from "@opennextjs/cloudflare"

const cloudflareConfig = defineCloudflareConfig()

export default {
  ...cloudflareConfig,
  // `npm run build` builds the Rust Worker, so name the script that compiles Next.js.
  buildCommand: "npm run build:next",
}
