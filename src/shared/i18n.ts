import * as Gettext from 'gettext';
import GLib from 'gi://GLib';

export const GETTEXT_DOMAIN = 'soleracapture';
const EXTENSION_UUID = 'soleracapture@soleralinux.org';

/**
 * Binds the catalog for the standalone UI processes. Inside gnome-shell and the
 * preferences process, ExtensionBase already does this from "gettext-domain".
 */
export function bindUiTranslations(): void {
  const candidates = [
    GLib.build_filenamev([GLib.get_user_data_dir(), 'gnome-shell', 'extensions', EXTENSION_UUID, 'locale']),
    ...GLib.get_system_data_dirs().map((dir: string) =>
      GLib.build_filenamev([dir, 'gnome-shell', 'extensions', EXTENSION_UUID, 'locale']),
    ),
  ];
  const localeDir = candidates.find(dir => GLib.file_test(dir, GLib.FileTest.IS_DIR));
  if (localeDir)
    Gettext.bindtextdomain(GETTEXT_DOMAIN, localeDir);
}

/** Translates an English source string. */
export function _(msgid: string): string {
  return Gettext.dgettext(GETTEXT_DOMAIN, msgid);
}

/** Marks a string for extraction without translating it (module-level constants). */
export function N_(msgid: string): string {
  return msgid;
}

/** Replaces {name} placeholders in an already translated string. */
export function fmt(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) =>
    key in values ? String(values[key]) : whole,
  );
}

export function formatMenuLabel(base: string, accelLabel: string): string {
  return accelLabel ? `${base} (${accelLabel})` : base;
}
