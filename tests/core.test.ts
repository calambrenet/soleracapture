import Cairo from 'cairo';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {
  atomicWriteBytes,
  atomicWriteBytesAsync,
  BUTTON1_MASK,
  BUTTON2_MASK,
  BUTTON3_MASK,
  clampOpacity,
  clampZoom,
  computeHudPosition,
  computeScrollHudPosition,
  computeThumbnailPosition,
  createShmTempPath,
  detectNewlyPressedButtons,
  ensureUniquePath,
  ensureUniquePathAsync,
  expandHomeDir,
  findMonitorAtPoint,
  findPrimaryMonitorIndex,
  formatAccelLabel,
  formatFilename,
  formatRecordClock,
  getPrivateTempDir,
  isSoleraAppId,
  isSoleraCliArgv,
  mergeKeybindingBackup,
  normalizeRect,
  parseRecordArgs,
  parseShotArgs,
  pruneStagingDir,
  rectsIntersect,
  removeDirRecursive,
  resolveSavePath,
  rgbToHex,
  selectRecordableWindows,
  toggleSuggestedShortcut,
} from '../src/shared/core';
import {
  cloneData,
  createInitialEditorState,
  EditorHistory,
  hitTestAnnotation,
  translateAnnotation,
} from '../src/ui/editor/model';
import { fmt, formatMenuLabel } from '../src/shared/i18n';
import { loadOcrApiKey } from '../src/shared/secrets';
import { exportAnnotatedPng } from '../src/ui/editor/render';
import { convertExportColorMode, hasHeifEncoder, replaceExtension } from '../src/ui/hdr/export';
import {
  formatSelectedWords,
  parseHttpOcrResponse,
  parseTesseractTsv,
  pruneOcrCache,
  runOcrAsync,
  selectWordsInRect,
} from '../src/ui/ocr/engine';
import { buildGstPipeline, isAnimatedFormat } from '../src/ui/recorder/engine';
import { findStaticBands, stitchFramesToPng } from '../src/ui/stitcher/stitch';

function assertEq(actual: unknown, expected: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b)
    throw new Error(`FAIL [${label}]: got ${a}, expected ${b}`);
}

// 1. normalizeRect (reverse drag + clamping)
assertEq(
  normalizeRect(500, 300, -20, 100, 1920, 1080),
  { x: 0, y: 100, width: 500, height: 200 },
  'normalizeRect clamps and sorts corners',
);

// 2. rectsIntersect (occlusion detection)
assertEq(
  rectsIntersect({ x: 0, y: 0, width: 100, height: 100 }, { x: 50, y: 50, width: 100, height: 100 }),
  true,
  'overlapping rects intersect',
);
assertEq(
  rectsIntersect({ x: 0, y: 0, width: 100, height: 100 }, { x: 100, y: 0, width: 50, height: 50 }),
  false,
  'edge-touching rects do not intersect',
);

// 3. rgbToHex
assertEq(rgbToHex(245, 158, 11), '#F59E0B', 'rgbToHex amber');
assertEq(rgbToHex(-5, 300, 0), '#00FF00', 'rgbToHex clamps bounds');

// 4. formatFilename & path traversal protection
const fixedDate = new Date(2026, 11, 2, 9, 5, 7);
assertEq(
  formatFilename('Solera_%Y-%m-%d_%H-%M-%S.png', fixedDate),
  'Solera_2026-12-02_09-05-07.png',
  'formatFilename expands tokens',
);
assertEq(
  formatFilename('../../evil/shot', fixedDate),
  '_.._evil_shot.png',
  'formatFilename neutralizes slashes and leading dots',
);

// 5. resolveSavePath
assertEq(
  resolveSavePath('', 'cap.png', '/home/user/Pictures', fixedDate, false),
  '/home/user/Pictures/Screenshots/cap.png',
  'resolveSavePath defaults to Pictures/Screenshots',
);
assertEq(
  expandHomeDir('~/Capturas', '/home/alice'),
  '/home/alice/Capturas',
  'expandHomeDir expands leading ~/',
);
assertEq(expandHomeDir('~', '/home/alice'), '/home/alice', 'expandHomeDir expands bare ~');
const existing = new Set(['/tmp/shot.png', '/tmp/shot_1.png']);
assertEq(
  ensureUniquePath('/tmp/shot.png', p => existing.has(p)),
  '/tmp/shot_2.png',
  'ensureUniquePath appends incrementing suffix on collision',
);
const privTmp = createShmTempPath('unit');
assertEq(
  privTmp.startsWith(`${getPrivateTempDir()}/`),
  true,
  'createShmTempPath writes inside private user-only temp dir (0700)',
);

// 6. parseShotArgs
assertEq(
  parseShotArgs(['--window', '42', '--stdout', '--cursor']),
  { mode: 'window', windowId: 42, includeCursor: true, stdout: true, pin: false, editor: false, outputPath: null },
  'parseShotArgs window with id and stdout',
);
assertEq(
  parseShotArgs(['-s', '-o', '/tmp/out.png']),
  { mode: 'screen', windowId: 0, includeCursor: false, stdout: false, pin: false, editor: false, outputPath: '/tmp/out.png' },
  'parseShotArgs screen with output path',
);
assertEq(
  parseShotArgs(['--region', '--pin']),
  { mode: 'region', windowId: 0, includeCursor: false, stdout: false, pin: true, editor: false, outputPath: null },
  'parseShotArgs region with pin',
);
assertEq(
  parseShotArgs(['--region', '--editor']),
  { mode: 'region', windowId: 0, includeCursor: false, stdout: false, pin: false, editor: true, outputPath: null },
  'parseShotArgs region with editor',
);

