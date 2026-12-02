import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {
  atomicWriteBytes,
  clampOpacity,
  clampZoom,
  computeThumbnailPosition,
  formatFilename,
  normalizeRect,
  parseShotArgs,
  rectsIntersect,
  resolveSavePath,
  rgbToHex,
} from '../src/shared/core';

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
  resolveSavePath('', 'cap.png', '/home/user/Pictures', fixedDate),
  '/home/user/Pictures/Screenshots/cap.png',
  'resolveSavePath defaults to Pictures/Screenshots',
);

// 6. parseShotArgs
assertEq(
  parseShotArgs(['--window', '42', '--stdout', '--cursor']),
  { mode: 'window', windowId: 42, includeCursor: true, stdout: true, pin: false, outputPath: null },
  'parseShotArgs window with id and stdout',
);
assertEq(
  parseShotArgs(['-s', '-o', '/tmp/out.png']),
  { mode: 'screen', windowId: 0, includeCursor: false, stdout: false, pin: false, outputPath: '/tmp/out.png' },
  'parseShotArgs screen with output path',
);
assertEq(
  parseShotArgs(['--region', '--pin']),
  { mode: 'region', windowId: 0, includeCursor: false, stdout: false, pin: true, outputPath: null },
  'parseShotArgs region with pin',
);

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

print('ALL SOLERACAPTURE PHASE 1 SELF-CHECKS PASSED');
