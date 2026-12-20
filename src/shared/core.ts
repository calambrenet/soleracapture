import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { _, fmt } from './i18n';

export const DBUS_NAME = 'org.soleralinux.Capture.Shell';
export const DBUS_PATH = '/org/soleralinux/Capture/Shell';

export const DBUS_IFACE_XML = `
<node>
  <interface name="${DBUS_NAME}">
    <method name="CaptureRegion">
      <arg type="b" direction="in" name="includeCursor"/>
      <arg type="b" direction="in" name="tempFile"/>
      <arg type="s" direction="out" name="path"/>
    </method>
    <method name="CaptureScreen">
      <arg type="b" direction="in" name="includeCursor"/>
      <arg type="b" direction="in" name="tempFile"/>
      <arg type="s" direction="out" name="path"/>
    </method>
    <method name="CaptureWindow">
      <arg type="u" direction="in" name="windowId"/>
      <arg type="b" direction="in" name="includeCursor"/>
      <arg type="b" direction="in" name="tempFile"/>
      <arg type="s" direction="out" name="path"/>
    </method>
    <method name="ListWindows">
      <arg type="s" direction="out" name="windowsJson"/>
    </method>
    <method name="ListMonitors">
      <arg type="s" direction="out" name="monitorsJson"/>
    </method>
    <method name="PickColor">
      <arg type="s" direction="out" name="hex"/>
    </method>
    <method name="SelectRegion">
      <arg type="i" direction="out" name="x"/>
      <arg type="i" direction="out" name="y"/>
      <arg type="i" direction="out" name="width"/>
      <arg type="i" direction="out" name="height"/>
    </method>
    <method name="GetStageSize">
      <arg type="i" direction="out" name="width"/>
      <arg type="i" direction="out" name="height"/>
    </method>
    <method name="NotifySaved">
      <arg type="s" direction="in" name="title"/>
      <arg type="s" direction="in" name="body"/>
      <arg type="s" direction="in" name="filePath"/>
    </method>
    <method name="SetRecordingState">
      <arg type="b" direction="in" name="active"/>
      <arg type="b" direction="in" name="paused"/>
      <arg type="u" direction="in" name="elapsedSec"/>
      <arg type="s" direction="in" name="format"/>
      <arg type="b" direction="in" name="showClicks"/>
    </method>
    <signal name="RecordingControl">
      <arg type="s" name="action"/>
    </signal>
  </interface>
</node>
`;

