import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import {
  formatSelectedWords,
  OcrResult,
  OcrWord,
  runOcrAsync,
  selectWordsInRect,
} from './engine';
import { errorMessage } from '../../shared/core';
import { _, fmt } from '../../shared/i18n';

export interface LiveTextController {
  widget: any;
  setActive(active: boolean): void;
  isActive(): boolean;
  copySelectionOrAll(): string;
}

/**
 * macOS Live Text style overlay: lets the user drag/click directly over a preview image
 * to select and copy detected OCR text without opening a separate window.
 */
export function createLiveTextOverlay(
  imagePath: string,
  imgWidth: number,
  imgHeight: number,
  onFeedback: (message: string) => void,
): LiveTextController {
  let active = false;
  let loading = false;
  let ocrResult: OcrResult | null = null;
  let selectedWords: OcrWord[] = [];
  let dragBox: { x1: number; y1: number; x2: number; y2: number } | null = null;

  const area = new Gtk.DrawingArea({
    hexpand: true,
    vexpand: true,
    visible: false,
    can_target: false,
  });

  // Compute letterboxed Gtk.Picture (ContentFit.CONTAIN) image rect inside widget
  const getLayout = () => {
    const w = Math.max(1, area.get_width());
    const h = Math.max(1, area.get_height());
    const scale = Math.min(w / Math.max(1, imgWidth), h / Math.max(1, imgHeight));
    const offX = (w - imgWidth * scale) / 2;
    const offY = (h - imgHeight * scale) / 2;
    return { scale, offX, offY };
  };

  const toImg = (wx: number, wy: number) => {
    const { scale, offX, offY } = getLayout();
    return {
      x: (wx - offX) / scale,
      y: (wy - offY) / scale,
    };
  };

  area.set_draw_func((_a: any, cr: any) => {
    if (!active || !ocrResult)
      return;
    const { scale, offX, offY } = getLayout();

    cr.save();
    cr.translate(offX, offY);
    cr.scale(scale, scale);

    // Subtle outlines on all detected words so the user sees selectable text
    for (const w of ocrResult.words) {
      cr.setSourceRGBA(0.96, 0.62, 0.04, 0.14);
      cr.rectangle(w.x, w.y, w.width, w.height);
      cr.fill();
      cr.setSourceRGBA(0.96, 0.62, 0.04, 0.5);
      cr.setLineWidth(1 / scale);
      cr.rectangle(w.x, w.y, w.width, w.height);
      cr.stroke();
    }

    // Highlight selected words in macOS-style blue
    for (const w of selectedWords) {
      cr.setSourceRGBA(0.23, 0.51, 0.96, 0.42);
      cr.rectangle(w.x, w.y, w.width, w.height);
      cr.fill();
    }

    if (dragBox) {
      const rx = Math.min(dragBox.x1, dragBox.x2);
      const ry = Math.min(dragBox.y1, dragBox.y2);
      const rw = Math.abs(dragBox.x2 - dragBox.x1);
      const rh = Math.abs(dragBox.y2 - dragBox.y1);
      cr.setSourceRGBA(0.23, 0.51, 0.96, 0.16);
      cr.rectangle(rx, ry, rw, rh);
      cr.fill();
      cr.setSourceRGBA(0.23, 0.51, 0.96, 0.85);
      cr.setLineWidth(1.5 / scale);
      cr.rectangle(rx, ry, rw, rh);
      cr.stroke();
    }

    cr.restore();
  });

  let startPt = { x: 0, y: 0 };
  const drag = new Gtk.GestureDrag();
  drag.connect('drag-begin', (_g: any, sx: number, sy: number) => {
    if (!active || !ocrResult)
      return;
    startPt = toImg(sx, sy);
    dragBox = { x1: startPt.x, y1: startPt.y, x2: startPt.x, y2: startPt.y };
    selectedWords = selectWordsInRect(ocrResult.words, startPt.x, startPt.y, startPt.x, startPt.y);
    area.queue_draw();
  });
  drag.connect('drag-update', (_g: any, ox: number, oy: number) => {
    if (!active || !ocrResult || !dragBox)
      return;
    const { scale } = getLayout();
    dragBox.x2 = startPt.x + ox / scale;
    dragBox.y2 = startPt.y + oy / scale;
    selectedWords = selectWordsInRect(
      ocrResult.words,
      dragBox.x1,
      dragBox.y1,
      dragBox.x2,
      dragBox.y2,
    );
    area.queue_draw();
  });
  drag.connect('drag-end', () => {
    if (!active || !ocrResult)
      return;
    dragBox = null;
    area.queue_draw();
    const text = formatSelectedWords(selectedWords);
    if (text) {
      Gdk.Display.get_default().get_clipboard().set(text);
      onFeedback(fmt(_('Copied: {text}'), { text: text.length > 36 ? `${text.slice(0, 36)}…` : text }));
    }
  });
  area.add_controller(drag);

  const ensureLoaded = () => {
    if (ocrResult || loading)
      return;
    loading = true;
    onFeedback(_('Analyzing text (OCR)…'));
    runOcrAsync(imagePath)
      .then(res => {
        loading = false;
        ocrResult = res;
        area.queue_draw();
        if (res.words.length > 0) {
          onFeedback(fmt(_('Text ready ({count} words) · Drag to copy'), { count: res.words.length }));
        } else if (res.text) {
          // HTTP Vision backends without bounding boxes copy full text directly
          Gdk.Display.get_default().get_clipboard().set(res.text);
          onFeedback(_('OCR text copied to the clipboard'));
        } else {
          onFeedback(_('No text was found in the image'));
        }
      })
      .catch(err => {
        loading = false;
        onFeedback(errorMessage(err));
      });
  };

  return {
    widget: area,
    isActive: () => active,
    setActive(next: boolean) {
      active = next;
      area.visible = next;
      area.set_can_target(next);
      area.set_cursor_from_name(next ? 'text' : null);
      if (next) {
        ensureLoaded();
      } else {
        selectedWords = [];
        dragBox = null;
      }
      area.queue_draw();
    },
    copySelectionOrAll(): string {
      const text =
        selectedWords.length > 0
          ? formatSelectedWords(selectedWords)
          : (ocrResult?.text || '');
      if (text) {
        Gdk.Display.get_default().get_clipboard().set(text);
        onFeedback(_('Text copied to the clipboard'));
      }
      return text;
    },
  };
}
