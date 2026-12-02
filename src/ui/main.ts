import GLib from 'gi://GLib';
import * as system from 'system';
import { resolveSavePath } from '../shared/core';
import { runEditorApp } from './editor/editorWindow';
import { runOcrApp } from './ocr/ocrWindow';
import { runPinApp } from './pin';
import { listSortedFrames, removeDirRecursive, stitchFramesToPng } from './stitcher/stitch';
import { runThumbnailApp } from './thumbnail';

const USAGE = `Uso: soleracapture-ui <modo> <ruta> [opciones]
  --thumbnail <ruta>    Muestra la miniatura flotante post-captura
  --editor <ruta>       Abre el editor de anotaciones y marcas de agua
  --pin <ruta>          Fija la imagen como ventana flotante siempre encima
  --ocr <ruta>          Extrae texto de la imagen (Tesseract / API externa)
  --stitch <dir>        Une fotogramas de captura con scroll en un PNG largo
  --output <ruta>       Ruta de salida para --stitch
  --timeout <seg>       Segundos antes de ocultar la miniatura (defecto: 6)
  --temp                Elimina la imagen temporal al cerrar`;

function main(): number {
  let mode: 'thumbnail' | 'editor' | 'pin' | 'ocr' | 'stitch' | 'help' = 'help';
  let targetPath = '';
  let outputPath = '';
  let timeoutSec = 6;
  let isTemp = false;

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
    try {
      stitchFramesToPng(frames, out);
    } finally {
      removeDirRecursive(targetPath);
    }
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
