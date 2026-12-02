import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import { createShmTempPath, THUMB_WINDOW_PREFIX } from '../shared/core';
import {
  attachFileDragSource,
  copyTextureToClipboard,
  deleteFileQuietly,
  installUiCss,
  spawnUi,
} from './helpers';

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

    const picture = new Gtk.Picture({
      paintable: texture,
      can_shrink: true,
      content_fit: Gtk.ContentFit.CONTAIN,
      width_request: viewW,
      height_request: viewH,
    });
    picture.add_css_class('soleracapture-thumb-frame');
    picture.set_tooltip_text('Arrastra para soltar en otra app');
    attachFileDragSource(picture, opts.imagePath, texture);
    root.append(picture);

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
      if (opts.timeoutSec > 0) {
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

    const launchChildMode = (flag: '--editor' | '--pin') => {
      let targetPath = opts.imagePath;
      const args: string[] = [flag];
      if (opts.isTemp) {
        targetPath = createShmTempPath(flag === '--pin' ? 'soleracapture-pin' : 'soleracapture-edit');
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

    addBtn('document-edit-symbolic', 'Editar y anotar', () => launchChildMode('--editor'));

    addBtn('edit-copy-symbolic', 'Copiar al portapapeles', btn => {
      copyTextureToClipboard(texture);
      btn.set_icon_name('emblem-ok-symbolic');
      GLib.timeout_add(GLib.PRIORITY_DEFAULT, 900, () => {
        btn.set_icon_name('edit-copy-symbolic');
        return GLib.SOURCE_REMOVE;
      });
    });

    addBtn('view-pin-symbolic', 'Fijar en pantalla (Pin)', () => launchChildMode('--pin'));

    if (!opts.isTemp) {
      addBtn('document-open-symbolic', 'Abrir imagen', () => {
        Gio.AppInfo.launch_default_for_uri(Gio.File.new_for_path(opts.imagePath).get_uri(), null);
        win.close();
      });

      addBtn('user-trash-symbolic', 'Eliminar captura', () => {
        deleteFileQuietly(opts.imagePath);
        win.close();
      });
    }

    addBtn('window-close-symbolic', 'Cerrar (Esc)', () => win.close());

    root.append(bar);
    win.set_child(root);

    // Pause auto-dismiss while hovering over the thumbnail
    const motion = new Gtk.EventControllerMotion();
    motion.connect('enter', () => stopTimer());
    motion.connect('leave', () => startTimer());
    win.add_controller(motion);

    const keys = new Gtk.EventControllerKey();
    keys.connect('key-pressed', (_c: any, keyval: number) => {
      if (keyval === Gdk.KEY_Escape) {
        win.close();
        return true;
      }
      return false;
    });
    win.add_controller(keys);

    win.connect('close-request', () => {
      stopTimer();
      if (opts.isTemp)
        deleteFileQuietly(opts.imagePath);
      return false;
    });

    win.present();
    startTimer();
  });

  return app.run([]);
}
