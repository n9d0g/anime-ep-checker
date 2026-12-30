import { SheetSection } from '@/app/components/Sheet'
import {
  listPlatforms,
  PLATFORM_LABELS,
  type ShowProviderLink,
} from '@/lib/platforms'
import type { Platform, ShowPlatforms } from '@shared/platforms'
import { FieldDescription } from '@/components/ui/field'
import { Button } from '@/components/ui/button'
import { cn } from '@/components/ui/utils'

// Each platform's app icon, from TMDB's list of watch providers.
const LOGO_PATHS: Record<Platform, string> = {
  crunchyroll: '/9TI3yfZq3DrTtLFKD7nNULgOLCf.png',
  netflix: '/gkBLKY6aHLKHmlyUlZW21l6hW4X.png',
  disney: '/iLCmLLMD70OxdD9URgc9pHUpwV.png',
  prime: '/hZcSuXWwGHuXFqlxbDa4Vg4ry3S.png',
  hidive: '/tXGw7tENMMUV7zqLSVhPUOKgazh.png',
}

export function PlatformLogo({
  platform,
  className,
  decorative = false,
}: {
  platform: Platform
  className?: string
  /** The platform's name is already next to it. */
  decorative?: boolean
}) {
  const label = PLATFORM_LABELS[platform]
  return (
    <img
      src={`https://image.tmdb.org/t/p/w92${LOGO_PATHS[platform]}`}
      alt={decorative ? '' : label}
      title={decorative ? undefined : label}
      className={cn('size-4 shrink-0 rounded-[4px]', className)}
    />
  )
}

/** A row's platforms: small logos, not links. */
export function PlatformMarks({ platforms }: { platforms: Platform[] }) {
  return (
    <span className="flex shrink-0 items-center gap-1">
      {platforms.map((platform) => (
        <PlatformLogo key={platform} platform={platform} />
      ))}
    </span>
  )
}

// Where a show can be watched, in its sheet: a button per platform. JustWatch
// must be credited wherever TMDB's platforms are shown (ADR 0006).
export function PlatformsSection({
  found,
  loaded,
  own = null,
}: {
  /** What the checker found; null when it hasn't looked this show up. */
  found: ShowPlatforms | null
  /** False until the platforms load, or when they can't. */
  loaded: boolean
  own?: ShowProviderLink | null
}) {
  const choices = listPlatforms(found, own)
  if (!loaded && choices.length === 0) {
    return null
  }
  return (
    <SheetSection title="Platforms">
      {choices.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {choices.map(({ platform, url }) => {
            const content = (
              <>
                <PlatformLogo platform={platform} decorative />
                {PLATFORM_LABELS[platform]}
              </>
            )
            return url ? (
              <Button key={platform} asChild variant="outline" size="sm">
                <a href={url} target="_blank" rel="noopener noreferrer">
                  {content}
                </a>
              </Button>
            ) : (
              <span
                key={platform}
                className="inline-flex items-center gap-2 px-2 text-[0.8rem] text-(--text-secondary)"
              >
                {content}
              </span>
            )
          })}
        </div>
      ) : null}
      {loaded && !found ? (
        <FieldDescription>
          Not looked up yet. New shows are checked once a day.
        </FieldDescription>
      ) : choices.length === 0 ? (
        <FieldDescription>No known platforms in Canada.</FieldDescription>
      ) : null}
      {found?.tmdbUrl ? (
        <FieldDescription>
          Availability in Canada from{' '}
          <a href={found.tmdbUrl} target="_blank" rel="noopener noreferrer">
            JustWatch
          </a>
          , via TMDB.
        </FieldDescription>
      ) : null}
    </SheetSection>
  )
}
