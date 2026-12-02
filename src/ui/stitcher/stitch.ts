import Cairo from 'cairo';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export interface ShiftMatch {
  dy: number;
  meanDiff: number;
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
): ShiftMatch {
  const marginY = Math.min(Math.floor(height * 0.12), 48);
  const marginX = Math.min(Math.floor(width * 0.08), 32);
  const sampleStepX = Math.max(1, Math.floor((width - marginX * 2) / 48));
  const sampleStepY = Math.max(1, Math.floor(height / 80));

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
    const startNext = Math.max(marginY, marginY - dy);
    const endNext = Math.min(height - marginY, height - marginY - dy);
    const overlap = endNext - startNext;
    if (overlap < Math.max(16, Math.floor(height * 0.18)))
      return 255;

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
    return { dy: 0, meanDiff: zeroDiff };

  const maxShift = Math.floor(height * 0.78);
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

  return { dy: bestDy, meanDiff: bestDiff };
}

export function stitchFramesToPng(framePaths: string[], outPath: string): { path: string; width: number; height: number; usedFrames: number } {
  if (framePaths.length === 0)
    throw new Error('No hay fotogramas para unir');

  const firstPix = GdkPixbuf.Pixbuf.new_from_file(framePaths[0]);
  const width = firstPix.get_width();
  const height = firstPix.get_height();

  const placements: Array<{ path: string; y: number }> = [{ path: framePaths[0], y: 0 }];
  let prevPixels: Uint8Array = firstPix.get_pixels();
  let curY = 0;

  for (let i = 1; i < framePaths.length; i++) {
    const pix = GdkPixbuf.Pixbuf.new_from_file(framePaths[i]);
    if (pix.get_width() !== width || pix.get_height() !== height)
      continue;
    const nextPixels: Uint8Array = pix.get_pixels();
    const match = findVerticalShift(
      prevPixels,
      nextPixels,
      width,
      height,
      pix.get_rowstride(),
      pix.get_n_channels(),
    );

    // Skip unchanged or low-confidence jumps
    if (Math.abs(match.dy) < 4 || match.meanDiff > 28)
      continue;

    curY += match.dy;
    placements.push({ path: framePaths[i], y: curY });
    prevPixels = nextPixels;
  }

  let minY = 0;
  let maxY = height;
  for (const p of placements) {
    if (p.y < minY) minY = p.y;
    if (p.y + height > maxY) maxY = p.y + height;
  }

  const totalHeight = Math.min(32000, Math.max(height, maxY - minY));
  const outSurface = new Cairo.ImageSurface(Cairo.Format.ARGB32, width, totalHeight);
  const cr = new Cairo.Context(outSurface);

  for (const p of placements) {
    const surf = Cairo.ImageSurface.createFromPNG(p.path);
    cr.setSourceSurface(surf, 0, p.y - minY);
    cr.paint();
  }
  cr.$dispose();

  const outFile = Gio.File.new_for_path(outPath);
  const parent = outFile.get_parent();
  if (parent && !parent.query_exists(null))
    parent.make_directory_with_parents(null);
  outSurface.writeToPNG(outPath);

  return { path: outPath, width, height: totalHeight, usedFrames: placements.length };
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

export function removeDirRecursive(dirPath: string): void {
  try {
    const dir = Gio.File.new_for_path(dirPath);
    if (!dir.query_exists(null))
      return;
    const en = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    let info: any;
    while ((info = en.next_file(null)) !== null)
      dir.get_child(info.get_name()).delete(null);
    en.close(null);
    dir.delete(null);
  } catch {}
}
