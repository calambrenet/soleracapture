import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export type ExportColorMode = 'sdr-png' | 'hdr-heic' | 'hdr-avif';

export function replaceExtension(filePath: string, mode: ExportColorMode): string {
  const ext = mode === 'hdr-heic' ? '.heic' : mode === 'hdr-avif' ? '.avif' : '.png';
  return /\.(png|heic|avif|jpe?g)$/i.test(filePath)
    ? filePath.replace(/\.(png|heic|avif|jpe?g)$/i, ext)
    : `${filePath}${ext}`;
}

export function hasHeifEncoder(): boolean {
  return Boolean(GLib.find_program_in_path('heif-enc'));
}

/**
 * Exports a rendered PNG into SDR PNG or 10-bit Rec.2020 PQ HDR HEIC/AVIF using libheif's heif-enc.
 * shortcut: encodes 10-bit BT.2020 PQ via heif-enc; upgrade to 16f Mutter capture + ISO 21496-1 gain map once Shell.Screenshot exposes float streams.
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
    throw new Error('Se requiere «libheif» (heif-enc) para exportar en HDR HEIC / AVIF');

  const outFile = Gio.File.new_for_path(finalPath);
  const parent = outFile.get_parent();
  if (parent && !parent.query_exists(null))
    parent.make_directory_with_parents(null);

  const args = [heifEnc];
  if (mode === 'hdr-avif')
    args.push('-A');
  args.push(
    '-q',
    '90',
    '--bit-depth',
    '10',
    '--colour_primaries',
    '9',
    '--transfer_characteristic',
    '16',
    '--matrix_coefficients',
    '9',
    '--full_range_flag',
    '1',
    '-o',
    finalPath,
    sourcePng,
  );

  const proc = Gio.Subprocess.new(args, Gio.SubprocessFlags.STDERR_PIPE);
  const [, , stderr] = proc.communicate_utf8(null, null);
  if (!proc.get_successful())
    throw new Error(`heif-enc falló al exportar ${mode}: ${(stderr || '').trim()}`);

  return finalPath;
}
