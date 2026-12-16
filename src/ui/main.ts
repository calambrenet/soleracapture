import GLib from 'gi://GLib';
import * as system from 'system';
import { errorMessage, getStagingDir, pruneStagingDir, removeDirRecursive } from '../shared/core';
import { _, bindUiTranslations, fmt, N_ } from '../shared/i18n';
import { runEditorApp } from './editor/editorWindow';
import { defaultSavePath, notifySavedFile, sendDesktopNotification } from './helpers';
import { runOcrApp } from './ocr/ocrWindow';
import { runPinApp } from './pin';
import { RecordFormat } from './recorder/engine';
import { runRecordBarApp } from './recorder/recordBar';
import { listSortedFrames, stitchFramesToPng } from './stitcher/stitch';
import { runThumbnailApp } from './thumbnail';

const USAGE = N_(`Usage: soleracapture-ui <mode> <path> [options]
  --thumbnail <path>    Show the floating thumbnail after a capture
  --editor <path>       Open the annotation and watermark editor
  --pin <path>          Pin the image as a floating window, always on top
  --ocr <path>          Extract text from the image (Tesseract / external API)
  --stitch <dir>        Join scrolling capture frames into one long PNG
  --record              Open the floating screen/audio recording bar
  --output <path>       Output path for --stitch or --record
  --timeout <sec>       Seconds before the thumbnail hides (default: 6)
  --temp                Delete the temporary image on close`);

function main(): number {
  bindUiTranslations();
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
    print(_(USAGE));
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
      const reason = _('No frames were captured to stitch');
      sendDesktopNotification(_('Could not save the scrolling capture'), reason, 'dialog-error-symbolic');
      throw new Error(reason);
    }
    const out = outputPath || defaultSavePath();
    let stitchResult: { skippedJumps: number; cropped: boolean };
    try {
      stitchResult = stitchFramesToPng(frames, out);
    } catch (err) {
      sendDesktopNotification(
        _('Could not save the scrolling capture'),
        fmt(_('{error} (frames kept for one day at {path})'), { error: errorMessage(err), path: targetPath }),
        'dialog-error-symbolic',
      );
      throw err;
    }
    removeDirRecursive(targetPath);
    try {
      pruneStagingDir(getStagingDir());
    } catch (err) {
      printerr(`SoleraCapture prune: ${errorMessage(err)}`);
    }
    const base = GLib.path_get_basename(out);
    let body =
      stitchResult.skippedJumps > 0
        ? fmt(_('Scrolling capture saved ({file}) · {count} fast jumps could not be aligned'), {
            file: base,
            count: stitchResult.skippedJumps,
          })
        : fmt(_('Scrolling capture saved: {file}'), { file: base });
    if (stitchResult.cropped)
      body += `\n${_('The end is missing: the image reached its maximum height')}`;
    notifySavedFile('SoleraCapture', body, out);
    return runThumbnailApp({ imagePath: out, timeoutSec, isTemp: false });
  }

  return runPinApp({ imagePath: targetPath, isTemp });
}

try {
  system.exit(main());
} catch (err) {
  printerr(`soleracapture-ui: ${errorMessage(err)}`);
  system.exit(1);
}
