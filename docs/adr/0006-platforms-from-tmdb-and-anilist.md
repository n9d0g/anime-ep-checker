# Platforms come from TMDB for Canada, with AniList's links

The admin shows which platforms carry each show in Canada. TMDB's watch providers (JustWatch data) decide which platforms those are, because they're the only source we found that answers per country. TMDB has no links to the show itself and can't look up a MAL ID, so two more sources fill in: the community-kept [Fribb/anime-lists](https://github.com/Fribb/anime-lists) maps MAL IDs to TMDB titles and seasons, and AniList supplies the links. A show the list can't match uses AniList's platforms instead.

The checker looks platforms up daily for new shows and weekly for the rest, and saves them to `platforms.json`, which the admin only reads. This keeps the TMDB token out of the browser and the 7.6 MB matching list out of the Worker.

## Considered options

- **AniList alone:** no key and already used for artwork, but it mixes countries together. In a 34-show test in December 2026, it listed at least one platform that TMDB doesn't show in Canada for 15 of them.
- **Lookups from the admin:** a new show would get its platforms at once, but each lookup would need the matching list, and AniList refuses requests from the Worker.

## Consequences

- A new show can wait up to a day for its platforms.
- TMDB requires crediting JustWatch wherever platforms are shown.
- TMDB sometimes has no separate season, or nothing for it, so the whole series' platforms stand in and can include one that carries only other seasons.
- An Amazon add-on channel (Crunchyroll, HIDIVE) counts as the service itself, so a show carried only on the add-on looks like it's on the service.
