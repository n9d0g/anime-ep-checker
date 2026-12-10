# The admin lives at anime.njil.dev; the old domain only redirects

The admin moves from its own domain, `anime-ep-checker.dev`, to a subdomain of njil.dev, another project of the same owner, so one personal domain holds both. Only the host changes. The app keeps its name, repo and Worker, and shares no code, sign-in or deploy with njil.dev. `anime-ep-checker.dev` becomes a permanent, path-preserving redirect to the new address, set as a Cloudflare redirect rule on that zone, not in the Worker.

## Considered Options

- **Keep both addresses serving the app**: rejected because each would have its own installed app, push subscriptions and sign-in cookie, and MAL takes only one redirect URL.
- **Drop the old domain**: rejected because past Discord alerts link to `anime-ep-checker.dev/on-hold#…`, and a redirect keeps those links working.

## Consequences

Installed apps, push subscriptions and the sign-in cookie belong to an origin, so none of them move. Each device installs again from anime.njil.dev and allows notifications. Uninstalling the old app makes its subscription fail, and the Worker then deletes it. The move happens in two steps, serving both addresses first, so MAL sign-in and push keep working during the switch. The old domain is kept at least until its next renewal, and the monthly check confirms the redirect still works.
