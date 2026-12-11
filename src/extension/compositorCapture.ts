import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {
  atomicWriteBytesAsync,
  createShmTempPath,
  expandHomeDir,
  MonitorInfo,
  Rect,
  rectsIntersect,
  resolveSavePath,
  resolveUiBinary,
  rgbToHex,
  WindowInfo,
} from '../shared/core';
import { _, fmt } from '../shared/i18n';

export interface FrozenCursor {
  texture: any;
  x: number;
  y: number;
  scale: number;
}

export interface FrozenStage {
  content: any;
  texture: any;
  scale: number;
  width: number;
  height: number;
  cursor: FrozenCursor | null;
}

export interface CapturedWindowEntry extends WindowInfo {
  actor: any;
}

const VALID_WINDOW_TYPES = new Set([
  Meta.WindowType.NORMAL,
  Meta.WindowType.DIALOG,
  Meta.WindowType.UTILITY,
]);

export function captureFrozenStage(): Promise<FrozenStage> {
  return new Promise((resolve, reject) => {
    const shooter = new Shell.Screenshot();
    shooter.screenshot_stage_to_content((_src: any, res: any) => {
      try {
        const raw = shooter.screenshot_stage_to_content_finish(res);
        const [content, scale, cursorContent, cursorPoint, cursorScale] = raw;
        const texture = content.get_texture();
        const cursorTexture = cursorContent?.get_texture?.() ?? null;
        const cursor: FrozenCursor | null =
          cursorTexture && cursorPoint
            ? {
                texture: cursorTexture,
                x: cursorPoint.x,
                y: cursorPoint.y,
                scale: cursorScale || 1,
              }
            : null;
        resolve({
          content,
          texture,
          scale: scale || 1,
          width: global.stage.width,
          height: global.stage.height,
          cursor,
        });
      } catch (err) {
        reject(err);
      }
    });
  });
}

export function listCaptureMonitors(): MonitorInfo[] {
  const monitors: any[] = Main.layoutManager.monitors ?? [];
  const primaryIdx: number = Main.layoutManager.primaryIndex ?? 0;
  return monitors.map((m: any, idx: number) => ({
    index: typeof m.index === 'number' ? m.index : idx,
    name: fmt(_('Monitor {number}'), { number: idx + 1 }),
    rect: {
      x: m.x,
      y: m.y,
      width: m.width,
      height: m.height,
    },
    isPrimary: idx === primaryIdx || m.index === primaryIdx,
  }));
}

/**
 * Lists capturable windows, topmost first. The interactive selector only wants what
 * is on screen; the CLI (--list-windows, --window <id>) covers every workspace.
 */
export function listCaptureWindows(activeWorkspaceOnly: boolean): CapturedWindowEntry[] {
  const actors: any[] = global.get_window_actors();
  const activeWorkspace = global.workspace_manager.get_active_workspace();
  const activeWs = global.workspace_manager.get_active_workspace_index();
  const result: CapturedWindowEntry[] = [];
  const aboveRects: Array<{ rect: Rect; ws: number }> = [];

  // Iterate top-to-bottom so we can mark windows covered by higher windows
  for (let i = actors.length - 1; i >= 0; i--) {
    const actor = actors[i];
    const metaWin = actor.get_meta_window?.();
    if (!metaWin || metaWin.is_skip_taskbar() || metaWin.minimized)
      continue;
    if (!VALID_WINDOW_TYPES.has(metaWin.get_window_type()))
      continue;
    const isOnActiveWorkspace: boolean = metaWin.located_on_workspace(activeWorkspace);
    if (activeWorkspaceOnly && !isOnActiveWorkspace)
      continue;

    const frame = metaWin.get_frame_rect();
    if (frame.width < 10 || frame.height < 10)
      continue;

    const ws = metaWin.get_workspace()?.index() ?? activeWs;
    const rect: Rect = {
      x: frame.x,
      y: frame.y,
      width: frame.width,
      height: frame.height,
    };

    const isOccluded = aboveRects.some(
      upper => upper.ws === ws && rectsIntersect(rect, upper.rect),
    );
    aboveRects.push({ rect, ws });

    result.push({
      id: metaWin.get_id(),
      title: metaWin.get_title() || metaWin.get_wm_class() || fmt(_('Window {id}'), { id: metaWin.get_id() }),
      wmClass: metaWin.get_wm_class() || '',
      rect,
      workspaceIndex: ws,
      isOnActiveWorkspace,
      isOccluded,
      actor,
    });
  }

  return result;
}

