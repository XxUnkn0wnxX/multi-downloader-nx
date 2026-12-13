# ✨ Quality-of-life improvements

[🏠 README](README.md) · [🚀 Getting started](GET-STARTED.md) · [CLI reference](ARGUMENTS.md)

See how AniDL chooses tracks and why a download might stop. For changes by version, see the [changelog](CHANGELOG.md).

## How AniDL chooses Crunchyroll video quality

AniDL looks for one video that fits all your dubs. A lower-bitrate video can win if it matches more of them. Here’s how the shared DASH quality list works in regular streaming.

1. **Choose the audio.** `--dubLang jpn,eng` requires Japanese and English in that order. `--allDubs` takes the dubs available for each episode.
2. **Find video sources.** AniDL checks Current and available Legacy video for those dubs. `--qall deu` adds German video candidates. Bare `--qall` includes all video languages. Neither adds audio.
3. **Read the timing result.** `2/3` means one video matches two of three dubs. AniDL compares it with each dub’s Current video timeline. Start, end, duration and accumulated frame-rate drift must each be within 1.4 frames. Unknown timing counts as unverified. Even a full match cannot guarantee lip sync.
4. **Choose a quality.** With `-q 0`, a full match wins. Ties go to higher resolution, then higher advertised bitrate. A positive number selects that row in the active list, even if the compact view hides nearby rows.

| If no video fits every dub | What AniDL does |
| --- | --- |
| `--dubLang` | Stops and names the exceptions. Choose compatible dubs or accept the risk of drift with `--bypasssync`. |
| `--allDubs -q 0` | Picks the video matching the most dubs. If none fits even two, it picks by quality alone. It keeps all audio and warns about each exception. |
| `--allDubs -q 5` | Uses row 5 from the full usable list and reports its own match count, even if another row matches more dubs. |

5. **Confirm the selection.** If a numbered row disappears when AniDL checks the fresh manifest, one eligible row at the same height can replace it, even for a single dub. An invalid number, no replacement or a second loss stops the download.
6. **Keep the selected video.** Retries and resume stay on that video. If later timing checks fail, explicit dubs still require a match by default. `--allDubs` updates the count and warns about drift.
7. **Collect the tracks.** The requested dubs still supply audio, subtitles, Signs and captions when another language supplies the video. Your filters still apply.
8. **Finish the episode.** AniDL verifies the tracks, muxes them and records completion in the archive. A required track failure or failed mux blocks completion. See [track order](GET-STARTED.md#muxed-track-flags-and-order) and [keeping separate files](GET-STARTED.md#keeping-source-files-and-retrying-failures).

**HLS bandwidth.** AniDL prefers separate audio for other dubs. When a dub is available only inside another video, the `[HLS]` notice explains the extra download. Only its audio joins the selected video. Previews prefix the same notice with `[Dry-Run]`. See [HLS limits](fork-changes.md#dash-preference-and-hls-fallback) and [offline downloads](GET-STARTED.md#experimental-android-phone-downloads).

**Timing at mux.** `--bypasssync` skips selection timing checks. Separately, experimental `--syncTiming` uses the selected video as the duration reference for eligible combined inputs. FFmpeg and MKVmerge can shift audio and eligible subtitle cues earlier or later. Split DASH and mixed inputs with separate audio keep their original timing.

### Examples

Replace `SEASON_ID` with your season ID. The first command in each pair is an optional preview. The second runs the download.

<details>
<summary>Why a 2/3 match stops one request and continues another</summary>

Suppose the episode has English, Japanese and French audio. The best video matches English and French. With `--dubLang eng,jpn,fra -q 0`, AniDL identifies Japanese as the exception and stops. With `--allDubs -q 0`, it keeps all three tracks and warns that Japanese may drift.

```sh
./aniDL --service crunchy -s SEASON_ID -e 1 --allDubs -q 0 --dry-run
./aniDL --service crunchy -s SEASON_ID -e 1 --allDubs -q 0
```

</details>

<details>
<summary>What happens when row 5 disappears</summary>

Row numbers depend on the episode and language scope. Suppose row 5 is 720p. If it disappears before transfer, another eligible 720p row can replace it once. The list marks the original row `Discarded` and the replacement `Re-selected`, keeping their numbers. If only 1080p and 480p remain, AniDL stops.

```sh
./aniDL --service crunchy -s SEASON_ID -e 1 --dubLang eng,jpn -q 5 --dry-run
./aniDL --service crunchy -s SEASON_ID -e 1 --dubLang eng,jpn -q 5
```

</details>