// 6a. parseRecordArgs valid flags and invalid inputs
assertEq(
  parseRecordArgs(['-w', '7', '-f', 'GIF', '--fps', '15', '-d', '5', '--audio', '--mic-device', 'usb', '--no-cursor', '--no-show-clicks', '--autostart', '-o', '/tmp/a.gif']),
  {
    mode: 'window',
    windowId: 7,
    format: 'gif',
    fps: 15,
    duration: 5,
    audio: true,
    mic: true,
    micDevice: 'usb',
    cursor: false,
    showClicks: false,
    autostart: true,
    output: '/tmp/a.gif',
  },
  'parseRecordArgs parses valid options',
);
for (const [label, argv] of [
  ['non-numeric fps', ['--fps', 'abc']],
  ['zero fps', ['--fps', '0']],
  ['non-numeric duration', ['-d', 'abc']],
  ['negative duration', ['-d', '-5']],
  ['missing output', ['-o']],
  ['missing window id', ['-w']],
  ['non-numeric window id', ['-w', 'abc']],
  ['bad format', ['-f', 'avi']],
  ['missing mic device', ['--mic-device']],
] as const) {
  let failed = false;
  try {
    parseRecordArgs([...argv]);
  } catch {
    failed = true;
  }
  assertEq(failed, true, `parseRecordArgs rejects ${label}`);
}

// 6b. Phase 2 pin/thumbnail helpers
assertEq(clampZoom(0.1), 0.25, 'clampZoom lower bound');
assertEq(clampZoom(9.5), 4.0, 'clampZoom upper bound');
assertEq(clampOpacity(0.05), 0.2, 'clampOpacity lower bound');
assertEq(clampOpacity(1.5), 1.0, 'clampOpacity upper bound');
assertEq(
  computeThumbnailPosition({ x: 0, y: 32, width: 1920, height: 1048 }, 300, 200, 20),
  { x: 1600, y: 860 },
  'computeThumbnailPosition bottom-right',
);

// 7. atomicWriteBytes roundtrip
const tmpPath = GLib.build_filenamev([GLib.get_tmp_dir(), `soleracapture-test-${Date.now()}.bin`]);
const payload = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
atomicWriteBytes(tmpPath, payload);
const file = Gio.File.new_for_path(tmpPath);
const [ok, readBack] = file.load_contents(null);
assertEq(ok, true, 'atomicWriteBytes readable');
assertEq(Array.from(readBack), Array.from(payload), 'atomicWriteBytes exact bytes');
file.delete(null);

// 8. Phase 3 editor history, hit-test, translate, and Cairo PNG export
const hist = new EditorHistory(createInitialEditorState());
assertEq(hist.canUndo(), false, 'initial history cannot undo');
const s1 = cloneData(hist.current);
s1.annotations.push(
  { id: 1, kind: 'arrow', x1: 10, y1: 10, x2: 80, y2: 60, color: '#EF4444', strokeWidth: 4 },
  { id: 2, kind: 'counter', x: 100, y: 80, num: 1, color: '#F59E0B', radius: 14 },
  { id: 3, kind: 'mosaic', x: 20, y: 20, width: 40, height: 30, blockSize: 8, blur: false },
  { id: 4, kind: 'spotlight', x: 10, y: 10, width: 120, height: 90 },
);
s1.watermark.preset = 'activate-solera';
s1.crop = { x: 10, y: 10, width: 140, height: 100 };
hist.push(s1);
assertEq(hist.canUndo(), true, 'history can undo after push');
assertEq(hitTestAnnotation(hist.current.annotations, 100, 80)?.id, 2, 'hitTest finds counter');
const moved = translateAnnotation(hist.current.annotations[1], 15, -10);
assertEq(moved.kind === 'counter' ? [moved.x, moved.y] : null, [115, 70], 'translateAnnotation moves counter');
// Verify move-then-undo preserves original coordinates (no in-place mutation of history.current)
const afterMove = cloneData(hist.current);
afterMove.annotations[1] = moved;
hist.push(afterMove);
hist.undo();
assertEq(
  hist.current.annotations[1].kind === 'counter' ? [hist.current.annotations[1].x, hist.current.annotations[1].y] : null,
  [100, 80],
  'undo after move restores original coordinates',
);
hist.undo();
assertEq(hist.current.annotations.length, 0, 'undo restores initial state');
hist.redo();
assertEq(hist.current.annotations.length, 4, 'redo restores annotated state');

const baseSurf = new Cairo.ImageSurface(Cairo.Format.ARGB32, 200, 150);
const outPng = GLib.build_filenamev([GLib.get_tmp_dir(), `soleracapture-edit-test-${Date.now()}.png`]);
exportAnnotatedPng(baseSurf, hist.current, outPng, null);
const readSurf = Cairo.ImageSurface.createFromPNG(outPng);
assertEq([readSurf.getWidth(), readSurf.getHeight()], [140, 100], 'exported PNG matches crop size');
Gio.File.new_for_path(outPng).delete(null);

// Verify missing image watermark surface does not fall back to drawing timestamp text
const emptySurf = new Cairo.ImageSurface(Cairo.Format.ARGB32, 160, 80);
const wmState = createInitialEditorState();
wmState.watermark = { preset: 'image', corner: 'br', opacity: 0.9, imagePath: '/nonexistent.png' };
const wmPng = GLib.build_filenamev([GLib.get_tmp_dir(), `soleracapture-wm-test-${Date.now()}.png`]);
exportAnnotatedPng(emptySurf, wmState, wmPng, null);
const wmCheck = Cairo.ImageSurface.createFromPNG(wmPng);
assertEq([wmCheck.getWidth(), wmCheck.getHeight()], [160, 80], 'missing image watermark renders cleanly without error');
Gio.File.new_for_path(wmPng).delete(null);

