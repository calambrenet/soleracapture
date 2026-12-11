import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { ensureUniquePath } from '../../shared/core';
import { _, fmt } from '../../shared/i18n';

// "<output>.<pid>.part.mkv": the pid tells a live recording from an interrupted one
const STAGING_PATTERN = /^(.+)\.(\d+)\.part\.mkv$/;

export interface RecoveredRecording {
  path: string;
  /** False when ffmpeg could not rebuild the MP4 and the raw MKV was kept instead. */
  remuxed: boolean;
}

export function hasFfmpeg(): boolean {
  return Boolean(GLib.find_program_in_path('ffmpeg'));
}

export function getFileSize(path: string): number {
  try {
    return Gio.File.new_for_path(path)
      .query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null)
      .get_size();
  } catch {
    return 0;
  }
}

function deleteIfExists(path: string): void {
  try {
    Gio.File.new_for_path(path).delete(null);
  } catch {}
}

export function runSubprocessAsync(args: string[]): Promise<{ ok: boolean; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = Gio.Subprocess.new(args, Gio.SubprocessFlags.STDERR_PIPE);
    proc.communicate_utf8_async(null, null, (_p: any, res: any) => {
      try {
        const [, , stderr] = proc.communicate_utf8_finish(res);
        resolve({ ok: proc.get_successful(), stderr: stderr || '' });
      } catch (err) {
        reject(err);
      }
    });
  });
}

export function getStagingMkvPath(
  outputPath: string,
  pid: number = new Gio.Credentials().get_unix_pid(),
): string {
  return `${outputPath}.${pid}.part.mkv`;
}

export function parseStagingMkvPath(path: string): { outputPath: string; pid: number } | null {
  const match = STAGING_PATTERN.exec(path);
  return match ? { outputPath: match[1], pid: Number(match[2]) } : null;
}

/**
 * Rewraps the staged MKV as MP4 and deletes it. The MP4 is built under a temporary name,
 * so an interrupted run never leaves a truncated file under the final one.
 */
export async function remuxMkvToMp4(inputMkv: string, outputPath: string): Promise<void> {
  const ffmpeg = GLib.find_program_in_path('ffmpeg');
  if (!ffmpeg)
    throw new Error(fmt(_('ffmpeg is required to finish the MP4 (original kept at {path})'), { path: inputMkv }));

  const partial = inputMkv.replace(/\.mkv$/, '.mp4');
  const { ok, stderr } = await runSubprocessAsync([
    ffmpeg,
    '-nostdin',
    '-y',
    '-i',
    inputMkv,
    '-c',
    'copy',
    '-movflags',
    '+faststart',
    '-f',
    'mp4',
    partial,
  ]);
  if (!ok || getFileSize(partial) === 0) {
    deleteIfExists(partial);
    throw new Error(
      fmt(_('ffmpeg could not finish the MP4 (original kept at {path}): {details}'), {
        path: inputMkv,
        details: stderr.slice(-200),
      }),
    );
  }
  Gio.File.new_for_path(partial).move(Gio.File.new_for_path(outputPath), Gio.FileCopyFlags.OVERWRITE, null, null);
  Gio.File.new_for_path(inputMkv).delete(null);
}

function isRecorderAlive(pid: number): boolean {
  try {
    const [, bytes] = GLib.file_get_contents(`/proc/${pid}/cmdline`);
    return new TextDecoder().decode(bytes).includes('soleracapture-ui');
  } catch {
    return false;
  }
}

/** Finishes recordings whose process died (logout, crash, power loss) before the remux. */
export async function recoverInterruptedRecordings(
  dirPath: string,
  isAlive: (pid: number) => boolean = isRecorderAlive,
): Promise<RecoveredRecording[]> {
  const dir = Gio.File.new_for_path(dirPath);
  if (!dir.query_exists(null))
    return [];

  const staged: string[] = [];
  const en = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
  let info: any;
  while ((info = en.next_file(null)) !== null)
    staged.push(GLib.build_filenamev([dirPath, info.get_name()]));
  en.close(null);

  const recovered: RecoveredRecording[] = [];
  for (const path of staged) {
    const parsed = parseStagingMkvPath(path);
    if (!parsed || isAlive(parsed.pid))
      continue;
    // Half-written MP4 from a remux that was cut short
    deleteIfExists(path.replace(/\.mkv$/, '.mp4'));
    if (getFileSize(path) === 0) {
      Gio.File.new_for_path(path).delete(null);
      continue;
    }

    // Claim the file under our own pid so a second recorder does not process it too
    const claimed = getStagingMkvPath(parsed.outputPath);
    const source = Gio.File.new_for_path(path);
    try {
      source.move(Gio.File.new_for_path(claimed), Gio.FileCopyFlags.NONE, null, null);
    } catch {
      continue;
    }
    const target = ensureUniquePath(parsed.outputPath);
    try {
      await remuxMkvToMp4(claimed, target);
      recovered.push({ path: target, remuxed: true });
    } catch {
      // Keep the footage under a normal name instead of retrying on every start
      const mkv = ensureUniquePath(`${parsed.outputPath.replace(/\.mp4$/i, '')}.mkv`);
      Gio.File.new_for_path(claimed).move(Gio.File.new_for_path(mkv), Gio.FileCopyFlags.NONE, null, null);
      recovered.push({ path: mkv, remuxed: false });
    }
  }
  return recovered;
}
