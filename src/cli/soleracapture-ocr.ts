import Cairo from 'cairo';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as system from 'system';
import { createShmTempPath, DBUS_NAME, DBUS_PATH } from '../shared/core';
import { clearOcrCache, getOcrCacheStats, runOcr } from '../ui/ocr/engine';

const USAGE = `Uso: soleracapture-ocr <comando|imagen.png> [opciones]
  <imagen.png>          Extrae texto de una imagen (--json para cajas y latencia)
  --region              Captura una región interactiva y extrae su texto
  probe [imagen.png]    Prueba el motor OCR configurado (latencia y cajas)
  cache show            Muestra estadísticas de la caché local de OCR
  cache clear           Vacía la caché local de OCR
  -h, --help            Muestra esta ayuda`;

function createProbeSamplePng(): string {
  const path = createShmTempPath('soleracapture-ocr-probe');
  const surf = new Cairo.ImageSurface(Cairo.Format.ARGB32, 420, 90);
  const cr = new Cairo.Context(surf);
  cr.setSourceRGBA(1, 1, 1, 1);
  cr.rectangle(0, 0, 420, 90);
  cr.fill();
  cr.setSourceRGBA(0, 0, 0, 1);
  cr.selectFontFace('Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);
  cr.setFontSize(30);
  cr.moveTo(24, 56);
  cr.showText('SoleraCapture OCR 2026');
  cr.$dispose();
  surf.writeToPNG(path);
  return path;
}

function captureRegionTemp(): string {
  const res = Gio.DBus.session.call_sync(
    DBUS_NAME,
    DBUS_PATH,
    DBUS_NAME,
    'CaptureRegion',
    new GLib.Variant('(bb)', [false, true]),
    new GLib.VariantType('(s)'),
    Gio.DBusCallFlags.NONE,
    GLib.MAXINT32,
    null,
  );
  return res.deepUnpack()[0] as string;
}

function main(): void {
  const args = ARGV.slice();
  if (args.length === 0 || args.includes('-h') || args.includes('--help')) {
    print(USAGE);
    return;
  }

  if (args[0] === 'cache') {
    if (args[1] === 'clear') {
      const n = clearOcrCache();
      print(`Caché OCR vaciada (${n} entradas eliminadas).`);
      return;
    }
    const stats = getOcrCacheStats();
    print(`Directorio: ${stats.dir}\nEntradas:   ${stats.count}\nTamaño:     ${stats.totalBytes} bytes`);
    return;
  }

  if (args[0] === 'probe') {
    const customImg = args[1] && !args[1].startsWith('-') ? args[1] : null;
    const target = customImg ?? createProbeSamplePng();
    try {
      const res = runOcr(target, { useCache: false });
      print(JSON.stringify({
        engine: res.engine,
        latencyMs: res.latencyMs,
        wordCount: res.words.length,
        text: res.text,
      }, null, 2));
    } finally {
      if (!customImg) {
        try {
          Gio.File.new_for_path(target).delete(null);
        } catch {}
      }
    }
    return;
  }

  const asJson = args.includes('--json');
  const fromRegion = args.includes('--region') || args.includes('-r');
  const imgArg = args.find(a => !a.startsWith('-')) || '';
  const target = fromRegion ? captureRegionTemp() : imgArg;
  if (!target)
    system.exit(1);

  try {
    const res = runOcr(target);
    if (asJson)
      print(JSON.stringify(res, null, 2));
    else
      print(res.text);
  } finally {
    if (fromRegion) {
      try {
        Gio.File.new_for_path(target).delete(null);
      } catch {}
    }
  }
}

try {
  main();
} catch (err) {
  printerr(`soleracapture-ocr: ${err instanceof Error ? err.message : String(err)}`);
  system.exit(1);
}