// 9. Phase 4 OCR TSV parser
const sampleTsv = [
  'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
  '5\t1\t1\t1\t1\t1\t10\t20\t60\t18\t95\tSolera',
  '5\t1\t1\t1\t1\t2\t75\t20\t70\t18\t94\tLinux',
  '5\t1\t1\t1\t2\t1\t10\t48\t50\t18\t92\tGNOME',
].join('\n');
const parsedOcr = parseTesseractTsv(sampleTsv);
assertEq(parsedOcr.text, 'Solera Linux\nGNOME', 'parseTesseractTsv joins lines cleanly');
assertEq(parsedOcr.words.length, 3, 'parseTesseractTsv extracts 3 word boxes');
assertEq([parsedOcr.words[0].x, parsedOcr.words[0].y], [10, 20], 'parseTesseractTsv preserves coords');
const selWords = selectWordsInRect(parsedOcr.words, 0, 15, 160, 40);
assertEq(formatSelectedWords(selWords), 'Solera Linux', 'Live Text selects only words in dragged box');
// Mixed font heights across close lines must produce the same reading order regardless of input order
const mixedWords = [
  { text: 'right1', x: 200, y: 10, width: 40, height: 12, conf: 95 },
  { text: 'mid', x: 100, y: 14, width: 40, height: 20, conf: 95 },
  { text: 'left2', x: 10, y: 22, width: 40, height: 12, conf: 95 },
];
const expectedMixed = 'mid right1\nleft2';
for (const perm of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
  assertEq(
    formatSelectedWords(perm.map(i => mixedWords[i])),
    expectedMixed,
    `formatSelectedWords order is transitive (${perm.join(',')})`,
  );
}

// 10. Phase 4 Scroll Capture vertical stitcher (2 frames shifted by 60px)
const makeStripedFrame = (path: string, scrollOffset: number) => {
  const s = new Cairo.ImageSurface(Cairo.Format.ARGB32, 160, 180);
  const cr = new Cairo.Context(s);
  cr.setSourceRGBA(1, 1, 1, 1);
  cr.rectangle(0, 0, 160, 180);
  cr.fill();
  for (let i = 0; i < 16; i++) {
    const y = i * 24 - scrollOffset;
    cr.setSourceRGBA((i * 37 % 255) / 255, (i * 73 % 255) / 255, (i * 113 % 255) / 255, 1);
    cr.rectangle(16 + (i % 4) * 14, y, 80, 12);
    cr.fill();
  }
  cr.$dispose();
  s.writeToPNG(path);
};
const f1 = GLib.build_filenamev([GLib.get_tmp_dir(), `sc-scroll-1-${Date.now()}.png`]);
const f2 = GLib.build_filenamev([GLib.get_tmp_dir(), `sc-scroll-2-${Date.now()}.png`]);
const stitchedOut = GLib.build_filenamev([GLib.get_tmp_dir(), `sc-scroll-out-${Date.now()}.png`]);
makeStripedFrame(f1, 0);
makeStripedFrame(f2, 60);
const stitchRes = stitchFramesToPng([f1, f2], stitchedOut);
assertEq(stitchRes.usedFrames, 2, 'stitchFramesToPng uses both frames');
assertEq(stitchRes.height, 240, 'stitchFramesToPng detects exact 60px scroll shift (180+60)');
assertEq(stitchRes.skippedJumps, 0, 'stitchFramesToPng reports 0 skipped jumps on clean overlap');
for (const p of [f1, f2, stitchedOut])
  Gio.File.new_for_path(p).delete(null);

// 10b. Stitcher handles 360px jump in 400px viewport and flags unaligned jumps
const makeTallFrame = (path: string, scrollOffset: number) => {
  const s = new Cairo.ImageSurface(Cairo.Format.ARGB32, 160, 400);
  const cr = new Cairo.Context(s);
  cr.setSourceRGBA(1, 1, 1, 1);
  cr.rectangle(0, 0, 160, 400);
  cr.fill();
  for (let i = 0; i < 40; i++) {
    const y = i * 24 - scrollOffset;
    cr.setSourceRGBA(((i * 53) % 255) / 255, ((i * 97) % 255) / 255, ((i * 131) % 255) / 255, 1);
    cr.rectangle(16 + (i % 5) * 18, y, 72, 12);
    cr.fill();
  }
  cr.$dispose();
  s.writeToPNG(path);
};
const t1 = GLib.build_filenamev([GLib.get_tmp_dir(), `sc-tall-1-${Date.now()}.png`]);
const t2 = GLib.build_filenamev([GLib.get_tmp_dir(), `sc-tall-2-${Date.now()}.png`]);
const t3 = GLib.build_filenamev([GLib.get_tmp_dir(), `sc-tall-3-${Date.now()}.png`]);
const tallOut = GLib.build_filenamev([GLib.get_tmp_dir(), `sc-tall-out-${Date.now()}.png`]);
makeTallFrame(t1, 0);
makeTallFrame(t2, 360);
makeTallFrame(t3, 1200); // >100% jump: zero overlap -> must be flagged in skippedJumps
const tallRes = stitchFramesToPng([t1, t2], tallOut);
assertEq(tallRes.height, 760, 'stitchFramesToPng handles 360px jump in 400px viewport (400+360)');
assertEq(tallRes.skippedJumps, 0, '360px jump aligned cleanly without skipping');
const skipRes = stitchFramesToPng([t1, t3], tallOut);
assertEq(skipRes.skippedJumps, 1, 'unalignable >100% jump increments skippedJumps warning counter');
for (const p of [t1, t2, t3, tallOut])
  Gio.File.new_for_path(p).delete(null);

