import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import { DBUS_NAME, DBUS_PATH, resolveSavePath, resolveUiBinary } from '../shared/core';
import { openSettings } from '../shared/settings';

const UI_CSS = `
window.soleracapture-card {
  background-color: rgba(20, 22, 26, 0.94);
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 12px;
  color: #f3f4f6;
}
window.soleracapture-pin {
  background-color: #14161a;
  border: 2px solid rgba(245, 158, 11, 0.72);
  border-radius: 8px;
}
.soleracapture-bar {
  padding: 4px 6px;
  background-color: rgba(16, 18, 22, 0.92);
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  border-bottom-left-radius: 11px;
  border-bottom-right-radius: 11px;
}
.soleracapture-pill {
  background-color: rgba(16, 18, 22, 0.86);
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 999px;
  padding: 2px 6px;
  margin: 8px;
}
.soleracapture-badge {
  background-color: rgba(16, 18, 22, 0.86);
  color: #f8fafc;
  font-family: monospace;
  font-size: 11px;
  font-weight: 700;
  border-radius: 6px;
  padding: 3px 8px;
  margin: 8px;
}
.soleracapture-thumb-frame {
  border-radius: 8px;
  margin: 6px 6px 2px 6px;
}
`;

export function installUiCss(): void {
  const provider = new Gtk.CssProvider();
  provider.load_from_string(UI_CSS);
  const display = Gdk.Display.get_default();
  if (display) {
    Gtk.StyleContext.add_provider_for_display(
      display,
      provider,
      Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION,
    );
  }
}

export function copyTextureToClipboard(texture: any): void {
  Gdk.Display.get_default().get_clipboard().set_texture(texture);
}

export function attachFileDragSource(widget: any, imagePath: string, texture: any): void {
  const drag = new Gtk.DragSource({ actions: Gdk.DragAction.COPY });
  drag.connect('prepare', () => {
    const file = Gio.File.new_for_path(imagePath);
    const fileProvider = Gdk.ContentProvider.new_for_value(file);
    const texProvider = Gdk.ContentProvider.new_for_value(texture);
    return Gdk.ContentProvider.new_union([fileProvider, texProvider]);
  });
  drag.connect('drag-begin', (_src: any, gdkDrag: any) => {
    drag.set_icon(texture, 0, 0);
    void gdkDrag;
  });
  widget.add_controller(drag);
}

export function spawnUi(args: string[]): void {
  Gio.Subprocess.new([resolveUiBinary(), ...args], Gio.SubprocessFlags.NONE);
}

/** Free path in the folder chosen in Preferences. The template defaults to the one chosen there too. */
export function defaultSavePath(template?: string): string {
  const settings = openSettings();
  return resolveSavePath(
    settings?.get_string('save-dir') ?? '',
    template ?? settings?.get_string('filename-template') ?? '',
    GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) || GLib.get_home_dir(),
  );
}

export function deleteFileQuietly(path: string): void {
  try {
    Gio.File.new_for_path(path).delete(null);
  } catch {}
}

export function sendDesktopNotification(title: string, body: string, icon = 'camera-video-symbolic'): void {
  try {
    Gio.DBus.session.call_sync(
      'org.freedesktop.Notifications',
      '/org/freedesktop/Notifications',
      'org.freedesktop.Notifications',
      'Notify',
      new GLib.Variant('(susssasa{sv}i)', [
        'SoleraCapture',
        0,
        icon,
        title,
        body,
        [],
        {},
        4000,
      ]),
      new GLib.VariantType('(u)'),
      Gio.DBusCallFlags.NONE,
      2000,
      null,
    );
  } catch {}
}

export function notifySavedFile(title: string, body: string, filePath: string, icon = 'camera-photo-symbolic'): void {
  // Delegate to the always-running GNOME Shell extension so the "Abrir" button works even after soleracapture-ui exits
  try {
    Gio.DBus.session.call_sync(
      DBUS_NAME,
      DBUS_PATH,
      DBUS_NAME,
      'NotifySaved',
      new GLib.Variant('(sss)', [title, body, filePath]),
      null,
      Gio.DBusCallFlags.NONE,
      2000,
      null,
    );
    return;
  } catch {
    sendDesktopNotification(title, body, icon);
  }
}
