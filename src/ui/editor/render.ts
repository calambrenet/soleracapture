import Cairo from 'cairo';
import Gdk from 'gi://Gdk?version=4.0';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { atomicWriteBytes, createShmTempPath } from '../../shared/core';
import { _ } from '../../shared/i18n';
import {
  Annotation,
  EditorState,
  getAnnotationBounds,
  parseHexRgba,
  WatermarkConfig,
} from './model';

export function loadImageSurface(imagePath: string): any {
  if (imagePath.toLowerCase().endsWith('.png'))
    return Cairo.ImageSurface.createFromPNG(imagePath);

  // Convert non-PNG images (e.g., JPEG watermarks) cleanly via GdkPixbuf -> /dev/shm PNG
  const pixbuf = GdkPixbuf.Pixbuf.new_from_file(imagePath);
  const tmp = createShmTempPath('soleracapture-wm');
  try {
    pixbuf.savev(tmp, 'png', [], []);
    return Cairo.ImageSurface.createFromPNG(tmp);
  } finally {
    try {
      Gio.File.new_for_path(tmp).delete(null);
    } catch {}
  }
}

function drawMosaic(cr: any, baseSurface: any, ann: Extract<Annotation, { kind: 'mosaic' }>): void {
  const w = Math.max(1, Math.round(ann.width));
  const h = Math.max(1, Math.round(ann.height));
  const block = Math.max(4, ann.blockSize);
  const smallW = Math.max(1, Math.round(w / block));
  const smallH = Math.max(1, Math.round(h / block));

  const small = new Cairo.ImageSurface(Cairo.Format.ARGB32, smallW, smallH);
  const scr = new Cairo.Context(small);
  scr.scale(smallW / w, smallH / h);
  scr.setSourceSurface(baseSurface, -ann.x, -ann.y);
  scr.paint();
  scr.$dispose();

  cr.save();
  cr.rectangle(ann.x, ann.y, w, h);
  cr.clip();
  cr.translate(ann.x, ann.y);
  cr.scale(w / smallW, h / smallH);
  cr.setSourceSurface(small, 0, 0);
  const pat = cr.getSource();
  pat.setFilter(ann.blur ? Cairo.Filter.BILINEAR : Cairo.Filter.NEAREST);
  pat.setExtend(Cairo.Extend.PAD);
  cr.paint();
  cr.restore();
}

