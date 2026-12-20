import Cairo from 'cairo';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { _ } from '../../shared/i18n';
import { saveSurfacePng } from '../editor/render';

export interface ShiftMatch {
  dy: number;
  meanDiff: number;
  zeroDiff: number;
}

export interface StaticBands {
  top: number;
  bottom: number;
}

const MAX_STATIC_FRACTION = 0.35;
const STATIC_TOLERANCE = 8;
// Cairo surfaces cannot go past 32767 px
const MAX_HEIGHT = 32000;

/**
 * Measures the rows that stay put at the top and bottom of two consecutive frames:
 * sticky headers and footers. They do not scroll, so they must not take part in the
 * alignment nor be repeated in the stitched image.
 */
export function findStaticBands(
  prev: Uint8Array,
  next: Uint8Array,
  width: number,
  height: number,
  rowstride: number,
  channels: number,
): StaticBands {
  const isStaticRow = (y: number): boolean => {
    const start = y * rowstride;
    for (let i = start; i < start + width * channels; i++) {
      if (Math.abs(prev[i] - next[i]) > STATIC_TOLERANCE)
        return false;
    }
    return true;
  };
  const limit = Math.floor(height * MAX_STATIC_FRACTION);
  let top = 0;
  while (top < limit && isStaticRow(top))
    top++;
  let bottom = 0;
  while (bottom < limit && isStaticRow(height - 1 - bottom))
    bottom++;
  return { top, bottom };
}

/**
 * Estimates vertical scroll shift (pixels) between two same-sized RGBA/RGB frames.
 * Positive dy = scrolled down (content moved up); negative dy = scrolled up.
 */
export function findVerticalShift(
  prev: Uint8Array,
  next: Uint8Array,
  width: number,
  height: number,
  rowstride: number,
  channels: number,
  bands: StaticBands = { top: 0, bottom: 0 },
): ShiftMatch {
  const scrollHeight = height - bands.top - bands.bottom;
  const marginX = Math.min(Math.floor(width * 0.08), 32);
  const sampleStepX = Math.max(1, Math.floor((width - marginX * 2) / 48));

  const rowDiff = (yPrev: number, yNext: number): number => {
    let sum = 0;
    let count = 0;
    const offP = yPrev * rowstride;
    const offN = yNext * rowstride;
    for (let x = marginX; x < width - marginX; x += sampleStepX) {
      const iP = offP + x * channels;
      const iN = offN + x * channels;
      sum +=
        Math.abs(prev[iP] - next[iN]) +
        Math.abs(prev[iP + 1] - next[iN + 1]) +
        Math.abs(prev[iP + 2] - next[iN + 2]);
      count += 3;
    }
    return count > 0 ? sum / count : 255;
  };

  const evaluateShift = (dy: number): number => {
    const rawStart = Math.max(bands.top, bands.top - dy);
    const rawEnd = Math.min(height - bands.bottom, height - bands.bottom - dy);
    const rawOverlap = rawEnd - rawStart;
    if (rawOverlap < Math.max(16, Math.floor(scrollHeight * 0.08)))
      return 255;

    // Ignore the edges, where translucent headers or shadows change a bit on every frame.
    // Large jumps leave little overlap, so there the margin has to shrink.
    const edgePad =
      rawOverlap > scrollHeight * 0.5
        ? Math.min(48, Math.floor(height * 0.12))
        : Math.min(12, Math.floor(rawOverlap * 0.1));
    const startNext = rawStart + edgePad;
    const endNext = rawEnd - edgePad;
    const sampleStepY = Math.max(1, Math.floor((endNext - startNext) / 48));

    let total = 0;
    let rows = 0;
    for (let yN = startNext; yN < endNext; yN += sampleStepY) {
      total += rowDiff(yN + dy, yN);
      rows++;
    }
    return rows > 0 ? total / rows : 255;
  };

  // Fast check for unchanged frame
  const zeroDiff = evaluateShift(0);
  if (zeroDiff < 1.5)
    return { dy: 0, meanDiff: zeroDiff, zeroDiff };

  const maxShift = Math.floor(scrollHeight * 0.92);
  let bestDy = 0;
  let bestDiff = zeroDiff;

  // Coarse pass (step 4px) in both directions, then refine +/-4px at 1px precision
  for (let dy = -maxShift; dy <= maxShift; dy += 4) {
    if (dy === 0)
      continue;
    const d = evaluateShift(dy);
    if (d < bestDiff) {
      bestDiff = d;
      bestDy = dy;
    }
  }

  const coarseDy = bestDy;
  for (let dy = coarseDy - 4; dy <= coarseDy + 4; dy++) {
    if (dy < -maxShift || dy > maxShift)
      continue;
    const d = evaluateShift(dy);
    if (d < bestDiff) {
      bestDiff = d;
      bestDy = dy;
    }
  }

  return { dy: bestDy, meanDiff: bestDiff, zeroDiff };
}

