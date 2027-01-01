/** What the chosen palette looked like last time, so a page starts in it instead of flashing the default. */
export const FIRST_PAINT_KEY = "serotine:first-paint:v1"

/**
 * Runs before the first paint, in both page shells. Only colours are taken from storage.
 * ThemeProvider then applies the real palette and keeps this copy up to date.
 */
export const FIRST_PAINT = `try{const p=JSON.parse(localStorage.getItem("${FIRST_PAINT_KEY}"));if(p){const t=localStorage.getItem("theme"),d=t==="dark"||(t!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches);for(const[k,v]of Object.entries(p[d?"dark":"light"]))if(/^--[a-z0-9-]+$/.test(k)&&/^#[0-9a-f]{6}$/i.test(v))document.documentElement.style.setProperty(k,v)}}catch{}`
