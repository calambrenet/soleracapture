import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { _, fmt } from '../../shared/i18n';

export type ExportColorMode = 'sdr-png' | 'sdr-heic' | 'sdr-avif';

export function replaceExtension(filePath: string, mode: ExportColorMode): string {
  const ext = mode === 'sdr-heic' ? '.heic' : mode === 'sdr-avif' ? '.avif' : '.png';
  return /\.(png|heic|avif|jpe?g)$/i.test(filePath)
    ? filePath.replace(/\.(png|heic|avif|jpe?g)$/i, ext)
    : `${filePath}${ext}`;
}

export function hasHeifEncoder(): boolean {
  return Boolean(GLib.find_program_in_path('heif-enc'));
}

/**
 * Exports a rendered SDR PNG into PNG, HEIC (SDR), or AVIF (SDR) via libheif's heif-enc.
 * Preserves accurate sRGB colorimetry instead of mis-tagging 8-bit sRGB pixels as HDR BT.2020 PQ.
 */
export function convertExportColorMode(sourcePng: string, destPath: string, mode: ExportColorMode): string {
  const finalPath = replaceExtension(destPath, mode);
  if (mode === 'sdr-png') {
    if (sourcePng !== finalPath) {
      Gio.File.new_for_path(sourcePng).copy(
        Gio.File.new_for_path(finalPath),
        Gio.FileCopyFlags.OVERWRITE,
        null,
        null,
      );
    }
    return finalPath;
  }

  const heifEnc = GLib.find_program_in_path('heif-enc');
  if (!heifEnc)
    throw new Error(_('libheif (heif-enc) is required to export HEIC / AVIF'));

  const outFile = Gio.File.new_for_path(finalPath);
  const parent = outFile.get_parent();
  if (parent && !parent.query_exists(null))
    parent.make_directory_with_parents(null);

  const args = [heifEnc];
  if (mode === 'sdr-avif')
    args.push('-A');
  args.push('-q', '90', '-o', finalPath, sourcePng);

  const proc = Gio.Subprocess.new(args, Gio.SubprocessFlags.STDERR_PIPE);
  const [, , stderr] = proc.communicate_utf8(null, null);
  if (!proc.get_successful())
    throw new Error(fmt(_('heif-enc could not export the image: {details}'), { details: (stderr || '').trim() }));

  return finalPath;
}
