# Stretchly Customized: customization inventory

Updated: 2026-12-18. This file records the active feature contract for future edits and upstream updates. Source: [LysineAD/stretchly_customized](https://github.com/LysineAD/stretchly_customized), branch `trunk`. Upstream baseline: Stretchly **v1.22.1**.

## Current app and settings

- Source checkout: `D:\Projects\Stretchly_Customized_source`.
- Ready-to-run Windows folder: `D:\Projects\Stretchly_Customized`; launch `Stretchly Customized.exe`. Keep the entire folder together.
- The app keeps the Stretchly application identity and existing settings. Typical installed settings are `%APPDATA%\Stretchly\config.json`; portable profiles can use a local `Data` folder. Do not reset settings during an update.
- Custom feature labels added in this fork are English; other locales fall back to English for those labels. Existing translated advice remains available.
- The retained upstream Windows startup option (“Launch at login”) is separate from the new break auto-start waits.

## Features to preserve

| Feature | Current behavior |
| --- | --- |
| Extended breaks | An optional third break type replaces every configured number of Long breaks. Defaults: enabled, 10 minutes, every third Long break. Own duration, cadence, notification, strict mode and Postpone settings. |
| Extended integration | Integrated with scheduling, counts, status/tray messages, Skip to next Extended break, pause/reset, idle/DND/exclusions and shortcut settings. Reuses Long-break advice, appearance and sound settings. |
| Display choice | Window and Full screen retained; Compact is a third choice for all three break types. Existing settings are preserved; Compact defaults off. |
| Fixed Compact window | **860 × 720 logical pixels** (Windows can add a few pixels through native DPI rounding), centered on each selected monitor. Same size for Mini, Long and Extended; no content-driven or Start-driven resizing. Only physically smaller work areas clamp the size, keeping a 16-pixel edge margin. |
| Display readiness | Break windows remain hidden until Compact styling, input setup, fonts and an initial rendered frame are ready. Fixed-size Windows DPI correction runs while hidden. |
| Advice readability | Original advice fonts, line heights and paragraph spacing retained. The tip has the main full-width area, with an independent scroll region for longer advice. Controls and the four-row statistics table remain visible. |
| Click-through | One checkbox applies to Window, Full screen and Compact. Background clicks pass to the application below; visible Start/Postpone/Skip controls and advice links receive clicks. Defaults off. |
| Monitor mirroring | The existing one/all-monitor selection remains. Manual-start reminders and Compact advice are replicated across selected monitors; one Start action starts them all with the same timestamp. |
| Manual start | A small bubble appears at the top left of every screen 20 seconds before Mini, 1 minute before Long or 2 minutes before Extended. Click it or use **Start next break** to begin immediately. Starting from any screen clears all bubbles. The break itself still follows your display settings. The due time passes silently. Postponed breaks return the same way. |
| Shortcuts | The saved larger-break shortcut starts the next scheduled break, including Mini, even early. Ctrl+X retains its in-break actions. |
| Auto-start waits | Mini keeps its preparation and Postpone slider. Long postpones for 2, 4, 6 minutes and so on. Extended postpones for 4, 6, 8 minutes and so on. Only explicit tray jumps keep preparation waits. |
| Strict mode and tray | Strict mode hides on-window Skip. The tray retains intentional Skip, Pause, Reset breaks, Reset time debt, Preferences and Quit. Reset time debt stays available while paused. Settings limits postponements per Long or Extended break. |
| Preferences | Bounded, resizable window with scrolling, settings cards, and controls for the Mini preparation delay, larger-break postponement limit and separate shortcut. |
| Bubble sweep duration | A rounded light travels from right to left at the bubble’s height. The last 12% fades into the stationary bubble. Click the moving light or the bubble to start. Settings stores `bubbleSweepDuration` in milliseconds, default 600. The slider runs from Off to 3 seconds in 0.1-second steps. |
| Corner ripple | Every minute the bubble emits seven waves at 0.3-second intervals during a 2-second burst. Each expands to a 216-pixel radius and fades over 1.4 seconds. The last finishes at 3.2 seconds. The bubble uses the screen-saver window level and returns to the front on each resize without taking focus. Exclusive fullscreen can bypass desktop windows. |
| Notifications | The bubble replaces legacy notification switches and timers. Short intervals show it immediately. Active time past due is charged once on launch, excluding already charged postponements. |
| Idle controls | Configured break durations determine the natural-idle thresholds. Idle that began before a break window can fulfill the scheduled break; idle that starts after the window opens, including during its auto-start wait, cannot shorten it. An absence reaching the Extended threshold resets the full session after any running break finishes and preserves unpaid debt. Once any break finishes while the computer is inactive, the next countdown waits for activity, when natural-break monitoring is enabled. The OS idle counter supplies activity detection. |
| Statistics | Only Break time, Without delay %, Average stretch and Computer use are displayed, with Today and 7-day avg/day columns. Time totals are divided by seven; rates and stretch averages use their underlying seven-day samples. A small +N badge beside Postpone counts each press. Zero/one Postpone is normal; more, Skip or an early ending lower the one percentage. No lifetime, longest-stretch, type breakdown, current-work headline or planned-interval display. Only seven dates persist, in both main and backup files. See [STATISTICS.md](STATISTICS.md). |
| Break debt | Postponements, skips and resets add earned debt based on configured durations and intervals. Debt is allocated to three larger breaks, with a six-minute cap per break. Only actual assigned extra rest pays it; qualifying idle can pay only the immediate share. Tray **Reset time debt** clears outstanding debt and pending work charges without changing the schedule, settings or statistics; it remains available while paused. An already displayed or running break keeps its current duration; later breaks lose the old surcharge. See [STATISTICS.md](STATISTICS.md). |
| Other upstream options | Manual finish, clock, health mode, images, audio, idle/DND handling and advanced preferences are retained. These are upstream features; Extended adapts the relevant options to its third break type. |
| Branding/delivery | Windows executable/product name is Stretchly Customized. Builds are delivered locally; generated binaries, profiles and check artifacts are excluded from Git. |

One Postpone remains normal; the badge still shows +1. A second press shows +2 and makes the completed break delayed for the single percentage. Intentional Reset and Pause do not count as skipped outcomes. Scheduled breaks wait for manual initiation.

## Purpose and boundaries for future changes

- Derive the debt rate, idle thresholds and repayment weights from current schedule settings. Extra rest is not saved as a credit against future debt.
- Postpone charges active delay; Skip charges the earned part of the skipped break; Reset charges active work since the last completed larger break at the combined rate. Do not charge the same work twice.
- Allocate debt to the next three larger breaks, including a returning postponed break, in proportion to their base durations. Each added duration is capped at six minutes; unpaid shares and unallocated debt remain owed.
- Actual extra break time pays its assigned share. Idle must first meet the immediate break's base duration and can pay only that break's share. Interval and session resets never erase unpaid debt.
- Version 4 stores positive debt and assigned shares; existing positive version 3 debt and daily statistics migrate. The break window itself is not restored after restart.
- Preserve upstream behavior and existing settings when modifying custom features. Windows is the delivery target; other platforms and native multiple-monitor behavior need their own verification.

## History

The event-based debt model replaces the signed-balance model introduced in `9f4d8e5` and the earlier postponement-debt iterations. Earlier feature iterations remain in Git history and [CUSTOM_CODE_AUDIT.md](CUSTOM_CODE_AUDIT.md); treat those records as historical, not as the current contract.

## Iterations and obsolete behavior

The entries below describe past implementations; current behavior is defined above and in [STATISTICS.md](STATISTICS.md).

| Stage | Record |
| --- | --- |
| Skip-to / reset debt neutrality, 2026-11-14 | All four schedule-jump entry points (`skipToMicrobreak`, `skipToBreak`, `skipToExtendedBreak`, `resetBreaks`) used a bare `debt.replan()` that cleared the postponement and the three-break plan, so a Skip to the next Long/Extended break or Reset breaks zeroed Total time debt. They now call `BreakStatistics.abandon()` (roll back the abandoned window's rest credit) plus `replan({ preserveDelay: true })`. `replan()` now defaults to debt-preserving and `resolve()` only consumes a slot when the break served its share; an early Finish no longer wipes the plan. A second loss path was found and fixed in the same pass: retiring the whole postponement after the first of three repayment slots let the next forecast scale the remaining two slots to zero. `resolve()` now retires only the repaid share and freezes the postponement's accrual (persisted as `committed`) at the first served slot, so all three slots are served without charging later work twice. Regressions in `test/skipDebtRegression.js` (four entry points x two scenarios), `test/breakDebt.js`, `scripts/check-break-average.mjs` (600 randomized days with random skip-to/reset/early-finish events plus a deterministic three-slot repayment) and `scripts/check-idle-breaks.mjs` (packaged assertions plus a static check that no bare `debt.replan()` remains in `main.js`). |
| Debt persistence and proportional repayment, 2026-11-14 | `BreakDebt.serialize()` stores the outstanding postponement and restores it at startup, so Total time debt no longer drops to zero after Quit/restart. `forecast()` no longer charges the whole postponement debt to the returning break: the earned amount is a floor for the total owed and is split over the next three larger breaks by their Long/Extended lengths (1:1:3 for 4/4/12). AFK-fulfilled breaks replan with `preserveDelay`, keeping unpaid rest. Regressions in `test/breakDebt.js`, `scripts/check-break-average.mjs` and `scripts/check-idle-breaks.mjs`. |
| Schedule-aligned debt rate, 2026-11-14 (`31423f2`) | `breakDebtRate()` now divides one Extended cycle of rest by that cycle's real active length instead of a fixed 120 minutes, so the ledger targets the ideal daily average rest for any Mini/Long/Extended settings, including days with skips and postpones. `scripts/check-break-average.mjs` became an enforcing gate (rate alignment, `R + B = r·W` conservation, ideal daily coverage) and `scripts/check-preparation-statistics.mjs` reconnects to recreated break renderers and uses a schedule longer than the 20-second auto-start wait instead of reporting a spurious timeout. |
| Skip debt neutrality and AFK return fix, 2026-11-14 (`2443ecb`) | Tray Skip no longer credits rest or clears the postponement/plan; `BreakStatistics.skip()` rolls the ledger back to the break's start checkpoint. Idle that outlasts a running larger break fulfills it and restarts the full Mini interval on return; a spurious `idlePeriodFinished` from an OS idle-counter reset is suppressed. Regressions in `test/skipDebtRegression.js` and `test/afkReturnRegression.js`. |
| Minimal break window and recurring auto-start, 2026-10-20 | Removes the large status/header/footer and redundant metrics; restores auto-start after Postpone; limits history and backup to seven days. Supersedes the previous manual-only returns and lifetime retention. |
| Early preparation, two-stage idle and statistics, 2026-10-19 | Replaces the earlier idle modes and separate delay sliders; adds the first-preparation exception, manual-only returns after Postpone, and bounded local daily/weekly statistics. |
| Original Extended fork, 2026-07-06 | Commit `872a94b`: third break type and integration, based on `523649f`. Originally named stretchly_extended_breaks. |
| Upstream refresh / display customization, 2026-10-06 | Commit `971879f`: integrated upstream v1.22.1, Compact and all-size click-through, renamed Windows product. The GitHub fork was later renamed to stretchly_customized with history retained. |
| First manual-start version, 2026-10-07 | Commit `6ee3480`: Start button, mirrored waiting/countdown and a separate global Start shortcut. |
| Display readiness fix, 2026-10-07 | Wait for renderer presentation and native first-frame readiness before showing Mini, Long or Extended windows. Addresses an initialization race. |
| Partial idle reset and repeatable postponement, 2026-10-16 | Three idle modes, per-type delay sliders and unlimited postponements. Custom-code audit recorded in [CUSTOM_CODE_AUDIT.md](CUSTOM_CODE_AUDIT.md). |
| Configurable idle handling, 2026-10-13 | Adds the threshold slider and reset/preserve option using the existing monitoring toggle. Preserved countdowns include the qualifying idle period and survive notification transitions. Extended-cycle progress remains intact in pause mode. |
| Usability revision, 2026-10-07 | Replaces variable Compact sizing with fixed bounds; replaces separate Start shortcut with the existing break shortcut; adds three auto-start sliders, accessible strict tray actions, scrolling/cards and this inventory/update guide. |

The full per-file work record for both 2026-11-14 commits is in [CUSTOM_CODE_AUDIT.md](CUSTOM_CODE_AUDIT.md).

Old `startBreakShortcut` settings are ignored; no separate Start shortcut is registered. Old `showTrayMenuInStrictMode` is ignored because the tray is always available. Old `naturalBreaksIdleMode` and `naturalBreaksResetOnIdle` settings are also ignored. Old saved keys may remain in profiles without affecting behavior. Do not reintroduce either old behavior when merging upstream.

## Where future edits belong

| Area | Files |
| --- | --- |
| Scheduling / third break type | `app/breaksPlanner.js`, `app/utils/scheduler.js`, `app/main.js`, `app/utils/statusMessages.js` |
| Idle handling / cycle recovery | `app/utils/naturalBreaksManager.js`, `scheduler.js`, `app/breaksPlanner.js`, `statusMessages.js`; regressions in `test/idleBreaks.js`, `test/afkReturnRegression.js` and `scripts/check-idle-breaks.mjs` |
| Display / mouse routing | `app/utils/breakDisplaySettings.js`, `breakWindowPresentation.js`, `breakPresentation.js`, `app/css/break.css` |
| Waiting / auto-start / shared key | `app/utils/breakStartController.js`, `breakStartControl.js`, `breakActionShortcut.js`, both break renderers, `app/main.js` |
| Preferences / defaults / labels | `app/preferences.html`, `preferences-renderer.js`, `css/preferences.css`, `utils/defaultSettings.js`, `locales/en.json` |
| Statistics | `app/utils/breakStatistics.js`, `breakStatisticsView.js`, `statisticsFile.js`, [definitions](STATISTICS.md) |
| Break debt / average rest | `app/utils/breakDebt.js` (rate), `app/utils/debtSession.js`, `app/utils/debtAllocation.js`, `app/main.js` (`updateBreakDebtForecast`), `app/utils/breakStatistics.js`, `scripts/check-break-average.mjs`, `test/breakDebt.js`, [definitions](STATISTICS.md) |
| Evidence / rebuilding | Regression tests under `test/`; Windows check scripts under `scripts/`; [update guide](UPDATING.md) |

Keep this inventory concise and update it whenever a customization changes. Exact build/test reports stay in the checkout's ignored `.scratch/` folder.
