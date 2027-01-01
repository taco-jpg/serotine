/** Lets a message field grow with its text where the browser does not do so by itself. */
export function growField(node: HTMLTextAreaElement | null) {
  if (!node || CSS.supports("field-sizing", "content")) return
  node.style.height = "auto"
  node.style.height = Math.min(node.scrollHeight, 176) + "px"
}
