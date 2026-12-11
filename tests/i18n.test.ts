// Needs a locale other than C and the dist folder as argument (see scripts/test.sh)
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { removeDirRecursive } from '../src/shared/core';

const distDir = ARGV[0];
const dataDir = GLib.dir_make_tmp('sc-i18n-XXXXXX');
const extensions = GLib.build_filenamev([dataDir, 'gnome-shell', 'extensions']);
GLib.mkdir_with_parents(extensions, 0o700);
const uuid = 'soleracapture@soleralinux.org';
Gio.File.new_for_path(`${extensions}/${uuid}`).make_symbolic_link(`${distDir}/${uuid}`, null);

function helpOutput(language: string): string {
  const launcher = new Gio.SubprocessLauncher({ flags: Gio.SubprocessFlags.STDOUT_PIPE });
  launcher.setenv('XDG_DATA_HOME', dataDir, true);
  launcher.setenv('LANGUAGE', language, true);
  const [, stdout] = launcher.spawnv([`${distDir}/bin/soleracapture-shot`, '--help']).communicate_utf8(null, null);
  return stdout;
}

try {
  for (const [language, expected] of [['es', 'Uso: soleracapture-shot'], ['en', 'Usage: soleracapture-shot']]) {
    const output = helpOutput(language);
    if (!output.startsWith(expected))
      throw new Error(`FAIL [CLI help in ${language}]: got ${JSON.stringify(output.slice(0, 80))}`);
  }
} finally {
  Gio.File.new_for_path(`${extensions}/${uuid}`).delete(null);
  Gio.File.new_for_path(extensions).delete(null);
  Gio.File.new_for_path(`${dataDir}/gnome-shell`).delete(null);
  removeDirRecursive(dataDir);
}
print('ALL I18N CHECKS PASSED');