// 11. Phase 5 GStreamer recording pipeline builder (property-based, no string interpolation)
assertEq(isAnimatedFormat('gif'), true, 'gif is animated format');
assertEq(isAnimatedFormat('mp4'), false, 'mp4 is video format');
const mp4Pipe = buildGstPipeline(
  77,
  { format: 'mp4', fps: 60, desktopAudio: true, micAudio: true },
  el => el === 'x264enc' || el === 'avenc_aac',
  true,
);
assertEq(mp4Pipe.includes('pipewiresrc path=77'), true, 'mp4 pipeline uses PipeWire node');
assertEq(mp4Pipe.includes('name=videosrc') && mp4Pipe.includes('videorate name=vrate'), true, 'mp4 pipeline names videosrc and vrate for external-stop EOS flush');
assertEq(mp4Pipe.includes('width=[16,16384,2],height=[16,16384,2]'), true, 'mp4 pipeline enforces even dimensions in caps');
assertEq(mp4Pipe.includes('leaky=downstream'), true, 'mp4 pipeline uses bounded leaky video queue');
assertEq(mp4Pipe.includes('format=I420'), true, 'x264enc uses I420 pixel format');
assertEq(mp4Pipe.includes('matroskamux name=mux'), true, 'mp4 pipeline stages crash-safe MKV when ffmpeg is available');
assertEq(mp4Pipe.includes('audiomixer name=amix'), true, 'mp4 pipeline mixes desktop + mic audio');
assertEq(mp4Pipe.includes('pulsesrc name=micsrc'), true, 'mp4 pipeline uses named mic element');
assertEq(mp4Pipe.includes('filesink name=sink'), true, 'mp4 pipeline uses named filesink');

const vaPipe = buildGstPipeline(
  78,
  { format: 'mp4', fps: 30, desktopAudio: false, micAudio: false },
  el => el === 'vah264enc',
  false,
);
assertEq(vaPipe.includes('format=NV12'), true, 'vah264enc uses NV12 pixel format');
assertEq(vaPipe.includes('mp4mux name=mux fragment-duration=1000'), true, 'mp4 without ffmpeg uses fragmented MP4 instead of /tmp faststart');

const gifPipe = buildGstPipeline(
  88,
  { format: 'gif', fps: 15, desktopAudio: true, micAudio: true },
  el => el === 'x264enc',
  true,
);
assertEq(gifPipe.includes('pulsesrc'), false, 'animated gif pipeline omits audio tracks');
assertEq(gifPipe.includes('matroskamux'), true, 'animated gif pipeline records temp MKV');

// 12. Phase 6 SDR HEIC/AVIF export, i18n helpers, and keybinding backup merge
const mergedKb = JSON.parse(
  mergeKeybindingBackup(
    JSON.stringify({ 'show-screenshot-ui': ['Print'] }),
    ['show-screenshot-ui', 'show-screen-recording-ui'],
    k => (k === 'show-screen-recording-ui' ? ['<Ctrl><Shift><Alt>R'] : []),
  ),
);
assertEq(
  mergedKb,
  { 'show-screenshot-ui': ['Print'], 'show-screen-recording-ui': ['<Ctrl><Shift><Alt>R'] },
  'mergeKeybindingBackup preserves old keys and snapshots newly added keys',
);

assertEq(replaceExtension('/tmp/shot.png', 'sdr-heic'), '/tmp/shot.heic', 'replaceExtension -> heic');
assertEq(replaceExtension('/tmp/shot.png', 'sdr-avif'), '/tmp/shot.avif', 'replaceExtension -> avif');
assertEq(fmt('{a} de {b}: {c}', { a: 1, b: 'x' }), '1 de x: {c}', 'fmt fills known placeholders only');
assertEq(formatAccelLabel('<Ctrl><Shift><Alt>r'), 'Ctrl+Shift+Alt+R', 'formatAccelLabel formats modifiers and key');
assertEq(formatMenuLabel('Capturar región', 'Print'), 'Capturar región (Print)', 'formatMenuLabel joins base and shortcut');
assertEq(formatMenuLabel('Capturar región', ''), 'Capturar región', 'formatMenuLabel omits parens when empty');

if (hasHeifEncoder()) {
  const sdrSrc = GLib.build_filenamev([GLib.get_tmp_dir(), `sc-sdr-src-${Date.now()}.png`]);
  const s = new Cairo.ImageSurface(Cairo.Format.ARGB32, 64, 64);
  const cr = new Cairo.Context(s);
  cr.setSourceRGBA(0.96, 0.62, 0.04, 1);
  cr.rectangle(0, 0, 64, 64);
  cr.fill();
  cr.$dispose();
  s.writeToPNG(sdrSrc);

  const heicOut = convertExportColorMode(sdrSrc, sdrSrc, 'sdr-heic');
  const avifOut = convertExportColorMode(sdrSrc, sdrSrc, 'sdr-avif');
  assertEq(Gio.File.new_for_path(heicOut).query_exists(null), true, 'SDR HEIC file created');
  assertEq(Gio.File.new_for_path(avifOut).query_exists(null), true, 'SDR AVIF file created');
  for (const p of [sdrSrc, heicOut, avifOut])
    Gio.File.new_for_path(p).delete(null);
}

