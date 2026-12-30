'use client'

import { PlatformLogo } from '@/app/components/Platforms'
import { PLATFORM_LABELS } from '@/lib/platforms'
import type { Platform } from '@shared/platforms'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

/**
 * All, or one platform. A phone has room for the logos only; with names, each
 * button is as wide as its name needs.
 */
export function PlatformFilter({
  value,
  platforms,
  onChange,
}: {
  value: Platform | null
  platforms: Platform[]
  onChange: (platform: Platform | null) => void
}) {
  return (
    <ToggleGroup
      type="single"
      value={value ?? 'all'}
      onValueChange={(next) => {
        // Radix clears the value when the chosen button is pressed again.
        onChange(next && next !== 'all' ? (next as Platform) : null)
      }}
      aria-label="Filter by platform"
    >
      <ToggleGroupItem value="all">All</ToggleGroupItem>
      {platforms.map((platform) => (
        <ToggleGroupItem
          key={platform}
          value={platform}
          aria-label={PLATFORM_LABELS[platform]}
          title={PLATFORM_LABELS[platform]}
          className="px-2 whitespace-nowrap min-[700px]:flex-auto"
        >
          <PlatformLogo platform={platform} decorative />
          <span className="hidden min-[700px]:inline">
            {PLATFORM_LABELS[platform]}
          </span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
