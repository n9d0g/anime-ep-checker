'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'

// A show's cover in its sheet header. Tapping it opens the biggest cover we
// have full screen, sized to fit and never past its own size; tapping
// anywhere, the close button or Esc goes back to the sheet.
export function SheetCover({
  title,
  coverUrl,
  fullCoverUrl,
}: {
  title: string
  coverUrl: string
  /** AniList's biggest cover; the shown one is used when there's none. */
  fullCoverUrl?: string | null
}) {
  const [open, setOpen] = useState(false)

  return (
    <>
      <button
        type="button"
        className="block h-[124px] w-[88px] cursor-zoom-in overflow-hidden rounded-[10px] bg-accent outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`Open ${title}'s cover full size`}
        onClick={() => setOpen(true)}
      >
        <img className="size-full object-cover" src={coverUrl} alt="" />
      </button>
      {open ? (
        <Dialog open onOpenChange={setOpen}>
          <DialogContent
            overlayClassName="bg-black/90"
            className="grid h-dvh w-dvw max-w-none cursor-zoom-out place-items-center rounded-none border-0 bg-transparent p-[max(1rem,env(safe-area-inset-top))_max(1rem,env(safe-area-inset-right))_max(1rem,env(safe-area-inset-bottom))_max(1rem,env(safe-area-inset-left))] shadow-none max-h-none"
            aria-describedby={undefined}
            onClick={() => setOpen(false)}
          >
            <DialogTitle className="sr-only">{`${title} cover`}</DialogTitle>
            <img
              className="max-h-full max-w-full rounded-[10px] object-contain"
              src={fullCoverUrl || coverUrl}
              alt={`${title} cover`}
            />
            <Button
              variant="ghost"
              size="icon"
              className="absolute top-[max(0.75rem,env(safe-area-inset-top))] right-[max(0.75rem,env(safe-area-inset-right))] bg-black/50 text-white [font-size:inherit] hover:bg-black/70 hover:text-white"
              type="button"
              aria-label="Close"
              onClick={() => setOpen(false)}
            >
              ✕
            </Button>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  )
}
