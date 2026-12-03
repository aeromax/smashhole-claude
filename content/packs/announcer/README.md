# Announcer clips

Drop your own recordings in `announcer/<cue>/*.ogg` (`.mp3` and `.wav` work too), where `<cue>` is one of the names in
`content/packs/announcer.json` (`round_start`, `first_blood`, `wreck`, `double_wreck`, `flag_taken`, `flag_stolen`,
`bomb_passed`, `bomb_boom`, `big_air`, `rollover`, `suicide`, `taxi_eject`, `infected`, `last_survivor`, `round_end`,
`winner`, `loser`). The server lists the folder on every `/api/announcer` request, so a new clip shows up for the next
player who loads the game: no restart and no code change.

A cue with no clips shows the matching line from `announcer.json` as a caption over a short stinger sound. A cue with clips
plays a random clip, never the same one twice in a row; the caption shows either way.