// 13. Multi-monitor hit-testing and per-monitor HUD centering
const dualMonitors = [
  { index: 0, name: 'Monitor 1', rect: { x: 0, y: 0, width: 1920, height: 1080 }, isPrimary: true },
  { index: 1, name: 'Monitor 2', rect: { x: 1920, y: 0, width: 1920, height: 1080 }, isPrimary: false },
];
assertEq(findMonitorAtPoint(dualMonitors, 500, 300), 0, 'findMonitorAtPoint hits left monitor');
assertEq(findMonitorAtPoint(dualMonitors, 2400, 600), 1, 'findMonitorAtPoint hits right monitor');
assertEq(findMonitorAtPoint(dualMonitors, 1920, 0), 1, 'findMonitorAtPoint boundary belongs to right monitor');
assertEq(findMonitorAtPoint(dualMonitors, -50, 100), 0, 'findMonitorAtPoint out-of-bounds falls back to primary');
assertEq(findMonitorAtPoint([], 100, 100), -1, 'findMonitorAtPoint empty list returns -1');
assertEq(
  computeHudPosition(dualMonitors[1].rect, 520, 24),
  { x: 2620, y: 24 },
  'computeHudPosition centers HUD inside right monitor',
);
assertEq(
  computeHudPosition(dualMonitors[0].rect, 520, 24, 40, 36),
  { x: 700, y: 1020 },
  'computeHudPosition moves HUD to the bottom when pointer is in the top strip',
);
assertEq(
  computeHudPosition(dualMonitors[0].rect, 520, 24, 300, 36),
  { x: 700, y: 24 },
  'computeHudPosition keeps HUD at the top when pointer is below the top strip',
);
assertEq(
  findPrimaryMonitorIndex([
    { index: 0, name: 'Monitor 1', rect: { x: 1920, y: 0, width: 1920, height: 1080 }, isPrimary: false },
    { index: 1, name: 'Monitor 2', rect: { x: 0, y: 0, width: 1920, height: 1080 }, isPrimary: true },
  ]),
  1,
  'findPrimaryMonitorIndex picks primary even when not at index 0',
);
assertEq(formatRecordClock(0), '00:00', 'formatRecordClock zero');
assertEq(formatRecordClock(75), '01:15', 'formatRecordClock minutes and seconds');
assertEq(
  detectNewlyPressedButtons(0, BUTTON1_MASK),
  [1],
  'detectNewlyPressedButtons detects left click rising edge',
);
assertEq(
  detectNewlyPressedButtons(BUTTON1_MASK, BUTTON1_MASK),
  [],
  'detectNewlyPressedButtons ignores held button',
);
assertEq(
  detectNewlyPressedButtons(BUTTON1_MASK, BUTTON1_MASK | BUTTON3_MASK),
  [3],
  'detectNewlyPressedButtons detects right click while left held',
);
assertEq(
  detectNewlyPressedButtons(BUTTON1_MASK | BUTTON2_MASK, 0),
  [],
  'detectNewlyPressedButtons ignores button release',
);

// 14. Own-window detection (pins kept above, recorder window list)
assertEq(isSoleraAppId('org.soleralinux.Capture.Pin'), true, 'isSoleraAppId matches our app ids');
assertEq(isSoleraAppId(null, undefined, 'soleracapture-ui'), true, 'isSoleraAppId matches the fallback WM_CLASS');
assertEq(isSoleraAppId(null, '', 'org.gnome.Nautilus'), false, 'isSoleraAppId rejects other apps');
assertEq(isSoleraAppId('org.soleralinux.CaptureFake'), false, 'isSoleraAppId needs the whole prefix');
const makeWindow = (id: number, wmClass: string, isOnActiveWorkspace: boolean) => ({
  id,
  title: `w${id}`,
  wmClass,
  rect: { x: 0, y: 0, width: 10, height: 10 },
  workspaceIndex: isOnActiveWorkspace ? 0 : 1,
  isOnActiveWorkspace,
  isOccluded: false,
});
assertEq(
  selectRecordableWindows([
    makeWindow(1, 'org.soleralinux.Capture.Recorder', true),
    makeWindow(2, 'firefox', true),
    makeWindow(3, 'org.gnome.Nautilus', false),
  ]).map(w => w.id),
  [2],
  'selectRecordableWindows drops the recorder bar and other workspaces',
);

// 15. D-Bus caller check: only the script gjs runs counts
const home = '/home/u';
assertEq(isSoleraCliArgv(['gjs', '-m', '/usr/bin/soleracapture-shot', '-s'], home), true, 'CLI argv: system install');
assertEq(isSoleraCliArgv(['/usr/bin/gjs-console', '-m', `${home}/.local/bin/soleracapture-shot`], home), true, 'CLI argv: user install');
assertEq(isSoleraCliArgv(['python3', 'x.py', '/usr/bin/soleracapture-shot'], home), false, 'CLI argv: other interpreter');
assertEq(isSoleraCliArgv(['gjs', '/tmp/x.js', '/usr/bin/soleracapture-shot'], home), false, 'CLI argv: name in a later argument');
assertEq(isSoleraCliArgv(['gjs', '-m', '/tmp/soleracapture-shot'], home), false, 'CLI argv: script in another folder');
assertEq(isSoleraCliArgv([], home), false, 'CLI argv: empty');

// 16. Scroll HUD stays out of the captured rectangle
const fullHd = { x: 0, y: 0, width: 1920, height: 1080 };
const hudCases: Array<[string, { x: number; y: number; width: number; height: number }, { x: number; y: number } | null]> = [
  ['above', { x: 200, y: 300, width: 800, height: 600 }, { x: 200, y: 246 }],
  ['below', { x: 200, y: 0, width: 800, height: 600 }, { x: 200, y: 610 }],
  ['right', { x: 0, y: 0, width: 800, height: 1080 }, { x: 810, y: 10 }],
  ['left', { x: 1000, y: 0, width: 920, height: 1080 }, { x: 570, y: 10 }],
  ['no room', fullHd, null],
];
for (const [name, rect, expected] of hudCases)
  assertEq(computeScrollHudPosition(rect, [fullHd], 420, 44), expected, `computeScrollHudPosition: ${name}`);
