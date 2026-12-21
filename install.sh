#!/usr/bin/env bash
set -euo pipefail

DEST="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions"
PW_DEST="${XDG_CONFIG_HOME:-$HOME/.config}/pipewire/pipewire.conf.d"
mkdir -p "$DEST" "$PW_DEST"

for d in extensions/ux581-*@local; do
  name="$(basename "$d")"
  rm -rf "$DEST/$name"
  cp -r "$d" "$DEST/$name"
  if [[ -d "$DEST/$name/schemas" ]]; then
    glib-compile-schemas "$DEST/$name/schemas"
  fi
  echo "Installed $name"
done

cp pipewire/60-ux581-speaker-eq.conf "$PW_DEST/60-ux581-speaker-eq.conf"
echo "Installed PipeWire LV2 DSP config to $PW_DEST/60-ux581-speaker-eq.conf"
echo "Restart your GNOME Wayland session and run: systemctl --user restart pipewire pipewire-pulse wireplumber"
