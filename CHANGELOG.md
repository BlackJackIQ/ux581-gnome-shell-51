# Changelog

All notable changes to `ux581-gnome-shell-51` are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [51.2] - 2026-12-21

### Added
- 7 modular GNOME Shell 51 Wayland ESM extensions (`ux581-cpu@local`, `ux581-gpu@local`, `ux581-audio@local`, `ux581-screens@local`, `ux581-shell-polish@local`, `ux581-system@local`, `ux581-updater@local`).
- 4-stage transparent PipeWire LV2 speaker DSP chain (`pipewire/60-ux581-speaker-eq.conf`) for UX581GV Harman Kardon speakers.
- GitHub Actions CI running SpiderMonkey `gjs` ESM `Reflect.parse()` syntax validation across all extension JS files, `metadata.json` schema verification, and `bash -n install.sh`.