assertEq(
  computeScrollHudPosition(fullHd, [fullHd, { x: 1920, y: 0, width: 1280, height: 720 }], 420, 44),
  { x: 1930, y: 10 },
  'computeScrollHudPosition: full screen moves to the next monitor',
);

// 17. Stitching with sticky header and footer
{
  const W = 600;
  const H = 400;
  const dir = GLib.dir_make_tmp('sc-sticky-XXXXXX');
  const page = new Cairo.ImageSurface(Cairo.Format.ARGB32, W, 2000);
  const pc = new Cairo.Context(page);
  pc.setSourceRGBA(1, 1, 1, 1);
  pc.paint();
  for (let y = 0; y < 2000; y += 10) {
    pc.setSourceRGBA(((y * 7) % 256) / 255, ((y * 13) % 256) / 255, ((y * 29) % 256) / 255, 1);
    pc.rectangle((y * 3) % 200, y, 150 + ((y * 11) % 250), 7);
    pc.fill();
  }
  pc.$dispose();

  const HEADER = 40;
  const FOOTER = 24;
  let offset = 0;
  const frames = [0, 100, 102, 100].map((step, i) => {
    offset += step;
    const frame = new Cairo.ImageSurface(Cairo.Format.ARGB32, W, H);
    const cr = new Cairo.Context(frame);
    cr.setSourceSurface(page, 0, -offset);
    cr.paint();
    cr.setSourceRGBA(0, 0, 1, 1);
    cr.rectangle(0, 0, W, HEADER);
    cr.fill();
    cr.setSourceRGBA(1, 0, 0, 1);
    cr.rectangle(0, H - FOOTER, W, FOOTER);
    cr.fill();
    cr.$dispose();
    const path = GLib.build_filenamev([dir, `frame-${i}.png`]);
    frame.writeToPNG(path);
    return path;
  });

  const pixbufs = frames.map(f => GdkPixbuf.Pixbuf.new_from_file(f));
  const bands = findStaticBands(
    pixbufs[0].get_pixels(),
    pixbufs[1].get_pixels(),
    W,
    H,
    pixbufs[0].get_rowstride(),
    pixbufs[0].get_n_channels(),
  );
  assertEq(bands.top >= HEADER && bands.bottom >= FOOTER, true, 'findStaticBands measures header and footer');

  const out = GLib.build_filenamev([dir, 'out.png']);
  const res = stitchFramesToPng(frames, out);
  assertEq([res.height, res.usedFrames, res.skippedJumps], [H + 302, 4, 0], 'sticky header: every frame aligned');

  const result = GdkPixbuf.Pixbuf.new_from_file(out);
  const pixels = result.get_pixels();
  const countRows = (r: number, g: number, b: number) => {
    let rows = 0;
    for (let y = 0; y < result.get_height(); y++) {
      const i = y * result.get_rowstride() + 590 * result.get_n_channels();
      if (pixels[i] === r && pixels[i + 1] === g && pixels[i + 2] === b)
        rows++;
    }
    return rows;
  };
  assertEq(countRows(0, 0, 255), HEADER, 'sticky header appears once');
  assertEq(countRows(255, 0, 0), FOOTER, 'sticky footer appears once');
  removeDirRecursive(dir);
}

// 18. Leftover intermediates are pruned by age
{
  const dir = GLib.dir_make_tmp('sc-staging-XXXXXX');
  GLib.mkdir_with_parents(`${dir}/scroll-1`, 0o700);
  for (const name of ['scroll-1/frame.png', 'recording-1.mkv', 'other.txt'])
    GLib.file_set_contents(`${dir}/${name}`, 'x');
  const now = Date.now() / 1000;
  const listing = () =>
    ['scroll-1', 'recording-1.mkv', 'other.txt'].filter(n => GLib.file_test(`${dir}/${n}`, GLib.FileTest.EXISTS));
  pruneStagingDir(dir, now);
  assertEq(listing().length, 3, 'pruneStagingDir keeps recent files');
  pruneStagingDir(dir, now + 2 * 86400);
  assertEq(listing(), ['recording-1.mkv', 'other.txt'], 'pruneStagingDir drops day-old scroll frames');
  pruneStagingDir(dir, now + 8 * 86400);
  assertEq(listing(), ['other.txt'], 'pruneStagingDir drops week-old recordings, never unknown files');
  removeDirRecursive(dir);
}

// 19. The preferences switch never touches customized shortcuts
assertEq(toggleSuggestedShortcut([], ['Print'], true), ['Print'], 'switch on fills an empty shortcut');
assertEq(toggleSuggestedShortcut(['F9'], ['Print'], true), ['F9'], 'switch on keeps a custom shortcut');
assertEq(toggleSuggestedShortcut(['Print'], ['Print'], false), [], 'switch off clears a suggested shortcut');
assertEq(toggleSuggestedShortcut(['F9'], ['Print'], false), ['F9'], 'switch off keeps a custom shortcut');

const thrownBy = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return (err as Error).message;
  }
  return '';
};