export function compositeTextureToPng(
  texture: any,
  x: number,
  y: number,
  width: number,
  height: number,
  scale: number,
  cursor: FrozenCursor | null = null,
): Promise<any> {
  return new Promise((resolve, reject) => {
    const stream = Gio.MemoryOutputStream.new_resizable();
    const texW = texture.get_width?.() ?? Number.MAX_SAFE_INTEGER;
    const texH = texture.get_height?.() ?? Number.MAX_SAFE_INTEGER;
    const px = Math.max(0, Math.min(texW - 1, Math.round(x * scale)));
    const py = Math.max(0, Math.min(texH - 1, Math.round(y * scale)));
    const pw = Math.max(1, Math.min(texW - px, Math.round(width * scale)));
    const ph = Math.max(1, Math.min(texH - py, Math.round(height * scale)));
    const cursorTexture = cursor?.texture ?? null;
    const cursorX = cursorTexture && cursor ? Math.round(cursor.x * scale) : 0;
    const cursorY = cursorTexture && cursor ? Math.round(cursor.y * scale) : 0;
    const cursorScale = cursorTexture && cursor ? cursor.scale : 1;

    Shell.Screenshot.composite_to_stream(
      texture,
      px,
      py,
      pw,
      ph,
      scale,
      cursorTexture,
      cursorX,
      cursorY,
      cursorScale,
      stream,
      (_src: any, res: any) => {
        try {
          Shell.Screenshot.composite_to_stream_finish(res);
          stream.close(null);
          resolve(stream.steal_as_bytes());
        } catch (err) {
          reject(err);
        }
      },
    );
  });
}

export function captureWindowActor(actor: any): Promise<any> {
  // paint_to_content renders the actor offscreen, capturing even occluded windows cleanly
  const content = actor.paint_to_content(null);
  const texture = content?.get_texture?.();
  if (!texture)
    return Promise.reject(new Error(_('Could not get the window contents')));

  return compositeTextureToPng(
    texture,
    0,
    0,
    texture.get_width(),
    texture.get_height(),
    1,
  );
}

export function captureDirectScreen(includeCursor: boolean): Promise<any> {
  return new Promise((resolve, reject) => {
    const shooter = new Shell.Screenshot();
    const stream = Gio.MemoryOutputStream.new_resizable();
    shooter.screenshot(includeCursor, stream, (_src: any, res: any) => {
      try {
        shooter.screenshot_finish(res);
        stream.close(null);
        resolve(stream.steal_as_bytes());
      } catch (err) {
        reject(err);
      }
    });
  });
}

let pickColorInFlight = false;

export function pickColorAt(x: number, y: number): Promise<{ r: number; g: number; b: number; hex: string }> {
  const rx = Math.round(x);
  const ry = Math.round(y);
  // Guard against libshell-51 SIGSEGV when pick_color is called outside a monitor rect or concurrently
  const inMonitor = Main.layoutManager.monitors.some(
    (m: any) => rx >= m.x && rx < m.x + m.width && ry >= m.y && ry < m.y + m.height,
  );
  if (!inMonitor || pickColorInFlight)
    return Promise.reject(new Error('Coordinates outside of any monitor, or a read is already in progress'));

  pickColorInFlight = true;
  return new Promise((resolve, reject) => {
    const shooter = new Shell.Screenshot();
    shooter.pick_color(rx, ry, (_src: any, res: any) => {
      pickColorInFlight = false;
      try {
        const raw = shooter.pick_color_finish(res);
        const color = Array.isArray(raw) ? raw[1] : raw;
        const r = color?.red ?? 0;
        const g = color?.green ?? 0;
        const b = color?.blue ?? 0;
        resolve({ r, g, b, hex: rgbToHex(r, g, b) });
      } catch (err) {
        reject(err);
      }
    });
  });
}

export async function pickColorExactAt(
  x: number,
  y: number,
): Promise<{ r: number; g: number; b: number; hex: string }> {
  // Wait briefly if a live hover sample is currently in flight so click reads the exact pixel
  for (let attempt = 0; attempt < 6 && pickColorInFlight; attempt++) {
    await new Promise<void>(r => {
      GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
        r();
        return GLib.SOURCE_REMOVE;
      });
    });
  }
  return pickColorAt(x, y);
}

