import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import { createShmTempPath, THUMB_WINDOW_PREFIX } from '../shared/core';
import { _ } from '../shared/i18n';
import {
  attachFileDragSource,
  copyTextureToClipboard,
  deleteFileQuietly,
  installUiCss,
  spawnUi,
} from './helpers';
import { createLiveTextOverlay } from './ocr/liveText';

export interface ThumbnailOptions {
  imagePath: string;
  timeoutSec: number;
  isTemp: boolean;
}

export function runThumbnailApp(opts: ThumbnailOptions): number {
  const app = new Adw.Application({
    application_id: 'org.soleralinux.Capture.Thumbnail',
    flags: Gio.ApplicationFlags.NON_UNIQUE,
  });

  app.connect('activate', () => {
    installUiCss();

    const texture = Gdk.Texture.new_from_filename(opts.imagePath);
    const natW = Math.max(1, texture.get_width());
    const natH = Math.max(1, texture.get_height());
    const scale = Math.min(300 / natW, 185 / natH, 1);
    const viewW = Math.max(160, Math.round(natW * scale));
    const viewH = Math.max(96, Math.round(natH * scale));

    const win = new Gtk.ApplicationWindow({
      application: app,
      title: `${THUMB_WINDOW_PREFIX}${GLib.path_get_basename(opts.imagePath)}`,
      decorated: false,
      resizable: false,
    });
    win.add_css_class('soleracapture-card');

    const root = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 2 });

    const previewOverlay = new Gtk.Overlay();
    const picture = new Gtk.Picture({
      paintable: texture,
      can_shrink: true,
      content_fit: Gtk.ContentFit.CONTAIN,
      width_request: viewW,
      height_request: viewH,
    });
    picture.add_css_class('soleracapture-thumb-frame');
    picture.set_tooltip_text(_('Drag to drop into another app'));
    attachFileDragSource(picture, opts.imagePath, texture);
    previewOverlay.set_child(picture);

    const statusBadge = new Gtk.Label({
      label: '',
      visible: false,
      halign: Gtk.Align.CENTER,
      valign: Gtk.Align.END,
      ellipsize: 3, // Pango.EllipsizeMode.END
      max_width_chars: 36,
    });
    statusBadge.add_css_class('soleracapture-badge');

    let badgeTimer = 0;
    const flashStatus = (msg: string) => {
      statusBadge.set_label(msg);
      statusBadge.visible = true;
      if (badgeTimer)
        GLib.source_remove(badgeTimer);
      badgeTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2600, () => {
        statusBadge.visible = false;
        badgeTimer = 0;
        return GLib.SOURCE_REMOVE;
      });
    };

    const liveText = createLiveTextOverlay(opts.imagePath, natW, natH, flashStatus);
    previewOverlay.add_overlay(liveText.widget);
    previewOverlay.add_overlay(statusBadge);
    root.append(previewOverlay);

    const bar = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 4,
      halign: Gtk.Align.CENTER,
    });
    bar.add_css_class('soleracapture-bar');

    let timerId = 0;
    const stopTimer = () => {
      if (timerId) {
        GLib.source_remove(timerId);
        timerId = 0;
      }
    };
    const startTimer = () => {
      stopTimer();
      if (opts.timeoutSec > 0 && !liveText.isActive()) {
        timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, opts.timeoutSec, () => {
          timerId = 0;
          win.close();
          return GLib.SOURCE_REMOVE;
        });
      }
    };

    const addBtn = (icon: string, tooltip: string, onClick: (btn: any) => void) => {
      const btn = new Gtk.Button({
        icon_name: icon,
        tooltip_text: tooltip,
        has_frame: false,
      });
      btn.connect('clicked', () => onClick(btn));
      bar.append(btn);
      return btn;
    };

    const launchChildMode = (flag: '--editor' | '--pin' | '--ocr') => {
      let targetPath = opts.imagePath;
      const args: string[] = [flag];
      if (opts.isTemp) {
        targetPath = createShmTempPath(`soleracapture-${flag.slice(2)}`);
        Gio.File.new_for_path(opts.imagePath).copy(
          Gio.File.new_for_path(targetPath),
          Gio.FileCopyFlags.OVERWRITE,
          null,
          null,
        );
        args.push(targetPath, '--temp');
      } else {
        args.push(targetPath);
      }
      spawnUi(args);
      win.close();
    };

    addBtn('document-edit-symbolic', _('Edit and annotate'), () => launchChildMode('--editor'));

    // macOS Live Text toggle directly on the preview image (no separate window needed)
    const liveTextBtn = new Gtk.ToggleButton({
      icon_name: 'edit-find-symbolic',
      tooltip_text: _('Select text directly on the image (Live Text / OCR)'),
      has_frame: false,
    });
    liveTextBtn.connect('toggled', () => {
      liveText.setActive(liveTextBtn.active);
      if (liveTextBtn.active)
        stopTimer();
      else
        startTimer();
    });
    bar.append(liveTextBtn);

    addBtn('edit-copy-symbolic', _('Copy to clipboard'), btn => {
      copyTextureToClipboard(texture);
      btn.set_icon_name('emblem-ok-symbolic');
      GLib.timeout_add(GLib.PRIORITY_DEFAULT, 900, () => {
        btn.set_icon_name('edit-copy-symbolic');
        return GLib.SOURCE_REMOVE;
      });
    });

    addBtn('view-pin-symbolic', _('Pin to screen'), () => launchChildMode('--pin'));

    if (!opts.isTemp) {
      addBtn('document-open-symbolic', _('Open image'), () => {
        Gio.AppInfo.launch_default_for_uri(Gio.File.new_for_path(opts.imagePath).get_uri(), null);
        win.close();
      });

      addBtn('user-trash-symbolic', _('Move capture to trash'), () => {
        try {
          Gio.File.new_for_path(opts.imagePath).trash(null);
        } catch {
          deleteFileQuietly(opts.imagePath);
        }
        win.close();
      });
    }

    addBtn('window-close-symbolic', _('Close (Esc)'), () => win.close());

    root.append(bar);
    win.set_child(root);

    // Pause auto-dismiss while hovering over the thumbnail
    const motion = new Gtk.EventControllerMotion();
    motion.connect('enter', () => stopTimer());
    motion.connect('leave', () => startTimer());
    win.add_controller(motion);

    const keys = new Gtk.EventControllerKey();
    keys.connect('key-pressed', (_c: any, keyval: number, _code: number, state: number) => {
      const ctrl = Boolean(state & Gdk.ModifierType.CONTROL_MASK);
      if (keyval === Gdk.KEY_Escape) {
        if (liveText.isActive()) {
          liveTextBtn.set_active(false);
          return true;
        }
        win.close();
        return true;
      }
      if (ctrl && (keyval === Gdk.KEY_c || keyval === Gdk.KEY_C) && liveText.isActive()) {
        liveText.copySelectionOrAll();
        return true;
      }
      return false;
    });
    win.add_controller(keys);

    win.connect('close-request', () => {
      stopTimer();
      if (badgeTimer)
        GLib.source_remove(badgeTimer);
      if (opts.isTemp)
        deleteFileQuietly(opts.imagePath);
      return false;
    });

    win.present();
    startTimer();
  });

  return app.run([]);
}
