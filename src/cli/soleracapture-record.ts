import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as system from 'system';
import { DBUS_NAME, DBUS_PATH, resolveUiBinary } from '../shared/core';
import { RecordFormat } from '../ui/recorder/engine';

const USAGE = `Uso: soleracapture-record [opciones]
  -s, --screen             Graba pantalla completa (selector si hay varias, por defecto)
  -r, --region             Selecciona región interactiva
  -w, --window <id>        Graba una ventana por ID (usa soleracapture-shot -l)
  -f, --format <fmt>       mp4 | webm | mkv | gif | webp | apng (defecto: mp4)
      --fps <n>            Fotogramas por segundo (defecto: 30)
  -d, --duration <seg>     Duración máxima en segundos (auto-detiene)
      --audio              Graba audio del escritorio
      --mic                Graba micrófono
      --mic-device <id>    Dispositivo de micrófono específico (Pulse/PipeWire)
      --cursor             Incluye el cursor (activo por defecto)
      --no-cursor          Oculta el cursor en la grabación
      --show-clicks        Muestra animación de clics de ratón (activo por defecto)
      --no-show-clicks     Desactiva la animación de clics de ratón
      --autostart          Empieza a grabar al instante sin barra de ajuste previa
  -o, --output <ruta>      Archivo de salida
  -h, --help               Muestra esta ayuda`;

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
        throw new Error(`Formato no soportado: ${f}`);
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
    else throw new Error(`Opción desconocida: ${a}`);
  }

  if (mode === 'help') {
    print(USAGE);
    return;
  }

  const uiArgs = ['--record', '--format', format, '--fps', String(fps)];
  if (mode === 'window') {
    if (!windowId)
      throw new Error('--window requiere un ID de ventana (usa soleracapture-shot --list-windows)');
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
