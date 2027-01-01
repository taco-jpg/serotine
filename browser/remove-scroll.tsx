import { forwardRef, useState, type ComponentProps } from "react"
import { Slot } from "@radix-ui/react-slot"
import { RemoveScroll as Lock } from "react-remove-scroll"

/** Holds the page still behind a dialog, but only a page that scrolls. The app's own screens never do,
 * and locking them restyled every element on them before the dialog could show. */
export const RemoveScroll = Object.assign(forwardRef<HTMLElement, ComponentProps<typeof Lock>>(function RemoveScroll(props, ref) {
  const [scrolls] = useState(() => document.documentElement.scrollHeight > window.innerHeight + 1)
  if (scrolls) return <Lock {...props} ref={ref} />
  return <Slot ref={ref}>{props.children}</Slot>
}), { classNames: Lock.classNames })
