# Changelog

All notable changes to `ux581-gnome-shell-51` are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [Unreleased] - 2026-12-24

### Changed
- `ux581-updater`: its own line-style icon, matching the other notifications; package lists are separated by commas because the banner drops line breaks.

### Fixed
- `ux581-updater`: a run that installed the packages but failed a later step says so instead of reporting a failed update.
- `ux581-audio`: DSP bypass caused by headphones is lifted after the lock screen; a periodic refresh no longer overwrites values being edited in preferences.
- `ux581-gpu`: preferences say so when the driver does not support the power limit.
- `ux581-screens`: windows leaving maximized or fullscreen state keep their real size when moved between displays; swapping is disabled on the lock screen.
- `ux581-updater`: the worker runs in its own background scope and an interrupted run is not shown as a failed update.

## [51.2] - 2026-12-21

### Added
- 7 modular GNOME Shell 51 Wayland ESM extensions (`ux581-cpu@local`, `ux581-gpu@local`, `ux581-audio@local`, `ux581-screens@local`, `ux581-shell-polish@local`, `ux581-system@local`, `ux581-updater@local`).
- 4-stage transparent PipeWire LV2 speaker DSP chain (`pipewire/60-ux581-speaker-eq.conf`) for UX581GV Harman Kardon speakers.
- GitHub Actions CI running SpiderMonkey `gjs` ESM `Reflect.parse()` syntax validation across all extension JS files, `metadata.json` schema verification, and `bash -n install.sh`.
