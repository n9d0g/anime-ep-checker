# Anime Episode Checker

Watches streaming providers for newly released anime episodes on a weekly schedule and alerts Discord when one drops.

## Language

### Lists

**Watching**:
The shows the checker is tracking: each one is checked for its next drop and alerts Discord when it lands.
_Avoid_: Tracked shows

**On hold**:
Shows taken out of Watching for now. They aren't checked for drops and send no drop alerts until they're restored to Watching; only those awaiting return are checked, and only for a return announcement.
_Avoid_: Paused, tracked

**Awaiting return**:
An On hold show whose broadcast itself is suspended (not one you simply paused), checked for news of when it comes back. You mark it by hand.
_Avoid_: Hiatus, on break

**Plan to watch**:
Shows on MyAnimeList's plan-to-watch list, not yet started.
_Avoid_: PTW (in prose), backlog

**Premiere date**:
When a Plan to watch show is expected to start airing. It may be an exact day, only a month, or only a year, and becomes more precise as MyAnimeList learns more. A vague premiere date is treated as falling at the end of its month or year.
_Avoid_: Start date, air date

**Watched**:
Shows completed on MyAnimeList, with their scores.
_Avoid_: Completed, finished

**Started**:
The day you began watching a show: the day its first episode was logged as watched on MyAnimeList. Unrelated to its premiere date.
_Avoid_: Start date

**Move**:
Taking a show from one list to another, with MyAnimeList kept in step. One of: put on hold, restore, start watching, finish.
_Avoid_: Transition, list change

**Put on hold**:
The move from Watching to On hold.

**Restore**:
The move from On hold back to Watching. The show picks up where it left off: an episode already alerted isn't alerted again, and if several dropped while it was on hold, only the latest is.
_Avoid_: Resume, unpause

**Start watching**:
The move from Plan to watch to Watching.

**Finish**:
The move from Watching to Watched, with a score.
_Avoid_: Complete (except as MyAnimeList's own status name)

### Streaming

**Provider**:
The one streaming service the checker watches for a show's drops. You choose it by hand.
_Avoid_: Platform (that's any service carrying the show)

**Platform**:
A streaming service whose subscription includes a show in Canada, whether or not the checker watches it there. Renting or buying doesn't count. A show can have several, or none known; a show's provider is always one of its platforms.
_Avoid_: Provider, streaming service, streamer

### Schedule

**Drop**:
The moment a new episode becomes available on its provider.
_Avoid_: Release, air

**Next drop**:
The next episode expected for a show, together with the time it is expected to drop.
_Avoid_: Next episode, upcoming episode

**Episode code**:
The short label for one episode of a show: its season, its part when the show names one, and its episode, as in s3e8 or s2p1e3. A show whose title names no season is season 1.
_Avoid_: Episode number (for the combined label), SxxExx

**Drop window**:
The span around a next drop when the show is actively checked: from 5 minutes before the expected time to 90 minutes after.
_Avoid_: Check window, needs check

**Late slot**:
A check opportunity, every 30 minutes, after the drop window has closed and the expected episode still hasn't appeared.
_Avoid_: Late poll

**Premiere batch**:
The episodes that drop together on a show's first day; every episode after it drops one week apart.

**Break**:
A pause between two episodes that shifts every later drop by its length in weeks; earlier drops stay put. Entered by hand in the schedule, or seen as a gap in AniList's airing schedule; when both mark the same pause, it counts once, for the longer of the two.
_Avoid_: Delay, hiatus

**Announced break**:
A break that a show's official sources have announced but that hasn't been confirmed yet. Confirming it makes it a break; dismissing it discards it. It may not have a new date yet.
_Avoid_: Delay, postponement

**Provider lag**:
When an episode has broadcast in Japan but its provider hasn't made it available yet. Unlike a break, it doesn't shift later drops.
_Avoid_: Delay, late release

### Checking

**Alert**:
A Discord message the checker sends about something that happened: a drop, an episode still waiting, an announced break, a karma ranking and so on. With Discord not set up, an alert is skipped and counts as sent, so it never goes out later.
_Avoid_: Notification

**Episode snapshot**:
What a provider reports as a show's latest available episode at one moment.
_Avoid_: Latest episode, provider episode

**Behind**:
A Watching show whose watched progress on MyAnimeList is short of its latest episode snapshot.
_Avoid_: Unwatched, not caught up

**App badge**:
The number on the admin app's Home Screen icon: how many Watching shows are behind.
_Avoid_: Badge (alone; the episode count chip on a show row is also called a badge), unread count

**Baseline**:
The first episode snapshot recorded for a show, taken without sending an alert.

**Still waiting**:
The one-time alert sent when an expected episode is 15 or more minutes past its drop.
_Avoid_: Late alert

**Announcement check**:
A read of a show's official news and Anime News Network for an announced break: in the day after each drop, the 3 days before the next drop, and while that drop is late.
_Avoid_: News check, delay check

**Return announcement**:
News that a show awaiting return is coming back, possibly with only a rough time ("July 2027") and later with an exact date. It alerts once per new date and changes nothing until you restore the show to Watching.
_Avoid_: Return date (unless the date is exact), resume notice

### Rankings

**Ranking post**:
A weekly anime popularity ranking published by a source you follow: Anime Corner's Top 10 Anime of the Week, or Abysswatcherbel's karma ranking on r/anime.
_Avoid_: Site post, Reddit post, user feed post

**Ranking chart**:
The image in a ranking post that shows the ranking itself.
_Avoid_: Ranking image, cover, thumbnail

**Karma ranking**:
The week's r/anime episode discussions ranked by their karma, as tracked by AnimeKarmaList. Not Abysswatcherbel's ranking post, which reads karma at a fixed point after each thread opens.
_Avoid_: Karma chart, Reddit ranking

### Admin

**Account menu**:
The admin's menu behind the avatar: MAL setup, the App badge, Log out and the running version. A dropdown on a computer; a full-height drawer on a phone or tablet.
_Avoid_: User dropdown, profile menu

**Header**:
The bar at the top of every signed-in admin page: the app's name, search and the Account menu, with the list tabs on a computer. Shown on Release notes and MAL setup too.
_Avoid_: Top bar, nav bar

### Releases

**Release**:
A new version of the app going live, numbered (e.g. v0.2.0). One version covers the checker and the admin. A merged `feat` or `fix` PR makes one; a `chore` or `docs` PR doesn't (ADR 0004).
_Avoid_: Update, changelog, deploy (a deploy can go live without a new version)

**Release notes**:
What a Release says is New and Fixed, read in the admin from the Account menu's version. Each line is a merged PR's title in plain words.
_Avoid_: Changelog, what's new
