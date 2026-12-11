import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as system from 'system';
import {
  atomicWriteBytes,
  DBUS_NAME,
  DBUS_PATH,
  parseShotArgs,
  resolveUiBinary,
} from '../shared/core';
import { _, bindUiTranslations, fmt, N_ } from '../shared/i18n';

const USAGE = N_(`Usage: soleracapture-shot [options]
  -r, --region          Interactive region capture (default)
  -s, --screen          Capture the full screen directly
  -w, --window [id]     Capture a window (interactive or by ID, even if covered)
  -l, --list-windows    List capturable windows as JSON
  -c, --color           Interactive color picker (#HEX)
  -p, --pin             Pin the capture to the screen as a floating card
  -e, --editor          Open the capture in the annotation editor
      --cursor          Include the mouse pointer
      --stdout          Write the PNG to stdout (for pipelines)
  -o, --output <path>   Save the PNG to the given path
  -h, --help            Show this help`);

function callDBus(method: string, params: any): string {
  const res = Gio.DBus.session.call_sync(
    DBUS_NAME,
    DBUS_PATH,
    DBUS_NAME,
    method,
    params,
    new GLib.VariantType('(s)'),
    Gio.DBusCallFlags.NONE,
    GLib.MAXINT32,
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
  bindUiTranslations();
  const opts = parseShotArgs(ARGV);
  if (opts.mode === 'help') {
    print(_(USAGE));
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

  if (!useTemp && path === 'clipboard')
    return;

  if (opts.pin || opts.editor) {
    const uiFlag = opts.editor ? '--editor' : '--pin';
    const uiBin = resolveUiBinary();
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
      throw new Error(fmt(_('Could not read the image: {path}'), { path }));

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