function drawAnnotation(cr: any, baseSurface: any, ann: Annotation): void {
  if (ann.kind === 'mosaic') {
    drawMosaic(cr, baseSurface, ann);
    return;
  }
  if (ann.kind === 'spotlight')
    return; // Rendered as unified dimming mask pass

  cr.save();

  switch (ann.kind) {
    case 'rect': {
      const [r, g, b, a] = parseHexRgba(ann.color, 1);
      cr.setSourceRGBA(r, g, b, a);
      cr.setLineWidth(ann.strokeWidth);
      cr.rectangle(
        Math.min(ann.x1, ann.x2),
        Math.min(ann.y1, ann.y2),
        Math.abs(ann.x2 - ann.x1),
        Math.abs(ann.y2 - ann.y1),
      );
      cr.stroke();
      break;
    }
    case 'filled-rect': {
      const [r, g, b, a] = parseHexRgba(ann.color, 1);
      cr.setSourceRGBA(r, g, b, a);
      cr.rectangle(
        Math.min(ann.x1, ann.x2),
        Math.min(ann.y1, ann.y2),
        Math.abs(ann.x2 - ann.x1),
        Math.abs(ann.y2 - ann.y1),
      );
      cr.fill();
      break;
    }
    case 'ellipse': {
      const cx = (ann.x1 + ann.x2) / 2;
      const cy = (ann.y1 + ann.y2) / 2;
      const rx = Math.max(1, Math.abs(ann.x2 - ann.x1) / 2);
      const ry = Math.max(1, Math.abs(ann.y2 - ann.y1) / 2);
      const [r, g, b, a] = parseHexRgba(ann.color, 1);
      cr.setSourceRGBA(r, g, b, a);
      cr.setLineWidth(ann.strokeWidth);
      cr.save();
      cr.translate(cx, cy);
      cr.scale(rx, ry);
      cr.arc(0, 0, 1, 0, Math.PI * 2);
      cr.restore();
      cr.stroke();
      break;
    }
    case 'line': {
      const [r, g, b, a] = parseHexRgba(ann.color, 1);
      cr.setSourceRGBA(r, g, b, a);
      cr.setLineWidth(ann.strokeWidth);
      cr.setLineCap(Cairo.LineCap.ROUND);
      cr.moveTo(ann.x1, ann.y1);
      cr.lineTo(ann.x2, ann.y2);
      cr.stroke();
      break;
    }
    case 'arrow': {
      const [r, g, b, a] = parseHexRgba(ann.color, 1);
      const angle = Math.atan2(ann.y2 - ann.y1, ann.x2 - ann.x1);
      const headLen = Math.max(12, ann.strokeWidth * 4.2);
      cr.setSourceRGBA(r, g, b, a);
      cr.setLineWidth(ann.strokeWidth);
      cr.setLineCap(Cairo.LineCap.ROUND);
      cr.moveTo(ann.x1, ann.y1);
      cr.lineTo(ann.x2 - Math.cos(angle) * headLen * 0.65, ann.y2 - Math.sin(angle) * headLen * 0.65);
      cr.stroke();

      cr.moveTo(ann.x2, ann.y2);
      cr.lineTo(
        ann.x2 - headLen * Math.cos(angle - Math.PI / 6),
        ann.y2 - headLen * Math.sin(angle - Math.PI / 6),
      );
      cr.lineTo(
        ann.x2 - headLen * Math.cos(angle + Math.PI / 6),
        ann.y2 - headLen * Math.sin(angle + Math.PI / 6),
      );
      cr.closePath();
      cr.fill();
      break;
    }
    case 'pen':
    case 'highlighter': {
      if (ann.points.length < 2)
        break;
      const isHi = ann.kind === 'highlighter';
      const [r, g, b, a] = parseHexRgba(ann.color, isHi ? 0.36 : 1);
      if (isHi)
        cr.setOperator(Cairo.Operator.MULTIPLY);
      cr.setSourceRGBA(r, g, b, a);
      cr.setLineWidth(isHi ? Math.max(14, ann.strokeWidth * 4) : ann.strokeWidth);
      cr.setLineCap(Cairo.LineCap.ROUND);
      cr.setLineJoin(Cairo.LineJoin.ROUND);
      cr.moveTo(ann.points[0].x, ann.points[0].y);
      for (let i = 1; i < ann.points.length; i++)
        cr.lineTo(ann.points[i].x, ann.points[i].y);
      cr.stroke();
      break;
    }
    case 'text': {
      cr.selectFontFace('Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);
      cr.setFontSize(ann.fontSize);
      // Subtle dark outline shadow so text stays readable on light or dark captures
      cr.setSourceRGBA(0, 0, 0, 0.65);
      cr.moveTo(ann.x + 1.5, ann.y + 1.5);
      cr.showText(ann.text);
      const [r, g, b, a] = parseHexRgba(ann.color, 1);
      cr.setSourceRGBA(r, g, b, a);
      cr.moveTo(ann.x, ann.y);
      cr.showText(ann.text);
      break;
    }
    case 'counter': {
      const [r, g, b, a] = parseHexRgba(ann.color, 1);
      cr.setSourceRGBA(r, g, b, a);
      cr.arc(ann.x, ann.y, ann.radius, 0, Math.PI * 2);
      cr.fill();
      cr.setSourceRGBA(1, 1, 1, 0.95);
      cr.setLineWidth(2);
      cr.arc(ann.x, ann.y, ann.radius, 0, Math.PI * 2);
      cr.stroke();

      const label = String(ann.num);
      cr.selectFontFace('Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);
      cr.setFontSize(ann.radius * 1.15);
      const ext = cr.textExtents(label);
      cr.setSourceRGBA(1, 1, 1, 1);
      cr.moveTo(ann.x - ext.width / 2 - ext.xBearing, ann.y - ext.height / 2 - ext.yBearing);
      cr.showText(label);
      break;
    }
  }

  cr.restore();
}

function drawWatermark(
  cr: any,
  width: number,
  height: number,
  wm: WatermarkConfig,
  wmSurface: any | null,
): void {
  if (wm.preset === 'none')
    return;

  cr.save();
  const pad = 20;

  if (wm.preset === 'image') {
    if (!wmSurface) {
      cr.restore();
      return;
    }
    const sw = wmSurface.getWidth();
    const sh = wmSurface.getHeight();
    const maxW = width * 0.25;
    const scale = Math.min(1, maxW / Math.max(1, sw));
    const dw = sw * scale;
    const dh = sh * scale;
    const x = wm.corner.endsWith('r') ? width - dw - pad : pad;
    const y = wm.corner.startsWith('b') ? height - dh - pad : pad;
    cr.translate(x, y);
    cr.scale(scale, scale);
    cr.setSourceSurface(wmSurface, 0, 0);
    cr.paintWithAlpha(wm.opacity);
    cr.restore();
    return;
  }

  const lines =
    wm.preset === 'activate-solera'
      ? [_('Activate Solera Linux'), _('Go to Settings to activate Solera.')]
      : [GLib.DateTime.new_now_local().format('%Y-%m-%d %H:%M:%S') || ''];

  cr.selectFontFace('Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.NORMAL);
  const sizes = wm.preset === 'activate-solera' ? [22, 13] : [14];
  let maxTextW = 0;
  let totalH = 0;
  for (let i = 0; i < lines.length; i++) {
    cr.setFontSize(sizes[i]);
    const ext = cr.textExtents(lines[i]);
    maxTextW = Math.max(maxTextW, ext.width);
    totalH += sizes[i] * 1.35;
  }

  const baseX = wm.corner.endsWith('r') ? width - maxTextW - pad : pad;
  let curY = wm.corner.startsWith('b') ? height - totalH - pad + sizes[0] : pad + sizes[0];

  for (let i = 0; i < lines.length; i++) {
    cr.setFontSize(sizes[i]);
    cr.setSourceRGBA(0, 0, 0, wm.opacity * 0.55);
    cr.moveTo(baseX + 1, curY + 1);
    cr.showText(lines[i]);
    cr.setSourceRGBA(1, 1, 1, wm.opacity);
    cr.moveTo(baseX, curY);
    cr.showText(lines[i]);
    curY += sizes[i] * 1.35;
  }

  cr.restore();
}

export function renderEditorScene(
  cr: any,
  baseSurface: any,
  state: EditorState,
  draft: Annotation | null,
  selectedId: number | null,
  wmSurface: any | null,
): void {
  const w = baseSurface.getWidth();
  const h = baseSurface.getHeight();

  cr.setSourceSurface(baseSurface, 0, 0);
  cr.paint();

  const all = draft ? [...state.annotations, draft] : state.annotations;

  // 1. Mosaic / Blur pass first so arrows/text can be drawn cleanly on top
  for (const ann of all) {
    if (ann.kind === 'mosaic')
      drawAnnotation(cr, baseSurface, ann);
  }

  // 2. Unified Spotlight dimming pass
  const spotlights = all.filter(
    (a): a is Extract<Annotation, { kind: 'spotlight' }> => a.kind === 'spotlight',
  );
  if (spotlights.length > 0) {
    cr.save();
    cr.setSourceRGBA(0, 0, 0, 0.58);
    cr.setFillRule(Cairo.FillRule.EVEN_ODD);
    cr.rectangle(0, 0, w, h);
    for (const s of spotlights)
      cr.rectangle(s.x, s.y, s.width, s.height);
    cr.fill();
    cr.restore();
  }

  // 3. Vector annotations
  for (const ann of all) {
    if (ann.kind !== 'mosaic' && ann.kind !== 'spotlight')
      drawAnnotation(cr, baseSurface, ann);
  }

  // 4. Watermark (drawn inside crop bounds if cropped)
  const wmArea = state.crop ?? { x: 0, y: 0, width: w, height: h };
  cr.save();
  cr.translate(wmArea.x, wmArea.y);
  drawWatermark(cr, wmArea.width, wmArea.height, state.watermark, wmSurface);
  cr.restore();

  // 5. Selection highlight (live UI only)
  if (selectedId !== null) {
    const sel = state.annotations.find(a => a.id === selectedId);
    if (sel) {
      const b = getAnnotationBounds(sel);
      cr.save();
      cr.setSourceRGBA(0.96, 0.62, 0.04, 0.95);
      cr.setLineWidth(1.5);
      cr.setDash([6, 4], 0);
      cr.rectangle(b.x - 4, b.y - 4, b.width + 8, b.height + 8);
      cr.stroke();
      cr.restore();
    }
  }
}

/** Cairo's writeToPNG truncates the target first and reports no error, not even on a full disk. */
export function saveSurfacePng(surface: any, outPath: string): string {
  const pixbuf = Gdk.pixbuf_get_from_surface(surface, 0, 0, surface.getWidth(), surface.getHeight());
  const [, bytes] = pixbuf.save_to_bufferv('png', [], []);
  return atomicWriteBytes(outPath, bytes);
}

export function exportAnnotatedPng(
  baseSurface: any,
  state: EditorState,
  outPath: string,
  wmSurface: any | null,
): string {
  const crop = state.crop;
  const outW = Math.max(1, Math.round(crop ? crop.width : baseSurface.getWidth()));
  const outH = Math.max(1, Math.round(crop ? crop.height : baseSurface.getHeight()));

  const outSurface = new Cairo.ImageSurface(Cairo.Format.ARGB32, outW, outH);
  const cr = new Cairo.Context(outSurface);
  if (crop)
    cr.translate(-crop.x, -crop.y);
  renderEditorScene(cr, baseSurface, state, null, null, wmSurface);
  cr.$dispose();

  return saveSurfacePng(outSurface, outPath);
}
