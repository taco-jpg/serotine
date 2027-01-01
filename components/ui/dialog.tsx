'use client'

import * as React from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from '@/components/ui/icons'

import { focusMessageField } from '@/lib/focus'
import { cn } from '@/lib/utils'

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-[rgb(9_16_26/.42)] dark:bg-black/60',
        className,
      )}
      {...props}
    />
  )
}

/** Notes what had the focus while the dialog was being opened, before anything inside takes it. */
function RememberFocus({ target }: { target: React.RefObject<Element | null> }) {
  const [from] = React.useState(() => {
    if (typeof document === 'undefined') return null
    // A menu item is gone by the time the dialog closes; the button that opened the menu is not.
    const menu = document.activeElement?.closest('[role="menu"][aria-labelledby]')
    return menu ? document.getElementById(menu.getAttribute('aria-labelledby')!) : document.activeElement
  })
  React.useLayoutEffect(() => { target.current = from }, [from, target])
  return null
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  onCloseAutoFocus,
  container,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
  container?: HTMLElement
}) {
  const openedFrom = React.useRef<Element | null>(null)
  // Most dialogs open from a menu or a row and have no trigger of their own to go back to.
  const returnFocus = (event: Event) => {
    onCloseAutoFocus?.(event)
    if (event.defaultPrevented) return
    const from = openedFrom.current
    if (from instanceof HTMLElement && from !== document.body && from.isConnected) {
      from.focus({ preventScroll: true })
      if (document.activeElement === from) { event.preventDefault(); return }
    }
    requestAnimationFrame(() => { if (!document.activeElement || document.activeElement === document.body) focusMessageField() })
  }
  return (
    <DialogPortal data-slot="dialog-portal" container={container}>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          'serotine-dialog bg-popover text-popover-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed left-[50%] z-50 grid w-[calc(100%-2rem)] max-w-lg min-w-0 translate-x-[-50%] translate-y-[-50%] gap-5 rounded-2xl p-5 shadow-[var(--surface-shadow)] duration-200 sm:p-6',
          className,
        )}
        onCloseAutoFocus={returnFocus}
        {...props}
      >
        <RememberFocus target={openedFrom} />
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            className="focus-visible:ring-ring text-muted-foreground hover:text-foreground absolute top-3 right-3 flex size-9 items-center justify-center rounded-[10px] transition-colors hover:bg-[var(--hover)] focus-visible:ring-2 focus-visible:outline-hidden disabled:pointer-events-none pointer-coarse:top-1.5 pointer-coarse:right-1.5 pointer-coarse:size-11 [&_svg]:pointer-events-none [&_svg]:size-5 [&_svg]:shrink-0"
          >
            <X />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-header"
      className={cn('flex min-w-0 flex-col gap-1.5 pr-8 text-left', className)}
      {...props}
    />
  )
}

function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        'flex flex-col-reverse gap-2 sm:flex-row sm:justify-end',
        className,
      )}
      {...props}
    />
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn('text-[1.1875rem] leading-6 font-[660] tracking-[-0.014em]', className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn('text-muted-foreground text-sm leading-5 text-pretty', className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
