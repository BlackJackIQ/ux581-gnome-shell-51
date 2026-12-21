# ux581-gnome-shell-51

[![CI](https://github.com/BlackJackIQ/ux581-gnome-shell-51/actions/workflows/ci.yml/badge.svg)](https://github.com/BlackJackIQ/ux581-gnome-shell-51/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/BlackJackIQ/ux581-gnome-shell-51)](https://github.com/BlackJackIQ/ux581-gnome-shell-51/releases)
[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue.svg)](LICENSE)

Seven modular **GNOME Shell 51 (Wayland, strict ESM)** extensions and a 4-stage transparent **PipeWire LV2 speaker DSP chain** built for **ASUS ZenBook Pro Duo UX581GV**. See [CHANGELOG.md](CHANGELOG.md) for release history.

## Extensions (`extensions/`)

All extensions target GNOME Shell 51+ (ESM modules, zero legacy `imports.` fallback, validated with SpiderMonkey `gjs Reflect.parse({target: "module"})`):

- **`ux581-cpu@local`** — Live CPU telemetry, power profile, RAPL PL1/PL2, HWP Dynamic Boost, undervolt readout, and dual-fan control via `ux581-sys-ctl`.
- **`ux581-gpu@local`** — Intel UHD 630 + NVIDIA RTX 2060 telemetry (`pstate`, power, clocks, VRAM), OC profile toggle, and DLSS preset selector.
- **`ux581-audio@local`** — Speaker LV2 DSP toggle, port-aware auto-bypass on 3.5 mm headphones (preserving manual bypass state across lock/unlock and Bluetooth), and live EQ/limiter controls.
- **`ux581-screens@local`** — Dual-4K display (`eDP-1` OLED + `DP-2` ScreenPad Plus) quick toggle, brightness sync, and window-swap integration.
- **`ux581-shell-polish@local`** — Clean Wayland top-bar/UX refinements for GNOME 51.
- **`ux581-system@local`** — Quick access to Quad9 DoT, THP, journal cleanup, and system health diagnostics.
- **`ux581-updater@local`** — Background Arch/AUR/native-package update indicator integrated with `ux581-auto-update`.

## PipeWire Speaker DSP (`pipewire/60-ux581-speaker-eq.conf`)

4-stage transparent LV2 filter chain tuned for the UX581GV Harman Kardon chassis speakers (`lsp-plugins-lv2`):

1. High-pass filter + subtle low-end warmth shaping
2. Vocal presence & sibilance control (de-esser)
3. Controlled stereo width enhancement
4. Peak-safe transparent limiter (0 XRUNs, `resample.quality = 10`)

## Installation

```bash
./install.sh
```

Then log out and back in (Wayland) and enable desired extensions via `gnome-extensions enable <uuid>`.

## Related Repositories

- [`BlackJackIQ/ux581-rs`](https://github.com/BlackJackIQ/ux581-rs) — Rust backend (`ux581-sys-ctl`, `ux581-audio-dsp`, `ux581-auto-update`, `ux581-health`) powering these extensions.
- [`BlackJackIQ/ux581-linux-stack`](https://github.com/BlackJackIQ/ux581-linux-stack) — Custom Linux 7.4+ kernel, trimmed native `systemd 262.3`, and PGO+BOLT userspace stack.

## License

GPL-3.0-or-later — see [LICENSE](LICENSE).
