import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as system from 'system';
import { DBUS_NAME, DBUS_PATH, parseRecordArgs, resolveUiBinary } from '../shared/core';
import { _, bindUiTranslations, N_ } from '../shared/i18n';

const USAGE = N_(`Usage: soleracapture-record [options]
  -s, --screen             Record the full screen (asks if there are several, default)
  -r, --region             Select an interactive region
  -w, --window <id>        Record a window by ID (see soleracapture-shot -l)
  -f, --format <fmt>       mp4 | webm | mkv | gif | webp | apng (default: mp4)
      --fps <n>            Frames per second (default: 30)
  -d, --duration <sec>     Maximum duration in seconds (stops by itself)
      --audio              Record desktop audio
      --mic                Record the microphone
      --mic-device <id>    Use a specific microphone (Pulse/PipeWire)
      --cursor             Include the pointer (default)
      --no-cursor          Hide the pointer in the recording
      --show-clicks        Show mouse click animation (default)
      --no-show-clicks     Do not show mouse click animation
      --autostart          Start recording at once, without the setup bar
  -o, --output <path>      Output file
  -h, --help               Show this help`);

function callSelectRegion(): [number, number, number, number] {
  const res = Gio.DBus.session.call_sync(
    DBUS_NAME,
    DBUS_PATH,
    DBUS_NAME,
    'SelectRegion',
    null,
    new GLib.VariantType('(iiii)'),
    Gio.DBusCallFlags.NONE,
    GLib.MAXINT32,
    null,
  );
  return res.deepUnpack() as [number, number, number, number];
}

function callScreenSize(): [number, number] {
  const res = Gio.DBus.session.call_sync(
    DBUS_NAME,
    DBUS_PATH,
    DBUS_NAME,
    'GetStageSize',
    null,
    new GLib.VariantType('(ii)'),
    Gio.DBusCallFlags.NONE,
    5000,
    null,
  );
  return res.deepUnpack() as [number, number];
}

function main(): void {
  bindUiTranslations();
  const opts = parseRecordArgs(ARGV);
  if (opts.mode === 'help') {
    print(_(USAGE));
    return;
  }

  const uiArgs = ['--record', '--format', opts.format, '--fps', String(opts.fps)];
  if (opts.mode === 'window') {
    uiArgs.push('--window-id', String(opts.windowId));
  } else if (opts.mode === 'region') {
    const [x, y, w, h] = callSelectRegion();
    if (w <= 0 || h <= 0)
      system.exit(1);
    uiArgs.push('--area', `${x},${y},${w},${h}`);
  } else if (opts.autostart) {
    const [w, h] = callScreenSize();
    uiArgs.push('--area', `0,0,${w},${h}`);
  }

  if (opts.duration > 0) uiArgs.push('--duration', String(opts.duration));
  if (opts.audio) uiArgs.push('--audio');
  if (opts.mic) uiArgs.push('--mic');
  if (opts.micDevice) uiArgs.push('--mic-device', opts.micDevice);
  if (opts.cursor) uiArgs.push('--cursor');
  else uiArgs.push('--no-cursor');
  uiArgs.push(opts.showClicks ? '--show-clicks' : '--no-show-clicks');
  if (opts.autostart) uiArgs.push('--autostart');
  if (opts.output) uiArgs.push('--output', opts.output);

  Gio.Subprocess.new([resolveUiBinary(), ...uiArgs], Gio.SubprocessFlags.NONE);
}

try {
  main();
} catch (err) {
  printerr(`soleracapture-record: ${err instanceof Error ? err.message : String(err)}`);
  system.exit(1);
}