export function errorMessage(err: unknown): string {
  return err instanceof Error || typeof (err as any)?.message === 'string'
    ? String((err as any).message)
    : String(err);
}

export function copyTextToClipboard(text: string): void {
  St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
}

export function getEffectiveSaveDir(settings: any): string {
  const custom = expandHomeDir(settings.get_string('save-dir') as string);
  if (custom)
    return custom;
  const pictures = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) || GLib.get_home_dir();
  return GLib.build_filenamev([pictures, 'Screenshots']);
}

let sharedNotifSource: any = null;

export function destroyNotificationSource(): void {
  if (sharedNotifSource) {
    try {
      sharedNotifSource.destroy();
    } catch {}
    sharedNotifSource = null;
  }
}

export function notifySavedInShell(title: string, body: string, filePath: string): void {
  const isVideo = /\.(mp4|webm|mkv)$/i.test(filePath);
  const iconName = isVideo ? 'camera-video-symbolic' : 'camera-photo-symbolic';

  const openTarget = () => {
    if (!filePath)
      return;
    try {
      Gio.AppInfo.launch_default_for_uri(Gio.File.new_for_path(filePath).get_uri(), null);
    } catch (err) {
      logError(err, 'SoleraCapture: could not open the file');
    }
  };

  try {
    if (!sharedNotifSource) {
      sharedNotifSource = new MessageTray.Source({
        title: 'SoleraCapture',
        iconName: 'camera-photo-symbolic',
      });
      sharedNotifSource.connect('destroy', () => {
        sharedNotifSource = null;
      });
      Main.messageTray.add(sharedNotifSource);
    }

    const notification = new MessageTray.Notification({
      source: sharedNotifSource,
      title,
      body,
      iconName,
      isTransient: false,
    });
    if (filePath) {
      notification.addAction(_('Open'), openTarget);
      notification.connect('activated', openTarget);
    }
    sharedNotifSource.addNotification(notification);
  } catch (err) {
    logError(err, 'SoleraCapture: falling back to a plain notification');
    Main.notify(title, body);
  }
}

export async function deliverCapture(pngBytes: any, settings: any, tempFile: boolean): Promise<string> {
  if (tempFile)
    return atomicWriteBytesAsync(createShmTempPath('soleracapture'), pngBytes);

  const copied = settings.get_boolean('copy-to-clipboard');
  const shouldSave = settings.get_boolean('save-to-file');
  const showThumb = settings.get_boolean('show-thumbnail');

  if (copied)
    St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, 'image/png', pngBytes);

  let savedPath = '';
  if (shouldSave) {
    const pictures = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) || GLib.get_home_dir();
    try {
      const target = resolveSavePath(
        settings.get_string('save-dir'),
        settings.get_string('filename-template'),
        pictures,
      );
      savedPath = await atomicWriteBytesAsync(target, pngBytes);
    } catch (err) {
      // Keep going: the capture can still reach the clipboard and the thumbnail
      logError(err, 'SoleraCapture: could not save the capture');
      Main.notify('SoleraCapture', fmt(_('Could not save the capture: {error}'), { error: errorMessage(err) }));
    }
  }

  // Always notify with an "Abrir" action button whenever a file is saved
  if (savedPath) {
    const base = GLib.path_get_basename(savedPath);
    notifySavedInShell(
      'SoleraCapture',
      fmt(copied ? _('Saved ({file}) and copied to the clipboard') : _('Capture saved: {file}'), { file: base }),
      savedPath,
    );
  } else if (copied && !showThumb) {
    Main.notify('SoleraCapture', _('Capture copied to the clipboard'));
  }

  const uiBin = showThumb ? resolveUiBinary() : null;
  if (uiBin && GLib.file_test(uiBin, GLib.FileTest.IS_EXECUTABLE)) {
    const thumbPath = savedPath || (await atomicWriteBytesAsync(createShmTempPath('soleracapture-thumb'), pngBytes));
    const args = [
      uiBin,
      '--thumbnail',
      thumbPath,
      '--timeout',
      String(settings.get_int('thumbnail-timeout')),
    ];
    if (!savedPath)
      args.push('--temp');
    try {
      Gio.Subprocess.new(args, Gio.SubprocessFlags.NONE);
    } catch (err) {
      logError(err, 'SoleraCapture: could not launch soleracapture-ui');
    }
  }

  return savedPath || (copied ? 'clipboard' : '');
}
