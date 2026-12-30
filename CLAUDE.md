## Conventions

- PR titles are conventional commits with a gitmoji shortcode (`feat: :sparkles: …`, `fix: :bug: …`, `chore: :wrench: …`). PRs are squash-merged, so the title becomes the commit the deploy reads to choose the next version and write the Release notes (ADR 0004). See the README's "CI, deploys and releases".
- `pnpm check` and `pnpm test` touch nothing live. `pnpm episodes` is the real checker: it sends Discord alerts and writes `state.json`. Never run it, and never dispatch `check-episodes.yml`.
- `state.json` belongs to the checker and the admin (ADR 0001); `shows.json` is admin data; `platforms.json` is the checker's alone (ADR 0006). Don't edit or commit any of them by hand.
- Admin UI uses shadcn/ui on Tailwind v4 (preflight on): primitives in `admin/components/ui`, styled with Tailwind classes. `admin/app/styles.css` is the one stylesheet: the tokens (`--bg`, `--panel`, `--accent`, …), their shadcn mappings, the `page-column` utility and a few element rules. Style new UI with classes, not new CSS there.
- Check UI changes at phone (375px), tablet (820px) and desktop (1280px) widths. Below 900px is "phone or tablet" (the floating tab bar, drawers).
- The Node version lives only in `.node-version` at the repo root. vite-plus reads it in the root and in `admin/`, and the workflows read it with `node-version-file`. To bump Node, change that file and nothing else. Keep it an exact version: a range resolves to the newest match at run time.

## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues for n9d0g/anime-ep-checker, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the default label names: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Testing

Before adding or changing a test, read `docs/agents/testing.md` (pure modules with faked `fetch` and clock; one test per rule).

### Monthly check

Renovate (`renovate.json`, extending `github>n9d0g/baseline`) opens dependency PRs on the 1st; nothing auto-merges. The monthly run reviews and merges them, then works through the repo's checklist in `docs/agents/monthly-check.md`. The repo follows [n9d0g/baseline](https://github.com/n9d0g/baseline)'s `baseline.md`.
