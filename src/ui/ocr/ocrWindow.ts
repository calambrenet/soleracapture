import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';
import { deleteFileQuietly, errorMessage } from '../../shared/core';
import { installUiCss } from '../helpers';
import { loadImageSurface } from '../editor/render';
import { OcrResult, runOcrAsync } from './engine';
import { _, fmt } from '../../shared/i18n';

export interface OcrWindowOptions {
  imagePath: string;
  isTemp: boolean;
}

export function runOcrApp(opts: OcrWindowOptions): number {
  const app = new Adw.Application({
    application_id: 'org.soleralinux.Capture.Ocr',
    flags: Gio.ApplicationFlags.NON_UNIQUE,
  });

  app.connect('activate', () => {
    installUiCss();

    const baseSurface = loadImageSurface(opts.imagePath);
    const imgW = baseSurface.getWidth();
    const imgH = baseSurface.getHeight();
    let result: OcrResult | null = null;
    let closed = false;

    const win = new Adw.ApplicationWindow({
      application: app,
      title: 'SoleraCapture — OCR',
      default_width: 900,
      default_height: 620,
    });

    const toastOverlay = new Adw.ToastOverlay();
    const notifyToast = (msg: string) => toastOverlay.add_toast(new Adw.Toast({ title: msg, timeout: 2 }));

    const toolbarView = new Adw.ToolbarView();
    const header = new Adw.HeaderBar();

    const statusLabel = new Gtk.Label({ label: _('Analyzing text (OCR)…') });
    statusLabel.add_css_class('dim-label');
    header.pack_start(statusLabel);

    const copyBtn = new Gtk.Button({ label: _('Copy all'), tooltip_text: _('Copy the extracted text (Ctrl+C)') });
    copyBtn.add_css_class('suggested-action');
    header.pack_end(copyBtn);
    toolbarView.add_top_bar(header);

    const paned = new Gtk.Paned({ orientation: Gtk.Orientation.HORIZONTAL, wide_handle: true });

    // Left: image with detected word bounding boxes (click a word to copy it)
    let viewScale = 1;
    let viewOffX = 0;
    let viewOffY = 0;
    const canvas = new Gtk.DrawingArea({ hexpand: true, vexpand: true, content_width: 480 });
    canvas.set_draw_func((_a: any, cr: any, w: number, h: number) => {
      cr.setSourceRGBA(0.09, 0.1, 0.12, 1);
      cr.rectangle(0, 0, w, h);
      cr.fill();

      const pad = 12;
      viewScale = Math.min((w - pad * 2) / imgW, (h - pad * 2) / imgH, 1.5);
      viewOffX = Math.round((w - imgW * viewScale) / 2);
      viewOffY = Math.round((h - imgH * viewScale) / 2);

      cr.save();
      cr.translate(viewOffX, viewOffY);
      cr.scale(viewScale, viewScale);
      cr.setSourceSurface(baseSurface, 0, 0);
      cr.paint();

      if (result) {
        for (const word of result.words) {
          cr.setSourceRGBA(0.96, 0.62, 0.04, 0.18);
          cr.rectangle(word.x, word.y, word.width, word.height);
          cr.fill();
          cr.setSourceRGBA(0.96, 0.62, 0.04, 0.78);
          cr.setLineWidth(1 / viewScale);
          cr.rectangle(word.x, word.y, word.width, word.height);
          cr.stroke();
        }
      }
      cr.restore();
    });

    const click = new Gtk.GestureClick();
    click.connect('pressed', (_g: any, _n: number, x: number, y: number) => {
      if (!result)
        return;
      const ix = (x - viewOffX) / viewScale;
      const iy = (y - viewOffY) / viewScale;
      const hit = result.words.find(
        w => ix >= w.x && ix <= w.x + w.width && iy >= w.y && iy <= w.y + w.height,
      );
      if (hit) {
        Gdk.Display.get_default().get_clipboard().set(hit.text);
        notifyToast(fmt(_('Copied: {text}'), { text: hit.text }));
      }
    });
    canvas.add_controller(click);
    paned.set_start_child(canvas);

    // Right: editable extracted text view
    const textView = new Gtk.TextView({
      wrap_mode: Gtk.WrapMode.WORD_CHAR,
      top_margin: 12,
      bottom_margin: 12,
      left_margin: 12,
      right_margin: 12,
    });
    textView.get_buffer().set_text(_('Analyzing image…'), -1);
    const scroller = new Gtk.ScrolledWindow({ child: textView, min_content_width: 320 });
    paned.set_end_child(scroller);

    const copyAll = () => {
      const buf = textView.get_buffer();
      const text = buf.get_text(buf.get_start_iter(), buf.get_end_iter(), false);
      Gdk.Display.get_default().get_clipboard().set(text);
      notifyToast(_('Text copied to the clipboard'));
    };
    copyBtn.connect('clicked', copyAll);

    const keys = new Gtk.EventControllerKey();
    keys.connect('key-pressed', (_c: any, keyval: number) => {
      if (keyval === Gdk.KEY_Escape) {
        win.close();
        return true;
      }
      return false;
    });
    win.add_controller(keys);

    toolbarView.set_content(paned);
    toastOverlay.set_child(toolbarView);
    win.set_content(toastOverlay);

    win.connect('close-request', () => {
      closed = true;
      if (opts.isTemp)
        deleteFileQuietly(opts.imagePath);
      return false;
    });

    win.present();

    runOcrAsync(opts.imagePath)
      .then(res => {
        if (closed)
          return;
        result = res;
        statusLabel.set_label(
          fmt(
            res.cached
              ? _('{engine} · {ms} ms · {count} words (cached)')
              : _('{engine} · {ms} ms · {count} words'),
            { engine: res.engine, ms: res.latencyMs, count: res.words.length },
          ),
        );
        textView.get_buffer().set_text(res.text || _('(No text found)'), -1);
        canvas.queue_draw();
      })
      .catch(err => {
        if (closed)
          return;
        statusLabel.set_label(_('OCR error'));
        textView.get_buffer().set_text(`Error: ${errorMessage(err)}`, -1);
      });
  });

  return app.run([]);
}