export function stitchFramesToPng(
  framePaths: string[],
  outPath: string,
): { path: string; width: number; height: number; usedFrames: number; skippedJumps: number; cropped: boolean } {
  if (framePaths.length === 0)
    throw new Error(_('There are no frames to stitch'));

  const firstPix = GdkPixbuf.Pixbuf.new_from_file(framePaths[0]);
  const width = firstPix.get_width();
  const height = firstPix.get_height();

  const placements: Array<{ path: string; y: number }> = [{ path: framePaths[0], y: 0 }];
  let prevPixels: Uint8Array = firstPix.get_pixels();
  let curY = 0;
  let skippedJumps = 0;
  // Only rows that stayed static between every pair of used frames are safe to crop
  let staticTop = height;
  let staticBottom = height;

  for (let i = 1; i < framePaths.length; i++) {
    const pix = GdkPixbuf.Pixbuf.new_from_file(framePaths[i]);
    if (pix.get_width() !== width || pix.get_height() !== height)
      continue;
    const nextPixels: Uint8Array = pix.get_pixels();
    const stride = pix.get_rowstride();
    const channels = pix.get_n_channels();
    const bands = findStaticBands(prevPixels, nextPixels, width, height, stride, channels);
    const match = findVerticalShift(prevPixels, nextPixels, width, height, stride, channels, bands);

    if (match.zeroDiff < 2.5)
      continue;

    // Report large jumps that could not be aligned instead of silently dropping them
    if (Math.abs(match.dy) < 4 || match.meanDiff > 16) {
      skippedJumps++;
      continue;
    }

    staticTop = Math.min(staticTop, bands.top);
    staticBottom = Math.min(staticBottom, bands.bottom);
    curY += match.dy;
    placements.push({ path: framePaths[i], y: curY });
    prevPixels = nextPixels;
  }

  if (placements.length < 2)
    staticTop = staticBottom = 0;

  const minY = Math.min(...placements.map(p => p.y));
  const lastY = Math.max(...placements.map(p => p.y));
  const maxY = lastY + height;

  const totalHeight = Math.min(MAX_HEIGHT, Math.max(height, maxY - minY));
  const outSurface = new Cairo.ImageSurface(Cairo.Format.ARGB32, width, totalHeight);
  const cr = new Cairo.Context(outSurface);

  try {
    for (const p of placements) {
      const surf = Cairo.ImageSurface.createFromPNG(p.path);
      try {
        // Keep a sticky header only on the topmost frame and a sticky footer only on the last one
        const top = p.y === minY ? 0 : staticTop;
        const bottom = p.y === lastY ? 0 : staticBottom;
        cr.save();
        cr.rectangle(0, p.y - minY + top, width, height - top - bottom);
        cr.clip();
        cr.setSourceSurface(surf, 0, p.y - minY);
        cr.paint();
        cr.restore();
      } finally {
        surf.finish();
      }
    }
    cr.$dispose();
    saveSurfacePng(outSurface, outPath);
  } finally {
    outSurface.finish();
  }

  return {
    path: outPath,
    width,
    height: totalHeight,
    usedFrames: placements.length,
    skippedJumps,
    cropped: maxY - minY > totalHeight,
  };
}

export function listSortedFrames(dirPath: string): string[] {
  const dir = Gio.File.new_for_path(dirPath);
  if (!dir.query_exists(null))
    return [];
  const names: string[] = [];
  const en = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
  let info: any;
  while ((info = en.next_file(null)) !== null) {
    const name = info.get_name();
    if (name.endsWith('.png'))
      names.push(name);
  }
  en.close(null);
  names.sort();
  return names.map(n => GLib.build_filenamev([dirPath, n]));
}
