import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import {
  clampOpacity,
  clampZoom,
  createShmTempPath,
  PIN_WINDOW_PREFIX,
  resolveSavePath,
} from '../shared/core';
import { _, fmt } from '../shared/i18n';
import {
  attachFileDragSource,
  copyTextureToClipboard,
  deleteFileQuietly,
  installUiCss,
  notifySavedFile,
  spawnUi,
} from './helpers';
import { createLiveTextOverlay } from './ocr/liveText';

export interface PinOptions {
  imagePath: string;
  isTemp: boolean;
}

export function runPinApp(opts: PinOptions): number {
  const app = new Adw.Application({
    application_id: 'org.soleralinux.Capture.Pin',
    flags: Gio.ApplicationFlags.NON_UNIQUE,
  });

  app.connect('activate', () => {
    installUiCss();

    const texture = Gdk.Texture.new_from_filename(opts.imagePath);
    const natW = Math.max(32, texture.get_width());
    const natH = Math.max(32, texture.get_height());

    // Cap initial pin size so full-screen captures don't cover the whole desktop
    let zoom = clampZoom(Math.min(1.0, 960 / natW, 640 / natH));
    let opacity = 1.0;

    const win = new Gtk.ApplicationWindow({
      application: app,
      title: `${PIN_WINDOW_PREFIX}${GLib.path_get_basename(opts.imagePath)}`,
      decorated: false,
      resizable: true,
    });
    win.add_css_class('soleracapture-pin');

    const applySize = () => {
      const w = Math.max(64, Math.round(natW * zoom));
      const h = Math.max(48, Math.round(natH * zoom));
      win.set_default_size(w, h);
    };
    applySize();

    const overlay = new Gtk.Overlay();

    const picture = new Gtk.Picture({
      paintable: texture,
      can_shrink: true,
      content_fit: Gtk.ContentFit.CONTAIN,
      hexpand: true,
      vexpand: true,
    });
    attachFileDragSource(picture, opts.imagePath, texture);

    // WindowHandle makes the entire borderless pin draggable in Wayland
    const handle = new Gtk.WindowHandle();
    handle.set_child(picture);
    overlay.set_child(handle);

    const badge = new Gtk.Label({
      label: '',
      visible: false,
      halign: Gtk.Align.START,
      valign: Gtk.Align.END,
    });
    badge.add_css_class('soleracapture-badge');

    let badgeTimer = 0;
    const flashBadge = (text: string) => {
      badge.set_label(text);
      badge.visible = true;
      if (badgeTimer)
        GLib.source_remove(badgeTimer);
      badgeTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1600, () => {
        badge.visible = false;
        badgeTimer = 0;
        return GLib.SOURCE_REMOVE;
      });
    };

    const liveText = createLiveTextOverlay(opts.imagePath, natW, natH, flashBadge);
    overlay.add_overlay(liveText.widget);
    overlay.add_overlay(badge);

    const pill = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 2,
      visible: false,
      halign: Gtk.Align.END,
      valign: Gtk.Align.START,
    });
    pill.add_css_class('soleracapture-pill');

    const saveCopy = () => {
      const pictures = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) || GLib.get_home_dir();
      const dest = resolveSavePath('', 'SoleraPin_%Y-%m-%d_%H-%M-%S.png', pictures);
      const destFile = Gio.File.new_for_path(dest);
      const parent = destFile.get_parent();
      if (parent && !parent.query_exists(null))
        parent.make_directory_with_parents(null);
      Gio.File.new_for_path(opts.imagePath).copy(destFile, Gio.FileCopyFlags.OVERWRITE, null, null);
      const base = GLib.path_get_basename(dest);
      flashBadge(fmt(_('Saved: {file}'), { file: base }));
      notifySavedFile('SoleraCapture', fmt(_('Pin saved: {file}'), { file: base }), dest);
    };

    const addPillBtn = (icon: string, tooltip: string, fn: () => void) => {
      const btn = new Gtk.Button({ icon_name: icon, tooltip_text: tooltip, has_frame: false });
      btn.connect('clicked', fn);
      pill.append(btn);
    };

    const openInEditor = () => {
      if (opts.isTemp) {
        const cloned = createShmTempPath('soleracapture-edit');
        Gio.File.new_for_path(opts.imagePath).copy(
          Gio.File.new_for_path(cloned),
          Gio.FileCopyFlags.OVERWRITE,
          null,
          null,
        );
        spawnUi(['--editor', cloned, '--temp']);
      } else {
        spawnUi(['--editor', opts.imagePath]);
      }
    };

    addPillBtn('document-edit-symbolic', _('Edit (E)'), openInEditor);

    const liveTextBtn = new Gtk.ToggleButton({
      icon_name: 'edit-find-symbolic',
      tooltip_text: _('Select text on the image (Live Text / O)'),
      has_frame: false,
    });
    liveTextBtn.connect('toggled', () => liveText.setActive(liveTextBtn.active));
    pill.append(liveTextBtn);

    addPillBtn('edit-copy-symbolic', _('Copy (Ctrl+C)'), () => {
      copyTextureToClipboard(texture);
      flashBadge(_('Copied'));
    });
    addPillBtn('zoom-original-symbolic', _('Size 100% (1)'), () => {
      zoom = 1.0;
      applySize();
      flashBadge('100%');
    });
    addPillBtn('document-save-symbolic', _('Save a copy (Ctrl+S)'), saveCopy);
    addPillBtn('window-close-symbolic', _('Close pin (Esc)'), () => win.close());
    overlay.add_overlay(pill);

    win.set_child(overlay);

    // Show floating controls only on hover
    const motion = new Gtk.EventControllerMotion();
    motion.connect('enter', () => {
      pill.visible = true;
    });
    motion.connect('leave', () => {
      pill.visible = false;
    });
    win.add_controller(motion);

    // Scroll = zoom; Ctrl+Scroll = opacity
    const scroll = new Gtk.EventControllerScroll({
      flags: Gtk.EventControllerScrollFlags.VERTICAL,
    });
    scroll.connect('scroll', (ctrl: any, _dx: number, dy: number) => {
      const state = ctrl.get_current_event_state();
      const step = dy < 0 ? 0.1 : -0.1;
      if (state & Gdk.ModifierType.CONTROL_MASK) {
        opacity = clampOpacity(opacity + step);
        win.set_opacity(opacity);
        flashBadge(fmt(_('Opacity {percent}%'), { percent: Math.round(opacity * 100) }));
      } else {
        zoom = clampZoom(zoom + step);
        applySize();
        flashBadge(`${Math.round(zoom * 100)}%`);
      }
      return true;
    });
    win.add_controller(scroll);

    const keys = new Gtk.EventControllerKey();
    keys.connect('key-pressed', (_c: any, keyval: number, _code: number, state: number) => {
      const ctrl = Boolean(state & Gdk.ModifierType.CONTROL_MASK);
      if (keyval === Gdk.KEY_Escape || keyval === Gdk.KEY_q || keyval === Gdk.KEY_Q) {
        win.close();
        return true;
      }
      if (ctrl && (keyval === Gdk.KEY_c || keyval === Gdk.KEY_C)) {
        if (liveText.isActive())
          liveText.copySelectionOrAll();
        else {
          copyTextureToClipboard(texture);
          flashBadge(_('Copied'));
        }
        return true;
      }
      if (keyval === Gdk.KEY_o || keyval === Gdk.KEY_O) {
        liveTextBtn.set_active(!liveTextBtn.active);
        return true;
      }
      if (ctrl && (keyval === Gdk.KEY_s || keyval === Gdk.KEY_S)) {
        saveCopy();
        return true;
      }
      if (keyval === Gdk.KEY_e || keyval === Gdk.KEY_E) {
        openInEditor();
        return true;
      }
      if (keyval === Gdk.KEY_1) {
        zoom = 1.0;
        applySize();
        flashBadge('100%');
        return true;
      }
      if (keyval === Gdk.KEY_0) {
        opacity = 1.0;
        win.set_opacity(1.0);
        flashBadge(fmt(_('Opacity {percent}%'), { percent: 100 }));
        return true;
      }
      return false;
    });
    win.add_controller(keys);

    win.connect('close-request', () => {
      if (badgeTimer)
        GLib.source_remove(badgeTimer);
      if (opts.isTemp)
        deleteFileQuietly(opts.imagePath);
      return false;
    });

    win.present();
  });

  return app.run([]);
}
