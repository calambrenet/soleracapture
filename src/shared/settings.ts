import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

/** Opens the extension settings from a standalone process. Null when the extension is not installed. */
export function openSettings(): GioSettingsLike | null {
  try {
    const schemaDir = GLib.build_filenamev([
      GLib.get_user_data_dir(),
      'gnome-shell',
      'extensions',
      'soleracapture@soleralinux.org',
      'schemas',
    ]);
    const src = GLib.file_test(schemaDir, GLib.FileTest.IS_DIR)
      ? Gio.SettingsSchemaSource.new_from_directory(schemaDir, Gio.SettingsSchemaSource.get_default(), false)
      : Gio.SettingsSchemaSource.get_default();
    const schema = src?.lookup('org.gnome.shell.extensions.soleracapture', true);
    return schema ? new Gio.Settings({ settings_schema: schema }) : null;
  } catch {
    return null;
  }
}