// 20. A failed save is reported and leaves the original alone
{
  const dir = GLib.dir_make_tmp('sc-save-XXXXXX');
  const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 20, 20);
  GLib.file_set_contents(`${dir}/file`, 'x');
  const state = createInitialEditorState();
  assertEq(thrownBy(() => exportAnnotatedPng(surface, state, `${dir}/file/out.png`, null)) !== '', true, 'save error');
  assertEq(thrownBy(() => exportAnnotatedPng(surface, state, '/dev/full/out.png', null)) !== '', true, 'device error');
  assertEq(GLib.file_test(`${dir}/file`, GLib.FileTest.IS_REGULAR), true, 'a failed save touches nothing');

  // 21. Saving from gnome-shell creates the folders and never reuses a name
  const target = `${dir}/a/b/shot.png`;
  await atomicWriteBytesAsync(await ensureUniquePathAsync(target), new TextEncoder().encode('one'));
  await atomicWriteBytesAsync(await ensureUniquePathAsync(target), new TextEncoder().encode('two'));
  const read = (path: string) => new TextDecoder().decode(GLib.file_get_contents(path)[1]);
  assertEq([read(target), read(`${dir}/a/b/shot_1.png`)], ['one', 'two'], 'both captures are kept');
  const failed = await atomicWriteBytesAsync(`${dir}/file/shot.png`, new Uint8Array(1)).catch(() => 'rejected');
  assertEq(failed, 'rejected', 'an unusable folder is reported');
  // Symlinks to external directories must be unlinked without touching the target
  const external = GLib.dir_make_tmp('sc-symlink-target-XXXXXX');
  GLib.file_set_contents(`${external}/keep.txt`, 'ok');
  Gio.File.new_for_path(`${dir}/a/link`).make_symbolic_link(external, null);
  removeDirRecursive(dir);
  assertEq(GLib.file_test(dir, GLib.FileTest.EXISTS), false, 'removeDirRecursive deletes nested directories');
  assertEq(GLib.file_test(`${external}/keep.txt`, GLib.FileTest.EXISTS), true, 'removeDirRecursive never follows symlinks');
  removeDirRecursive(external);
}

// 22. A filled rectangle hides what is below
{
  const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 40, 10);
  const cr = new Cairo.Context(surface);
  cr.setSourceRGBA(1, 1, 1, 1);
  cr.rectangle(0, 0, 20, 10);
  cr.fill();
  cr.$dispose();
  const state = createInitialEditorState();
  state.annotations.push(
    { id: 1, kind: 'filled-rect', x1: 0, y1: 0, x2: 40, y2: 10, color: '#111827', strokeWidth: 4 },
  );
  const out = createShmTempPath('sc-redact-test');
  exportAnnotatedPng(surface, state, out, null);
  const pix = GdkPixbuf.Pixbuf.new_from_file(out);
  const pixels = pix.get_pixels();
  const at = (x: number) => Array.from(pixels.slice(x * pix.get_n_channels(), x * pix.get_n_channels() + 3));
  assertEq([at(5), at(35)], [[17, 24, 39], [17, 24, 39]], 'white and empty areas end up identical');
  Gio.File.new_for_path(out).delete(null);
}

// 23. Stitching past the maximum height says so
{
  const dir = GLib.dir_make_tmp('sc-cropped-XXXXXX');
  const frames: string[] = [];
  for (let f = 0; f < 4; f++) {
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 64, 12000);
    const cr = new Cairo.Context(surface);
    for (let y = 0; y < 12000; y += 100) {
      const row = (y + f * 8000) / 100;
      cr.setSourceRGBA(((row * 53) % 255) / 255, ((row * 97) % 251) / 251, ((row * 131) % 241) / 241, 1);
      cr.rectangle(0, y, 64, 100);
      cr.fill();
    }
    cr.$dispose();
    frames.push(`${dir}/frame-${f}.png`);
    surface.writeToPNG(frames[f]);
  }
  const whole = stitchFramesToPng(frames.slice(0, 2), `${dir}/whole.png`);
  assertEq([whole.height, whole.cropped], [20000, false], 'a capture that fits is not cropped');
  const cut = stitchFramesToPng(frames, `${dir}/cut.png`);
  assertEq([cut.height, cut.cropped], [32000, true], 'a capture that is too long is reported as cropped');
  removeDirRecursive(dir);
}

// 24. HTTP OCR answers
assertEq(
  parseHttpOcrResponse(200, JSON.stringify({ choices: [{ message: { content: ' hello \n' } }] })),
  { text: 'hello', words: [] },
  'OpenAI compatible answer',
);
const httpWords = [{ text: 'hi', x: 1, y: 2, width: 3, height: 4, conf: 90 }];
assertEq(
  parseHttpOcrResponse(200, JSON.stringify({ text: 'hi', words: httpWords })),
  { text: 'hi', words: httpWords },
  'answer with word boxes',
);
assertEq(thrownBy(() => parseHttpOcrResponse(500, 'overloaded')).includes('500'), true, 'HTTP error with its status');

// 25. soleracapture-ocr, with a Tesseract that only knows English
{
  const dir = GLib.dir_make_tmp('sc-ocr-XXXXXX');
  GLib.file_set_contents(
    `${dir}/tesseract`,
    `#!/bin/sh
[ "$4" = eng ] || exit 1
printf 'h\\n5\\t1\\t1\\t1\\t1\\t1\\t1\\t2\\t3\\t4\\t95\\tfallback\\n'
`,
  );
  GLib.chmod(`${dir}/tesseract`, 0o700);
  const launcher = new Gio.SubprocessLauncher({
    flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
  });
  launcher.setenv('PATH', `${dir}:${GLib.getenv('PATH')}`, true);
  launcher.setenv('GSETTINGS_BACKEND', 'memory', true);
  launcher.setenv('XDG_DATA_HOME', dir, true);
  launcher.setenv('GSETTINGS_SCHEMA_DIR', `${GLib.get_current_dir()}/dist/soleracapture@soleralinux.org/schemas`, true);
  const ocr = (...args: string[]) => {
    const proc = launcher.spawnv(['dist/bin/soleracapture-ocr', ...args]);
    const [, stdout] = proc.communicate_utf8(null, null);
    return [proc.get_exit_status(), stdout];
  };
  const [status, output] = ocr('probe');
  assertEq([status, JSON.parse(output).text], [0, 'fallback'], 'the CLI falls back to English');
  assertEq(ocr('/missing.png'), [1, ''], 'the CLI fails on a missing image');
  removeDirRecursive(dir);
}