export function errorMessage(err: unknown): string {
  // GLib errors are not instances of Error
  return String((err as any)?.message ?? err);
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MonitorInfo {
  index: number;
  name: string;
  rect: Rect;
  isPrimary: boolean;
}

export interface WindowInfo {
  id: number;
  title: string;
  wmClass: string;
  rect: Rect;
  workspaceIndex: number;
  isOnActiveWorkspace: boolean;
  isOccluded: boolean;
}

export const PIN_WINDOW_PREFIX = 'SoleraCapturePin:';
export const THUMB_WINDOW_PREFIX = 'SoleraCaptureThumb:';

const SOLERA_APP_ID_PREFIX = 'org.soleralinux.capture.';

/** True when any of the given app-id / WM_CLASS values belongs to our own UI process. */
export function isSoleraAppId(...ids: ReadonlyArray<string | null | undefined>): boolean {
  return ids.some(id => {
    const value = (id || '').toLowerCase();
    return value.startsWith(SOLERA_APP_ID_PREFIX) || value === 'soleracapture-ui';
  });
}

/**
 * Leaves out our own windows (the recorder bar is hidden while recording, pins are just images)
 * and other workspaces, whose windows Mutter does not repaint.
 */
export function selectRecordableWindows(windows: readonly WindowInfo[]): WindowInfo[] {
  return windows.filter(w => w.isOnActiveWorkspace && !isSoleraAppId(w.wmClass));
}

const CLI_BIN_NAMES = new Set([
  'soleracapture-shot',
  'soleracapture-ocr',
  'soleracapture-record',
  'soleracapture-ui',
]);

/**
 * Checks that a process command line is gjs running one of our installed scripts.
 * Only the script gjs executes counts, not any later argument. A process can still
 * fake its own command line, so use this to decide on notices, not to grant access.
 */
export function isSoleraCliArgv(argv: readonly string[], homeDir: string = GLib.get_home_dir()): boolean {
  const interpreter = GLib.path_get_basename(argv[0] || '');
  if (interpreter !== 'gjs' && interpreter !== 'gjs-console')
    return false;
  const script = argv.slice(1).find(arg => !arg.startsWith('-')) ?? '';
  const slash = script.lastIndexOf('/');
  const dir = script.slice(0, Math.max(0, slash));
  return (
    CLI_BIN_NAMES.has(script.slice(slash + 1)) &&
    [`${homeDir}/.local/bin`, '/usr/bin', '/usr/local/bin'].includes(dir)
  );
}

export type RecordFormat = 'mp4' | 'webm' | 'mkv' | 'gif' | 'webp' | 'apng';

export interface ShotCliOptions {
  mode: 'region' | 'screen' | 'window' | 'list-windows' | 'color' | 'help';
  windowId: number;
  includeCursor: boolean;
  stdout: boolean;
  pin: boolean;
  editor: boolean;
  outputPath: string | null;
}

export interface RecordCliOptions {
  mode: 'region' | 'screen' | 'window' | 'help';
  windowId: number;
  format: RecordFormat;
  fps: number;
  duration: number;
  audio: boolean;
  mic: boolean;
  micDevice: string;
  cursor: boolean;
  showClicks: boolean;
  autostart: boolean;
  output: string;
}

export function normalizeRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  maxWidth: number,
  maxHeight: number,
): Rect {
  const left = Math.max(0, Math.min(Math.round(x1), Math.round(x2)));
  const top = Math.max(0, Math.min(Math.round(y1), Math.round(y2)));
  const right = Math.min(maxWidth, Math.max(Math.round(x1), Math.round(x2)));
  const bottom = Math.min(maxHeight, Math.max(Math.round(y1), Math.round(y2)));
  return {
    x: left,
    y: top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

export function findMonitorAtPoint(monitors: readonly MonitorInfo[], x: number, y: number): number {
  if (monitors.length === 0)
    return -1;
  const hit = monitors.findIndex(
    m =>
      x >= m.rect.x &&
      x < m.rect.x + m.rect.width &&
      y >= m.rect.y &&
      y < m.rect.y + m.rect.height,
  );
  if (hit >= 0)
    return hit;
  const primary = monitors.findIndex(m => m.isPrimary);
  return primary >= 0 ? primary : 0;
}

export function computeHudPosition(
  targetRect: Rect,
  hudWidth: number,
  topMargin = 24,
  avoidY?: number,
  hudHeight = 40,
): { x: number; y: number } {
  const effectiveW = Math.min(Math.max(0, targetRect.width - 40), Math.max(0, hudWidth));
  // Move the banner to the bottom when the pointer enters the top strip so it never covers sampled pixels
  const nearTop = avoidY !== undefined && avoidY < targetRect.y + topMargin + hudHeight + 36;
  return {
    x: targetRect.x + Math.round((targetRect.width - effectiveW) / 2),
    y: nearTop
      ? targetRect.y + Math.max(topMargin, targetRect.height - hudHeight - topMargin)
      : targetRect.y + topMargin,
  };
}

export function findPrimaryMonitorIndex(monitors: readonly MonitorInfo[]): number {
  if (monitors.length === 0)
    return 0;
  const idx = monitors.findIndex(m => m.isPrimary);
  return idx >= 0 ? idx : 0;
}

export function formatRecordClock(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec || 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatAccelLabel(accel: string): string {
  const raw = (accel || '').trim();
  if (!raw)
    return '';
  const mods: string[] = [];
  let rest = raw;
  const modPattern = /^<([^>]+)>/;
  let match: RegExpExecArray | null;
  while ((match = modPattern.exec(rest)) !== null) {
    const token = match[1].toLowerCase();
    if (token === 'control' || token === 'ctrl' || token === 'primary')
      mods.push('Ctrl');
    else if (token === 'shift')
      mods.push('Shift');
    else if (token === 'alt' || token === 'mod1')
      mods.push('Alt');
    else if (token === 'super' || token === 'mod4' || token === 'meta')
      mods.push('Super');
    else
      mods.push(match[1]);
    rest = rest.slice(match[0].length);
  }
  const key = rest.length === 1 ? rest.toUpperCase() : rest;
  return key ? [...mods, key].join('+') : mods.join('+');
}

export const BUTTON1_MASK = 1 << 8;
export const BUTTON2_MASK = 1 << 9;
export const BUTTON3_MASK = 1 << 10;

export function detectNewlyPressedButtons(prevMask: number, nextMask: number): number[] {
  const rising = ~prevMask & nextMask;
  const pressed: number[] = [];
  if (rising & BUTTON1_MASK)
    pressed.push(1);
  if (rising & BUTTON2_MASK)
    pressed.push(2);
  if (rising & BUTTON3_MASK)
    pressed.push(3);
  return pressed;
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const hex = (v: number) => clamp(v).toString(16).padStart(2, '0').toUpperCase();
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

export function formatFilename(template: string, date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const raw = (template || 'SoleraCapture_%Y-%m-%d_%H-%M-%S.png')
    .replaceAll('%Y', String(date.getFullYear()))
    .replaceAll('%m', pad(date.getMonth() + 1))
    .replaceAll('%d', pad(date.getDate()))
    .replaceAll('%H', pad(date.getHours()))
    .replaceAll('%M', pad(date.getMinutes()))
    .replaceAll('%S', pad(date.getSeconds()));
  // Prevent path traversal in user-edited filename templates
  const clean = raw.replaceAll('/', '_').replaceAll('\\', '_').replace(/^\.+/, '');
  return clean.endsWith('.png') ? clean : `${clean}.png`;
}

export function expandHomeDir(path: string, homeDir: string = GLib.get_home_dir()): string {
  const trimmed = path.trim();
  if (trimmed === '~')
    return homeDir;
  if (trimmed.startsWith('~/'))
    return GLib.build_filenamev([homeDir, trimmed.slice(2)]);
  return trimmed;
}

/** "shot.png" for 0, "shot_1.png" for 1 and so on. */
function numberedPath(filePath: string, n: number): string {
  if (n === 0)
    return filePath;
  const dot = filePath.lastIndexOf('.');
  const slash = filePath.lastIndexOf('/');
  const hasExt = dot > slash && dot > 0;
  const stem = hasExt ? filePath.slice(0, dot) : filePath;
  const ext = hasExt ? filePath.slice(dot) : '';
  return `${stem}_${n}${ext}`;
}

export function ensureUniquePath(
  filePath: string,
  existsFn: (p: string) => boolean = p => GLib.file_test(p, GLib.FileTest.EXISTS),
): string {
  for (let n = 0; ; n++) {
    const candidate = numberedPath(filePath, n);
    if (!existsFn(candidate))
      return candidate;
  }
}

function existsAsync(path: string): Promise<boolean> {
  return new Promise(resolve => {
    Gio.File.new_for_path(path).query_info_async(
      'standard::type',
      Gio.FileQueryInfoFlags.NONE,
      GLib.PRIORITY_DEFAULT,
      null,
      (file: any, res: any) => {
        try {
          file.query_info_finish(res);
          resolve(true);
        } catch {
          resolve(false);
        }
      },
    );
  });
}

/** For gnome-shell, where a save folder on a stalled network mount must not block. */
export async function ensureUniquePathAsync(filePath: string): Promise<string> {
  for (let n = 0; ; n++) {
    const candidate = numberedPath(filePath, n);
    if (!(await existsAsync(candidate)))
      return candidate;
  }
}

function makeDirAsync(dir: any): Promise<void> {
  return new Promise((resolve, reject) => {
    dir.make_directory_async(GLib.PRIORITY_DEFAULT, null, (_d: any, res: any) => {
      try {
        dir.make_directory_finish(res);
        resolve();
      } catch (err) {
        reject(err);
      }
    });
  });
}

/** Creates a folder and its parents without blocking. An existing one is fine. */
export async function makeDirsAsync(dir: any): Promise<void> {
  try {
    await makeDirAsync(dir);
  } catch (err: any) {
    if (err.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
      return;
    if (!err.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
      throw err;
    await makeDirsAsync(dir.get_parent());
    await makeDirAsync(dir);
  }
}

export function resolveSavePath(
  saveDir: string,
  template: string,
  defaultPicturesDir: string,
  date: Date = new Date(),
  unique = true,
): string {
  const expanded = expandHomeDir(saveDir);
  const baseDir = expanded
    ? expanded
    : GLib.build_filenamev([defaultPicturesDir, 'Screenshots']);
  const candidate = GLib.build_filenamev([baseDir, formatFilename(template, date)]);
  return unique ? ensureUniquePath(candidate) : candidate;
}

export function getPrivateTempDir(): string {
  const runtimeDir = GLib.get_user_runtime_dir();
  if (GLib.file_test(runtimeDir, GLib.FileTest.IS_DIR)) {
    const dir = GLib.build_filenamev([runtimeDir, 'soleracapture']);
    GLib.mkdir_with_parents(dir, 0o700);
    return dir;
  }
  const fallback = GLib.build_filenamev([GLib.get_tmp_dir(), `soleracapture-${GLib.get_user_name()}`]);
  GLib.mkdir_with_parents(fallback, 0o700);
  return fallback;
}

/**
 * Private on-disk directory for large intermediates (scroll frames, animation sources).
 * $XDG_RUNTIME_DIR is a small tmpfs shared with the session and wiped at logout.
 */
export function getStagingDir(): string {
  const dir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'soleracapture', 'staging']);
  GLib.mkdir_with_parents(dir, 0o700);
  return dir;
}

// Scroll frames are only useful to the stitcher; failed exports may still be rescued by hand
const STAGING_MAX_AGE_DAYS: ReadonlyArray<[prefix: string, days: number]> = [
  ['scroll-', 1],
  ['recording-', 7],
];

/** Removes intermediates left behind by a crash or a failed export. */
export function pruneStagingDir(stagingDir: string, nowSec = Date.now() / 1000): void {
  const dir = Gio.File.new_for_path(stagingDir);
  const en = dir.enumerate_children(
    'standard::name,standard::type,time::modified',
    Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
    null,
  );
  const stale: Array<{ path: string; isDir: boolean }> = [];
  let info: any;
  while ((info = en.next_file(null)) !== null) {
    const name: string = info.get_name();
    const days = STAGING_MAX_AGE_DAYS.find(([prefix]) => name.startsWith(prefix))?.[1];
    if (days !== undefined && info.get_attribute_uint64('time::modified') < nowSec - days * 86400)
      stale.push({ path: dir.get_child(name).get_path(), isDir: info.get_file_type() === Gio.FileType.DIRECTORY });
  }
  en.close(null);
  for (const { path, isDir } of stale) {
    if (isDir)
      removeDirRecursive(path);
    else
      Gio.File.new_for_path(path).delete(null);
  }
}

/** Shortcut to store when the suggested set is switched on or off, sparing the customized ones. */
export function toggleSuggestedShortcut(current: string[], suggested: string[], enabled: boolean): string[] {
  if (enabled)
    return current.length > 0 ? current : suggested;
  return current.join() === suggested.join() ? [] : current;
}

export function createShmTempPath(prefix = 'soleracapture'): string {
  const base = getPrivateTempDir();
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  return GLib.build_filenamev([base, `${prefix}-${stamp}.png`]);
}

export function atomicWriteBytes(filePath: string, bytes: any): string {
  const file = Gio.File.new_for_path(filePath);
  const parent = file.get_parent();
  if (parent && !parent.query_exists(null))
    parent.make_directory_with_parents(null);

  // Gio.File.replace_contents writes to a temp file and renames atomically
  file.replace_contents(
    bytes.toArray ? bytes.toArray() : bytes,
    null,
    false,
    Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
    null,
  );
  return filePath;
}

export async function atomicWriteBytesAsync(filePath: string, bytes: any): Promise<string> {
  const file = Gio.File.new_for_path(filePath);
  await makeDirsAsync(file.get_parent());
  return new Promise((resolve, reject) => {
    file.replace_contents_bytes_async(
      bytes instanceof GLib.Bytes ? bytes : new GLib.Bytes(bytes),
      null,
      false,
      Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
      null,
      (_f: any, res: any) => {
        try {
          file.replace_contents_finish(res);
          resolve(filePath);
        } catch (err) {
          reject(err);
        }
      },
    );
  });
}

export function resolveUiBinary(): string {
  const localBin = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'soleracapture-ui']);
  if (GLib.file_test(localBin, GLib.FileTest.IS_EXECUTABLE))
    return localBin;
  return GLib.find_program_in_path('soleracapture-ui') || localBin;
}

export function findTesseract(): string | null {
  const inPath = GLib.find_program_in_path('tesseract');
  if (inPath)
    return inPath;
  const brewPath = '/home/linuxbrew/.linuxbrew/bin/tesseract';
  return GLib.file_test(brewPath, GLib.FileTest.IS_EXECUTABLE) ? brewPath : null;
}

export function getOcrCacheDir(): string {
  return GLib.build_filenamev([GLib.get_user_cache_dir(), 'soleracapture', 'ocr']);
}

export function clearOcrCache(): number {
  const folder = Gio.File.new_for_path(getOcrCacheDir());
  if (!folder.query_exists(null))
    return 0;

  let removed = 0;
  const enumerator = folder.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
  let info: any;
  while ((info = enumerator.next_file(null)) !== null) {
    if (info.get_name().endsWith('.json')) {
      folder.get_child(info.get_name()).delete(null);
      removed++;
    }
  }
  enumerator.close(null);
  return removed;
}

export function deleteFileQuietly(path: string | null | undefined): void {
  if (!path)
    return;
  try {
    Gio.File.new_for_path(path).delete(null);
  } catch {}
}

export function removeDirRecursive(dirPath: string): void {
  try {
    const dir = Gio.File.new_for_path(dirPath);
    if (!dir.query_exists(null))
      return;
    const en = dir.enumerate_children(
      'standard::name,standard::type',
      Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
      null,
    );
    try {
      let info: any;
      while ((info = en.next_file(null)) !== null) {
        const child = dir.get_child(info.get_name());
        if (info.get_file_type() === Gio.FileType.DIRECTORY)
          removeDirRecursive(child.get_path());
        else
          child.delete(null);
      }
    } finally {
      en.close(null);
    }
    dir.delete(null);
  } catch {}
}

/**
 * Merges any newly overridden GNOME keys into an existing JSON backup without
 * overwriting previously backed-up values.
 */
export function mergeKeybindingBackup(
  existingJson: string,
  keys: readonly string[],
  readCurrent: (key: string) => string[],
): string {
  let backup: Record<string, string[]> = {};
  if (existingJson) {
    try {
      const parsed = JSON.parse(existingJson);
      if (parsed && typeof parsed === 'object')
        backup = parsed as Record<string, string[]>;
    } catch {}
  }

  for (const key of keys) {
    if (!Array.isArray(backup[key]))
      backup[key] = readCurrent(key);
  }
  return JSON.stringify(backup);
}

export function clampZoom(scale: number): number {
  return Math.max(0.25, Math.min(4.0, Math.round(scale * 100) / 100));
}

export function clampOpacity(opacity: number): number {
  return Math.max(0.2, Math.min(1.0, Math.round(opacity * 100) / 100));
}

/**
 * Finds a spot for the scroll-capture HUD that stays out of the captured rectangle:
 * around it on its own monitor first, then on any other monitor. Returns null when
 * the selection leaves no room at all.
 */
export function computeScrollHudPosition(
  rect: Rect,
  monitors: readonly Rect[],
  hudWidth: number,
  hudHeight: number,
  gap = 10,
): { x: number; y: number } | null {
  const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
  const home = monitors.find(m => rectsIntersect(m, rect));
  const candidates: Array<{ x: number; y: number }> = [];
  if (home) {
    const x = clamp(rect.x, home.x + gap, home.x + home.width - hudWidth - gap);
    const y = clamp(rect.y, home.y + gap, home.y + home.height - hudHeight - gap);
    candidates.push(
      { x, y: rect.y - hudHeight - gap },
      { x, y: rect.y + rect.height + gap },
      { x: rect.x + rect.width + gap, y },
      { x: rect.x - hudWidth - gap, y },
    );
  }
  for (const m of monitors) {
    if (m !== home)
      candidates.push({ x: m.x + Math.round((m.width - hudWidth) / 2), y: m.y + 48 });
  }

  const fits = (p: { x: number; y: number }) => {
    const box = { ...p, width: hudWidth, height: hudHeight };
    return (
      !rectsIntersect(box, rect) &&
      monitors.some(
        m =>
          box.x >= m.x &&
          box.y >= m.y &&
          box.x + hudWidth <= m.x + m.width &&
          box.y + hudHeight <= m.y + m.height,
      )
    );
  };
  return candidates.find(fits) ?? null;
}

export function computeThumbnailPosition(
  workArea: Rect,
  thumbWidth: number,
  thumbHeight: number,
  margin = 20,
): { x: number; y: number } {
  return {
    x: Math.max(workArea.x, workArea.x + workArea.width - thumbWidth - margin),
    y: Math.max(workArea.y, workArea.y + workArea.height - thumbHeight - margin),
  };
}

export function parseShotArgs(args: string[]): ShotCliOptions {
  const opts: ShotCliOptions = {
    mode: 'region',
    windowId: 0,
    includeCursor: false,
    stdout: false,
    pin: false,
    editor: false,
    outputPath: null,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-h' || arg === '--help') {
      opts.mode = 'help';
    } else if (arg === '--region' || arg === '-r') {
      opts.mode = 'region';
    } else if (arg === '--screen' || arg === '-s') {
      opts.mode = 'screen';
    } else if (arg === '--window' || arg === '-w') {
      opts.mode = 'window';
      const next = args[i + 1];
      if (next && /^\d+$/.test(next)) {
        opts.windowId = Number(next);
        i++;
      }
    } else if (arg === '--list-windows' || arg === '-l') {
      opts.mode = 'list-windows';
    } else if (arg === '--color' || arg === '-c') {
      opts.mode = 'color';
    } else if (arg === '--cursor') {
      opts.includeCursor = true;
    } else if (arg === '--stdout') {
      opts.stdout = true;
    } else if (arg === '--pin' || arg === '-p') {
      opts.pin = true;
    } else if (arg === '--editor' || arg === '-e') {
      opts.editor = true;
    } else if (arg === '--output' || arg === '-o') {
      const next = args[i + 1];
      if (!next)
        throw new Error(_('--output needs a destination path'));
      opts.outputPath = next;
      i++;
    } else {
      throw new Error(fmt(_('Unknown option: {option}'), { option: arg }));
    }
  }
  return opts;
}

const VALID_RECORD_FORMATS = new Set<RecordFormat>(['mp4', 'webm', 'mkv', 'gif', 'webp', 'apng']);

export function parseRecordArgs(args: string[]): RecordCliOptions {
  const opts: RecordCliOptions = {
    mode: 'screen',
    windowId: 0,
    format: 'mp4',
    fps: 30,
    duration: 0,
    audio: false,
    mic: false,
    micDevice: '',
    cursor: true,
    showClicks: true,
    autostart: false,
    output: '',
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-h' || a === '--help') {
      opts.mode = 'help';
    } else if (a === '-r' || a === '--region') {
      opts.mode = 'region';
    } else if (a === '-s' || a === '--screen') {
      opts.mode = 'screen';
    } else if (a === '-w' || a === '--window') {
      opts.mode = 'window';
      const raw = args[++i] ?? '';
      if (!/^\d+$/.test(raw) || Number(raw) <= 0)
        throw new Error(_('--window needs a window ID (see soleracapture-shot --list-windows)'));
      opts.windowId = Number(raw);
    } else if (a === '-f' || a === '--format') {
      const f = (args[++i] ?? '').toLowerCase() as RecordFormat;
      if (!VALID_RECORD_FORMATS.has(f))
        throw new Error(fmt(_('Unsupported format: {format}'), { format: f }));
      opts.format = f;
    } else if (a === '--fps') {
      const raw = args[++i] ?? '';
      const n = Number(raw);
      if (!raw || !Number.isFinite(n) || n < 1 || n > 120)
        throw new Error(fmt(_('Invalid value for {option}: {value}'), { option: a, value: raw }));
      opts.fps = Math.round(n);
    } else if (a === '-d' || a === '--duration') {
      const raw = args[++i] ?? '';
      const n = Number(raw);
      if (!raw || !Number.isFinite(n) || n <= 0)
        throw new Error(fmt(_('Invalid value for {option}: {value}'), { option: a, value: raw }));
      opts.duration = n;
    } else if (a === '--audio') {
      opts.audio = true;
    } else if (a === '--mic') {
      opts.mic = true;
    } else if (a === '--mic-device') {
      const raw = args[++i] ?? '';
      if (!raw)
        throw new Error(fmt(_('Invalid value for {option}: {value}'), { option: a, value: raw }));
      opts.micDevice = raw;
      opts.mic = true;
    } else if (a === '--cursor') {
      opts.cursor = true;
    } else if (a === '--no-cursor') {
      opts.cursor = false;
    } else if (a === '--show-clicks') {
      opts.showClicks = true;
    } else if (a === '--no-show-clicks') {
      opts.showClicks = false;
    } else if (a === '--autostart') {
      opts.autostart = true;
    } else if (a === '-o' || a === '--output') {
      const raw = args[++i];
      if (!raw)
        throw new Error(_('--output needs a destination path'));
      opts.output = raw;
    } else {
      throw new Error(fmt(_('Unknown option: {option}'), { option: a }));
    }
  }
  return opts;
}
