import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as system from 'system';
import {
  atomicWriteBytes,
  DBUS_NAME,
  DBUS_PATH,
  parseShotArgs,
} from '../shared/core';

const USAGE = `Uso: soleracapture-shot [opciones]
  -r, --region          Captura interactiva de región (por defecto)
  -s, --screen          Captura directa de pantalla completa
  -w, --window [id]     Captura ventana (interactivo o por ID, incluso ocluida)
  -l, --list-windows    Lista ventanas capturables en JSON
  -c, --color           Selector interactivo de color (#HEX)
  -p, --pin             Fija la captura en pantalla como tarjeta flotante (Pin)
  -e, --editor          Abre la captura directamente en el editor de anotaciones
      --cursor          Incluir cursor del ratón
      --stdout          Escribe el PNG resultante por stdout (para pipelines)
  -o, --output <ruta>   Guarda el PNG en la ruta indicada
  -h, --help            Muestra esta ayuda`;

function callDBus(method: string, params: any): string {
  const res = Gio.DBus.session.call_sync(
    DBUS_NAME,
    DBUS_PATH,
    DBUS_NAME,
    method,
    params,
    new GLib.VariantType('(s)'),
    Gio.DBusCallFlags.NONE,
    -1,
    null,
  );
  return res.deepUnpack()[0] as string;
}

function writeStdoutBytes(bytes: Uint8Array): void {
  const out = new Gio.UnixOutputStream({ fd: 1, close_fd: false });
  let offset = 0;
  while (offset < bytes.length)
    offset += out.write(bytes.subarray(offset), null);
  out.flush(null);
}

function main(): void {
  const opts = parseShotArgs(ARGV);
  if (opts.mode === 'help') {
    print(USAGE);
    return;
  }

  if (opts.mode === 'list-windows') {
    print(callDBus('ListWindows', null));
    return;
  }

  if (opts.mode === 'color') {
    const hex = callDBus('PickColor', null);
    if (hex)
      print(hex);
    return;
  }

  const useTemp = opts.stdout || opts.outputPath !== null || opts.pin || opts.editor;
  let path = '';
  if (opts.mode === 'screen') {
    path = callDBus('CaptureScreen', new GLib.Variant('(bb)', [opts.includeCursor, useTemp]));
  } else if (opts.mode === 'window') {
    path = callDBus(
      'CaptureWindow',
      new GLib.Variant('(ubb)', [opts.windowId, opts.includeCursor, useTemp]),
    );
  } else {
    path = callDBus('CaptureRegion', new GLib.Variant('(bb)', [opts.includeCursor, useTemp]));
  }

  if (!path)
    system.exit(1);

  if (opts.pin || opts.editor) {
    const uiFlag = opts.editor ? '--editor' : '--pin';
    const localUi = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'soleracapture-ui']);
    const uiBin = GLib.file_test(localUi, GLib.FileTest.IS_EXECUTABLE)
      ? localUi
      : (GLib.find_program_in_path('soleracapture-ui') || localUi);
    if (opts.outputPath) {
      const [ok, contents] = Gio.File.new_for_path(path).load_contents(null);
      if (ok)
        atomicWriteBytes(opts.outputPath, contents);
      try {
        Gio.File.new_for_path(path).delete(null);
      } catch {}
      Gio.Subprocess.new([uiBin, uiFlag, opts.outputPath], Gio.SubprocessFlags.NONE);
      print(opts.outputPath);
    } else {
      Gio.Subprocess.new([uiBin, uiFlag, path, '--temp'], Gio.SubprocessFlags.NONE);
    }
    return;
  }

  if (!useTemp) {
    print(path);
    return;
  }

  const tempFile = Gio.File.new_for_path(path);
  try {
    const [ok, contents] = tempFile.load_contents(null);
    if (!ok)
      throw new Error(`No se pudo leer la captura temporal: ${path}`);

    if (opts.stdout) {
      writeStdoutBytes(contents);
    } else if (opts.outputPath) {
      atomicWriteBytes(opts.outputPath, contents);
      print(opts.outputPath);
    }
  } finally {
    try {
      tempFile.delete(null);
    } catch {}
  }
}

try {
  main();
} catch (err) {
  printerr(`soleracapture-shot: ${err instanceof Error ? err.message : String(err)}`);
  system.exit(1);
}