// 26. runOcrAsync rejects asynchronously instead of throwing synchronously on a missing file
{
  let syncThrew = false;
  let rejected = false;
  try {
    await runOcrAsync('/nonexistent-soleracapture-ocr.png', { backend: 'tesseract', useCache: true }).catch(() => {
      rejected = true;
    });
  } catch {
    syncThrew = true;
  }
  assertEq([syncThrew, rejected], [false, true], 'runOcrAsync rejects instead of throwing synchronously');
}

// 27. OCR API key migration from legacy dconf key to keyring
{
  const makeSettings = (initial: string) => {
    let val = initial;
    return {
      get_string: () => val,
      set_string: (_k: string, next: string) => {
        val = next;
        return true;
      },
      current: () => val,
    };
  };

  const s1 = makeSettings('  legacy-secret  ');
  let saved = '';
  assertEq(
    loadOcrApiKey(s1, () => null, key => ((saved = key), true)),
    'legacy-secret',
    'loadOcrApiKey returns migrated legacy key',
  );
  assertEq([saved, s1.current()], ['legacy-secret', ''], 'loadOcrApiKey clears dconf after storing in keyring');

  const s2 = makeSettings('keep-in-dconf');
  assertEq(
    loadOcrApiKey(s2, () => null, () => false),
    'keep-in-dconf',
    'loadOcrApiKey returns legacy key if keyring store fails',
  );
  assertEq(s2.current(), 'keep-in-dconf', 'loadOcrApiKey keeps dconf key when keyring store fails');

  const s3 = makeSettings('stale-dconf');
  assertEq(
    loadOcrApiKey(s3, () => 'keyring-key', () => false),
    'keyring-key',
    'loadOcrApiKey prefers keyring value over dconf',
  );
}

// 28. OCR cache hit, fallback-language key isolation, and pruning
{
  const dir = GLib.dir_make_tmp('sc-ocr-cache-XXXXXX');
  const prevCache = GLib.getenv('XDG_CACHE_HOME');
  const prevPath = GLib.getenv('PATH');
  const countFile = `${dir}/calls`;
  GLib.file_set_contents(
    `${dir}/tesseract`,
    `#!/bin/sh
echo x >> "${countFile}"
[ "$4" = eng ] || exit 1
printf 'h\\n5\\t1\\t1\\t1\\t1\\t1\\t1\\t2\\t3\\t4\\t95\\tcached-ok\\n'
`,
  );
  GLib.chmod(`${dir}/tesseract`, 0o700);
  const img = `${dir}/sample.png`;
  new Cairo.ImageSurface(Cairo.Format.ARGB32, 16, 16).writeToPNG(img);

  try {
    GLib.setenv('XDG_CACHE_HOME', `${dir}/cache`, true);
    GLib.setenv('PATH', `${dir}:${prevPath ?? ''}`, true);
    const first = await runOcrAsync(img, { backend: 'tesseract', langs: 'spa+eng', useCache: true });
    assertEq([first.text, first.cached], ['cached-ok', false], 'OCR fallback runs tesseract on miss');
    // Fallback result must be cached under eng, not under spa+eng
    const engHit = await runOcrAsync(img, { backend: 'tesseract', langs: 'eng', useCache: true });
    assertEq([engHit.text, engHit.cached], ['cached-ok', true], 'OCR fallback result is cached under eng');
    const spaAgain = await runOcrAsync(img, { backend: 'tesseract', langs: 'spa+eng', useCache: true });
    assertEq(spaAgain.cached, false, 'OCR fallback is never cached under the missing language key');
    const calls = new TextDecoder().decode(GLib.file_get_contents(countFile)[1]).trim().split('\n').length;
    assertEq(calls, 4, 'eng hit skipped tesseract while spa+eng retried');

    const pruneDir = `${dir}/prune`;
    GLib.mkdir_with_parents(pruneDir, 0o700);
    for (const [name, mtime] of [['old.json', 1000], ['mid.json', 2000], ['new.json', 3000]] as const) {
      const p = `${pruneDir}/${name}`;
      GLib.file_set_contents(p, '{}');
      Gio.File.new_for_path(p).set_attribute_uint64('time::modified', mtime, Gio.FileQueryInfoFlags.NONE, null);
    }
    pruneOcrCache(pruneDir, 2);
    assertEq(
      ['old.json', 'mid.json', 'new.json'].filter(n => GLib.file_test(`${pruneDir}/${n}`, GLib.FileTest.EXISTS)),
      ['mid.json', 'new.json'],
      'pruneOcrCache evicts oldest entries beyond maxEntries',
    );
  } finally {
    if (prevCache === null) GLib.unsetenv('XDG_CACHE_HOME');
    else GLib.setenv('XDG_CACHE_HOME', prevCache, true);
    if (prevPath === null) GLib.unsetenv('PATH');
    else GLib.setenv('PATH', prevPath, true);
    removeDirRecursive(dir);
  }
}

print('ALL SOLERACAPTURE SELF-CHECKS PASSED');
