# Milestone 10: what a human still has to check

Automated: `pnpm lint`, `pnpm test` (includes a 40 s, 8-client soak with a socket cut and a redeploy), `pnpm e2e` (includes settings, F3, a dropped connection and a full server restart with two browsers), `pnpm soak 60` (the long server soak).
None of those can see a real GPU, a real network, or a real hour. These need people.

## Before the session (10 minutes, one person)

1. In Coolify set `SERVER_PASSWORD`, `ADMIN_PASSWORD` (12+ chars), `CARS_DIR=/data/cars` (volume mounted there), `LIVEKIT_*`. After deploy, the logs should show **no** `[env]` warnings.
2. `curl https://smashhole.morker.dev/healthz` returns `{"ok":true,...}`.
3. Run the long soak once on any machine: `pnpm soak 60`. Last lines must be `SOAK OK`. (It tests the server, not browsers.)

## Performance on the reference PC (RTX 3060 class), 8 players, High preset

Press **F3** in game. A line turns red with a mark when it breaks the spec's budget. Look during a busy Wreck the World or Derby with all 8 in:

| Budget | Where to read it |
| --- | --- |
| ≥ 60 fps avg, ≥ 50 1% low | `fps` line |
| physics ≤ 4 ms | `physics` |
| draw calls ≤ 400 | `draws` |
| dynamic bodies ≤ 300 | `bodies` |
| particles ≤ 20,000 | `particles` |
| net ≤ 40 KB/s up, ≤ 250 KB/s down | `net up`, `net down` |

Not measurable by script: first load ≤ 15 MB (the built client is 6.7 MB on disk), map + 8 cars ≤ 120 MB (browser devtools, Network tab).

## The hour itself

- 8 real people, one hour, mixed modes. Watch for: a tab that slows over time (browser memory: Chrome Task Manager), voice dropping, anyone stuck on "reconnecting", wrong scores after a reconnect.
- Pull the plug test: one player toggles Wi-Fi off for 10 s and back on. They should keep their car and score.
- Redeploy test: push a trivial commit mid-session. Everyone sees "Server restarting…", then lands in the same room code, lobby state (scores reset). The first to arrive is host.
- First launch on a weak machine: the benchmark should settle on a lower preset by itself within ~10 s; Settings → Graphics lets them override.

## Known limits (not bugs)

- A redeploy ends the match; rooms are in memory.
- A dropped host keeps host for up to 30 s (the seat is held), so Start is theirs until then.
- Safari is best-effort; the soak and e2e run Chromium only.
