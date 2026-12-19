# Development

## Running from source

```
pnpm install
pnpm start
```

`pnpm start` builds the front end on the first run, then prints the URL (default `http://127.0.0.1:4477`). Set `PORT` to change the port. If the port is taken, the process exits with a message.

`scripts/oss-gate.sh` runs the release gate.

## Fixture mode

```
pnpm start --fixtures        # or NOD_FIXTURES=1
```

Fixture mode serves synthetic data, makes no GitHub calls, and turns every action (review, merge, viewed) into a logged no-op. It logs each call it would make (`[fixtures] would call InboxSync:full`, `Detail`, `Diff`).

- For the PR views, add `?state=<empty|loading|error|ratelimit|allviewed|interdiff|error422|ci-live|long-rows|sync-stale|sync-low|detail-slow>` to the URL. `long-rows` adds two PRs with long titles and a long repo name to Needs my review. `sync-stale` dates the last sync 47 minutes back and `sync-low` leaves 312 of 5,000 API points, so the phone ··· menu shows each problem. `detail-slow` holds every PR detail and diff for a minute, so the first-open skeleton shows.
- For the Issues view, use `?state=issues-empty|issues-loading|issues-error|issues-bulk|issues-new|issues-close|issues-labels|issues-sub-create|issues-sub-add|issues-sub-remove`.
- acme-banner #12 is a parent with five children (open, completed and not planned, one in acme-api). #17 is one of its children. acme-banner #23 has long titles and a parent. acme-api #412 has no sub-issues.
- `?open=issue/acme-banner/17` opens one issue directly.
- Add `?view=issues` to open the Issues view. Add `?theme=light` (or `dark`) to force a theme.
- `?state=ci-live` makes acme-web #1343's checks run to completion over about 30 s.
- On acme-co/orders-api #365, `?state=findings-nobot` hides the bot actions and `?state=findings-failed` makes Hand to bot fail. The fixture Orca lists bots `Fixer`, `Keeper`, `Scout` (paused) and `Lint` on a paired computer; Nod lists only bots on this computer, so `Lint` is not offered. `NOD_FIXTURE_BOTS=down` makes the bot list and handoffs fail as if Orca were not running, and `NOD_FIXTURE_BOTS=refuse` lists the bots but refuses every handoff.
- acme-co/orders-api #372 is your own PR that passes the Merge (bypass) gate; #373 hides it with a failing check and #374 with no ruleset bypass. `?state=bypass-fail` makes the merge fail like GitHub's 405, and `?state=bypass-slow` holds it busy for a minute.
- Issue writes in fixture mode log what they would do and change an in-memory copy only.

- Connections (`GET /api/connections`, the top bar chip and the phone sheet) answer from fixtures too. `?state=conn-local|conn-off|conn-warn|conn-broken|conn-nodevices|conn-noorca|conn-many` picks a state, and `conn-checking` holds the answer for two minutes so the first-load state shows. Anything else is the all-good service.

Orca and Helper fixtures are described in [Orca](orca.md) and [Issues](issues.md).

## Scripts

```
pnpm typecheck
pnpm test
pnpm build
pnpm android:build
pnpm android:install
```

Release gate: `scripts/oss-gate.sh` runs the secrets scan, the private-name scrub, typecheck, tests and build.
