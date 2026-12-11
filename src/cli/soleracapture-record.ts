import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as system from 'system';
import { DBUS_NAME, DBUS_PATH, resolveUiBinary } from '../shared/core';
import { _, bindUiTranslations, fmt, N_ } from '../shared/i18n';
import { RecordFormat } from '../ui/recorder/engine';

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

const VALID_FORMATS = new Set<RecordFormat>(['mp4', 'webm', 'mkv', 'gif', 'webp', 'apng']);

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
  let mode: 'region' | 'screen' | 'window' | 'help' = 'screen';
  let windowId = 0;
  let format: RecordFormat = 'mp4';
  let fps = 30;
  let duration = 0;
  let audio = false;
  let mic = false;
  let micDevice = '';
  let cursor = true;
  let showClicks = true;
  let autostart = false;
  let output = '';

  for (let i = 0; i < ARGV.length; i++) {
    const a = ARGV[i];
    if (a === '-h' || a === '--help') mode = 'help';
    else if (a === '-r' || a === '--region') mode = 'region';
    else if (a === '-s' || a === '--screen') mode = 'screen';
    else if (a === '-w' || a === '--window') {
      mode = 'window';
      windowId = Number(ARGV[++i] || 0);
    } else if (a === '-f' || a === '--format') {
      const f = (ARGV[++i] || 'mp4').toLowerCase() as RecordFormat;
      if (!VALID_FORMATS.has(f))
        throw new Error(fmt(_('Unsupported format: {format}'), { format: f }));
      format = f;
    } else if (a === '--fps') fps = Number(ARGV[++i] || 30);
    else if (a === '-d' || a === '--duration') duration = Number(ARGV[++i] || 0);
    else if (a === '--audio') audio = true;
    else if (a === '--mic') mic = true;
    else if (a === '--mic-device') {
      micDevice = ARGV[++i] || '';
      mic = true;
    } else if (a === '--cursor') cursor = true;
    else if (a === '--no-cursor') cursor = false;
    else if (a === '--show-clicks') showClicks = true;
    else if (a === '--no-show-clicks') showClicks = false;
    else if (a === '--autostart') autostart = true;
    else if (a === '-o' || a === '--output') output = ARGV[++i] || '';
    else throw new Error(fmt(_('Unknown option: {option}'), { option: a }));
  }

  if (mode === 'help') {
    print(_(USAGE));
    return;
  }

  const uiArgs = ['--record', '--format', format, '--fps', String(fps)];
  if (mode === 'window') {
    if (!windowId)
      throw new Error(_('--window needs a window ID (see soleracapture-shot --list-windows)'));
    uiArgs.push('--window-id', String(windowId));
  } else if (mode === 'region') {
    const [x, y, w, h] = callSelectRegion();
    if (w <= 0 || h <= 0)
      system.exit(1);
    uiArgs.push('--area', `${x},${y},${w},${h}`);
  } else if (autostart) {
    const [w, h] = callScreenSize();
    uiArgs.push('--area', `0,0,${w},${h}`);
  }

  if (duration > 0) uiArgs.push('--duration', String(duration));
  if (audio) uiArgs.push('--audio');
  if (mic) uiArgs.push('--mic');
  if (micDevice) uiArgs.push('--mic-device', micDevice);
  if (cursor) uiArgs.push('--cursor');
  else uiArgs.push('--no-cursor');
  uiArgs.push(showClicks ? '--show-clicks' : '--no-show-clicks');
  if (autostart) uiArgs.push('--autostart');
  if (output) uiArgs.push('--output', output);

  Gio.Subprocess.new([resolveUiBinary(), ...uiArgs], Gio.SubprocessFlags.NONE);
}

try {
  main();
} catch (err) {
  printerr(`soleracapture-record: ${err instanceof Error ? err.message : String(err)}`);
  system.exit(1);
}
