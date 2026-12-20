# SoleraCapture

[![GNOME Shell](https://img.shields.io/badge/GNOME%20Shell-51%2B-4A86CF?logo=gnome&logoColor=white)](https://gitlab.gnome.org/GNOME/gnome-shell)
[![License: GPL-3.0-or-later](https://img.shields.io/badge/License-GPL--3.0--or--later-blue.svg)](LICENSE)
[![Solera Linux](https://img.shields.io/badge/Part%20of-Solera%20Linux-FF8C00)](https://soleralinux.org)

Native screenshot, annotation, OCR, scrolling-capture and screen-recording
suite for **Solera Linux** (GNOME Shell 51+, Wayland), inspired by
[HyprCapture](https://github.com/gfhdhytghd/HyprCapture).

Part of the **[Solera Linux](https://soleralinux.org)** project.

---

## Architecture

Dual-process design, 0 MB idle overhead:

1. **GNOME Shell extension** (`soleracapture@soleralinux.org`) — lives inside
   `gnome-shell`: panel indicator, global keybindings (replaces and restores
   GNOME's native `Print` shortcuts when enabled in the preferences; Solera Linux
   enables them by default), instant frozen-state capture, occluded
   window capture, interactive region/window selector with magnifier and
   color picker, and a D-Bus service used by the CLIs.
2. **On-demand GTK4/Libadwaita UI** (`soleracapture-ui`) — launched only when
   needed (thumbnail, editor, pin, OCR, stitcher) and exits on close, freeing
   all memory.
3. **CLI tools** (`soleracapture-shot`, `soleracapture-ocr`,
   `soleracapture-record`) for scripting and pipelines.

## Features

- Frozen-state capture (no flashing menus/animations in the shot)
- Capture of occluded/hidden windows
- Region selector with magnifier and color picker
- Floating macOS-style thumbnails with drag & drop
- Full annotation editor (shapes, arrows, text, blur/pixelate, watermarks)
- Interactive floating Pins, always-on-top
- Scrolling capture (stitching) for long pages
- Screen/window/region recording via PipeWire + GStreamer (MP4/WebM/MKV/GIF/WebP/APNG)
- Hybrid OCR: offline Tesseract or an external vision/OCR endpoint, with cache
- Screenshot export to PNG, HEIC and AVIF (SDR)
- English and Spanish interface (gettext)

## Requirements

- GNOME Shell 51+, GJS 1.90+, Wayland
- GTK4, Libadwaita, libsoup3, PipeWire, GStreamer (base/good/bad/ugly + libav)
- Optional: `tesseract` (+ language data) for offline OCR, `libheif` for
  HEIC/AVIF export

## Installation

Download the file for your distribution from the
[latest GitHub Release](https://github.com/calambrenet/soleracapture/releases/latest).
Each distro package already includes everything (extension, `soleracapture-ui`
and the three CLI tools) — you only need that one file.

| System | File to download | Install command |
| --- | --- | --- |
| Ubuntu / Debian | `soleracapture_<ver>_all.deb` | `sudo apt install ./soleracapture_<ver>_all.deb` |
| Fedora | `soleracapture-<ver>-1.fedora.noarch.rpm` | `sudo dnf install ./soleracapture-<ver>-1.fedora.noarch.rpm` |
| openSUSE | `soleracapture-<ver>-1.opensuse.noarch.rpm` | `sudo zypper install ./soleracapture-<ver>-1.opensuse.noarch.rpm` |
| Arch Linux | `soleracapture-<ver>-1-any.pkg.tar.zst` | `sudo pacman -U ./soleracapture-<ver>-1-any.pkg.tar.zst` |
| Extension only | `soleracapture@soleralinux.org.shell-extension.zip` | `gnome-extensions install soleracapture@soleralinux.org.shell-extension.zip` |

- `soleracapture@soleralinux.org.shell-extension.zip` installs only the GNOME
  Shell extension (capture, magnifier and color picker), without `soleracapture-ui`
  (editor, pins, OCR, scrolling capture and screen recording). Use a distro
  package if you want the full suite.
- `SHA256SUMS.txt` is optional and lets you verify your download with
  `sha256sum --ignore-missing -c SHA256SUMS.txt`.

On Wayland, log out and back in once after installing for the first time so
GNOME Shell discovers the extension, then enable it:

```bash
gnome-extensions enable soleracapture@soleralinux.org
```

Keyboard shortcuts are off by default in the release packages so they do not
take over GNOME's `Print` keys automatically; turn on the suggested shortcuts
or configure your own in the extension Preferences.

## Building from source

```bash
./scripts/build.sh            # typecheck (tsc) + bundle (esbuild) + schemas + translations
./scripts/build.sh --install  # also installs to ~/.local/share/gnome-shell/extensions
                               # and the CLIs to ~/.local/bin
./scripts/test.sh             # self checks
./tests/shell/run.sh          # optional: extension + UI in a headless GNOME Shell
```

Building needs `esbuild`, `typescript`, `glib2` and `gettext`. After changing any
user-visible string, run `./scripts/update-po.sh` and complete `po/*.po`. After
the first `--install` on Wayland, log out and enable the extension as shown in
[Installation](#installation).

## Uninstalling

Disable the extension **before** removing it, so that it gives GNOME its own
`Print` shortcuts back:

```bash
gnome-extensions disable soleracapture@soleralinux.org
```

If it was removed while enabled and `Print` no longer works, restore them with:

```bash
for key in show-screenshot-ui screenshot screenshot-window show-screen-recording-ui; do
  gsettings reset org.gnome.shell.keybindings "$key"
done
```

## Packaging in Solera

The monorepo `solera/packages/soleracapture/PKGBUILD` downloads a tagged
release of this repo and builds/installs it system-wide (same pattern as the
other Solera-authored extensions).

## Author

- **José Luis Castro** ([@calambrenet](https://github.com/calambrenet))
- Project: [https://soleralinux.org](https://soleralinux.org)

## Contributing

Issues and pull requests are welcome — this is an open part of the Solera
Linux project. Please test your change (`./scripts/build.sh` and the self
checks in `./scripts/test.sh`) before opening a PR, and keep
changes focused.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
