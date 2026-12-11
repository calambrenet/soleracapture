import GLib from 'gi://GLib';
import * as system from 'system';
import { removeDirRecursive, resolveSavePath } from '../shared/core';
import { runEditorApp } from './editor/editorWindow';
import { notifySavedFile } from './helpers';
import { runOcrApp } from './ocr/ocrWindow';
import { runPinApp } from './pin';
import { RecordFormat } from './recorder/engine';
import { runRecordBarApp } from './recorder/recordBar';
import { listSortedFrames, stitchFramesToPng } from './stitcher/stitch';
import { runThumbnailApp } from './thumbnail';

const USAGE = `Uso: soleracapture-ui <modo> <ruta> [opciones]
  --thumbnail <ruta>    Muestra la miniatura flotante post-captura
  --editor <ruta>       Abre el editor de anotaciones y marcas de agua
  --pin <ruta>          Fija la imagen como ventana flotante siempre encima
  --ocr <ruta>          Extrae texto de la imagen (Tesseract / API externa)
  --stitch <dir>        Une fotogramas de captura con scroll en un PNG largo
  --record              Abre la barra flotante de grabación de pantalla/audio
  --output <ruta>       Ruta de salida para --stitch o --record
  --timeout <seg>       Segundos antes de ocultar la miniatura (defecto: 6)
  --temp                Elimina la imagen temporal al cerrar`;

function main(): number {
  let mode: 'thumbnail' | 'editor' | 'pin' | 'ocr' | 'stitch' | 'record' | 'help' = 'help';
  let targetPath = '';
  let outputPath = '';
  let timeoutSec = 6;
  let isTemp = false;
  let areaSpec = '';
  let windowId = 0;
  let recFormat: RecordFormat = 'mp4';
  let recFps = 30;
  let recDuration = 0;
  let recAudio = false;
  let recMic = false;
  let recMicDevice = '';
  let recCursor = true;
  let recShowClicks = true;
  let recAutostart = false;

  for (let i = 0; i < ARGV.length; i++) {
    const arg = ARGV[i];
    if (arg === '--thumbnail') {
      mode = 'thumbnail';
      targetPath = ARGV[++i] || '';
    } else if (arg === '--editor') {
      mode = 'editor';
      targetPath = ARGV[++i] || '';
    } else if (arg === '--pin') {
      mode = 'pin';
      targetPath = ARGV[++i] || '';
    } else if (arg === '--ocr') {
      mode = 'ocr';
      targetPath = ARGV[++i] || '';
    } else if (arg === '--stitch') {
      mode = 'stitch';
      targetPath = ARGV[++i] || '';
    } else if (arg === '--record') {
      mode = 'record';
    } else if (arg === '--area') {
      areaSpec = ARGV[++i] || '';
    } else if (arg === '--window-id') {
      windowId = Number(ARGV[++i] || 0);
    } else if (arg === '--format') {
      recFormat = (ARGV[++i] || 'mp4') as RecordFormat;
    } else if (arg === '--fps') {
      recFps = Number(ARGV[++i] || 30);
    } else if (arg === '--duration') {
      recDuration = Number(ARGV[++i] || 0);
    } else if (arg === '--audio') {
      recAudio = true;
    } else if (arg === '--mic') {
      recMic = true;
    } else if (arg === '--mic-device') {
      recMicDevice = ARGV[++i] || '';
      recMic = true;
    } else if (arg === '--cursor') {
      recCursor = true;
    } else if (arg === '--no-cursor') {
      recCursor = false;
    } else if (arg === '--show-clicks') {
      recShowClicks = true;
    } else if (arg === '--no-show-clicks') {
      recShowClicks = false;
    } else if (arg === '--autostart') {
      recAutostart = true;
    } else if (arg === '--output') {
      outputPath = ARGV[++i] || '';
    } else if (arg === '--timeout') {
      timeoutSec = Math.max(0, Number(ARGV[++i] || 6));
    } else if (arg === '--temp') {
      isTemp = true;
    } else if (arg === '-h' || arg === '--help') {
      mode = 'help';
    }
  }

  if (mode === 'record') {
    const parts = areaSpec ? areaSpec.split(',').map(Number) : [];
    const target =
      windowId > 0
        ? ({ kind: 'window', windowId } as const)
        : parts.length === 4
          ? ({
              kind: 'area',
              rect: {
                x: parts[0] || 0,
                y: parts[1] || 0,
                width: Math.max(16, parts[2] || 1280),
                height: Math.max(16, parts[3] || 720),
              },
            } as const)
          : ({ kind: 'screen' } as const);
    return runRecordBarApp({
      target,
      format: recFormat,
      fps: recFps,
      includeCursor: recCursor,
      showClicks: recShowClicks,
      desktopAudio: recAudio,
      micAudio: recMic,
      micDevice: recMicDevice,
      outputPath,
      durationSec: recDuration,
      autostart: recAutostart,
    });
  }

  if (mode === 'help' || !targetPath) {
    print(USAGE);
    return mode === 'help' ? 0 : 1;
  }

  if (mode === 'thumbnail')
    return runThumbnailApp({ imagePath: targetPath, timeoutSec, isTemp });
  if (mode === 'editor')
    return runEditorApp({ imagePath: targetPath, isTemp });
  if (mode === 'ocr')
    return runOcrApp({ imagePath: targetPath, isTemp });
  if (mode === 'stitch') {
    const frames = listSortedFrames(targetPath);
    if (frames.length === 0) {
      removeDirRecursive(targetPath);
      throw new Error('No se capturaron fotogramas para unir');
    }
    const pictures = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) || GLib.get_home_dir();
    const out = outputPath || resolveSavePath('', 'SoleraScroll_%Y-%m-%d_%H-%M-%S.png', pictures);
    let stitchResult: { skippedJumps: number } = { skippedJumps: 0 };
    try {
      stitchResult = stitchFramesToPng(frames, out);
    } finally {
      removeDirRecursive(targetPath);
    }
    const base = GLib.path_get_basename(out);
    const body =
      stitchResult.skippedJumps > 0
        ? `Captura con scroll guardada (${base}) · Aviso: se omitieron ${stitchResult.skippedJumps} saltos rápidos`
        : `Captura con scroll guardada: ${base}`;
    notifySavedFile('SoleraCapture', body, out);
    return runThumbnailApp({ imagePath: out, timeoutSec, isTemp: false });
  }

  return runPinApp({ imagePath: targetPath, isTemp });
}

try {
  system.exit(main());
} catch (err) {
  printerr(`soleracapture-ui: ${err instanceof Error ? err.message : String(err)}`);
  system.exit(1);
}
