import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
  atomicWriteBytesAsync,
  computeScrollHudPosition,
  getStagingDir,
  pruneStagingDir,
  Rect,
  removeDirRecursive,
} from '../shared/core';
import { _, fmt } from '../shared/i18n';

const CAPTURE_INTERVAL_MS = 320;
const HOVER_INTERVAL_MS = 80;
const MAX_FRAMES = 120;
const HUD_INTRO_MS = 2500;
const HUD_REVEAL_MARGIN = 48;

export class ScrollCaptureSession {
  private border: any = null;
  private hud: any = null;
  private statusLabel: any = null;
  // Set only when the selection leaves no room for the HUD outside of it
  private hudZone: Rect | null = null;
  private hudIntroUntilMs = 0;
  private hoverTimerId = 0;
  private timerId = 0;
  private capturing = false;
  private stopped = false;
  private frameCount = 0;
  private lastHash = '';
  private pendingWrites: Array<Promise<unknown>> = [];
  private sessionDir: string;

  constructor(
    private rect: Rect,
    private onFinish: (sessionDir: string, frameCount: number) => void,
    private onCancel: () => void,
  ) {
    const stagingDir = getStagingDir();
    try {
      pruneStagingDir(stagingDir);
    } catch (err) {
      logError(err, 'SoleraCapture: could not prune old frames');
    }
    this.sessionDir = GLib.build_filenamev([stagingDir, `scroll-${Date.now()}`]);
    GLib.mkdir_with_parents(this.sessionDir, 0o700);
  }

  start(): void {
    // Non-reactive hollow frame so mouse wheel & scrollbar go directly to the app underneath
    // and drawn fully outside the rectangle (even off-screen) so it is never captured
    this.border = new St.Widget({
      reactive: false,
      x: this.rect.x - 2,
      y: this.rect.y - 2,
      width: this.rect.width + 4,
      height: this.rect.height + 4,
      style: 'border: 2px solid #f59e0b; border-radius: 4px; background-color: transparent;',
    });
    Main.layoutManager.uiGroup.add_child(this.border);

    this.hud = new St.BoxLayout({
      style_class: 'soleracapture-hud',
      reactive: true,
    });
    this.statusLabel = new St.Label({
      y_align: 2, // Clutter.ActorAlign.CENTER
    });
    this.updateStatus();
    this.hud.add_child(this.statusLabel);

    const doneBtn = new St.Button({
      label: _('Finish'),
      style: 'background-color: #f59e0b; color: #111827; font-weight: 700; border-radius: 6px; padding: 4px 10px; margin-left: 8px;',
    });
    doneBtn.connect('clicked', () => this.finish());
    this.hud.add_child(doneBtn);

    const cancelBtn = new St.Button({
      label: _('Cancel'),
      style: 'background-color: rgba(255,255,255,0.14); color: #f3f4f6; border-radius: 6px; padding: 4px 10px; margin-left: 6px;',
    });
    cancelBtn.connect('clicked', () => this.cancel());
    this.hud.add_child(cancelBtn);

    Main.layoutManager.uiGroup.add_child(this.hud);
    this.placeHud();

    this.captureTick();
    // Poll every 320ms while the user scrolls naturally; duplicate frames are skipped by hash
    this.timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CAPTURE_INTERVAL_MS, () => {
      if (this.stopped)
        return GLib.SOURCE_REMOVE;
      this.captureTick();
      return GLib.SOURCE_CONTINUE;
    });
  }

  private placeHud(): void {
    const [, , natW, natH] = this.hud.get_preferred_size();
    // Leave slack for the frame counter to grow
    const hudW = (Math.ceil(natW) || 420) + 48;
    const hudH = Math.ceil(natH) || 44;
    const pos = computeScrollHudPosition(this.rect, Main.layoutManager.monitors, hudW, hudH);
    if (pos) {
      this.hud.set_position(pos.x, pos.y);
      return;
    }

    // No free space: keep the HUD hidden so it is never captured and reveal it when the
    // pointer reaches the bottom of the selection. Capturing pauses while it is visible.
    const x = this.rect.x + Math.round((this.rect.width - hudW) / 2);
    const y = this.rect.y + this.rect.height - hudH - 16;
    this.hud.set_position(x, y);
    this.hudZone = {
      x: x - HUD_REVEAL_MARGIN,
      y: y - HUD_REVEAL_MARGIN,
      width: hudW + HUD_REVEAL_MARGIN * 2,
      height: hudH + HUD_REVEAL_MARGIN * 2,
    };
    this.hud.visible = false;
    this.hoverTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HOVER_INTERVAL_MS, () => {
      this.updateHudReveal();
      return GLib.SOURCE_CONTINUE;
    });
  }

  private updateHudReveal(): void {
    if (!this.hudZone || !this.hud || this.capturing)
      return;
    const [px, py] = global.get_pointer();
    const z = this.hudZone;
    const hovered = px >= z.x && px < z.x + z.width && py >= z.y && py < z.y + z.height;
    this.hud.visible = hovered || GLib.get_monotonic_time() / 1000 < this.hudIntroUntilMs;
  }

  cancel(): void {
    if (this.stopped)
      return;
    this.cleanupUi();
    removeDirRecursive(this.sessionDir);
    this.onCancel();
  }

  private finish(): void {
    if (this.stopped)
      return;
    this.cleanupUi();
    const writes = this.pendingWrites.slice();
    this.pendingWrites = [];
    Promise.allSettled(writes).finally(() => {
      this.onFinish(this.sessionDir, this.frameCount);
    });
  }

  private captureTick(): void {
    if (this.capturing || this.stopped || this.frameCount >= MAX_FRAMES)
      return;
    if (this.hudZone && this.hud?.visible)
      return;
    this.capturing = true;

    const shooter = new Shell.Screenshot();
    const stream = Gio.MemoryOutputStream.new_resizable();
    shooter.screenshot_area(
      this.rect.x,
      this.rect.y,
      this.rect.width,
      this.rect.height,
      stream,
      (_src: any, res: any) => {
        this.capturing = false;
        if (this.stopped)
          return;
        try {
          shooter.screenshot_area_finish(res);
          stream.close(null);
          const bytes = stream.steal_as_bytes();
          const hash = GLib.compute_checksum_for_bytes(GLib.ChecksumType.MD5, bytes);
          if (hash !== this.lastHash) {
            this.lastHash = hash;
            this.frameCount++;
            const name = `frame-${String(this.frameCount).padStart(4, '0')}.png`;
            const targetPath = GLib.build_filenamev([this.sessionDir, name]);
            this.updateStatus();
            if (this.hudZone && this.frameCount === 1) {
              // Show where the controls are, but only once the top of the content is safe
              this.hudIntroUntilMs = GLib.get_monotonic_time() / 1000 + HUD_INTRO_MS;
              this.statusLabel?.set_text(_('Scrolling capture · Move the pointer here to finish'));
            }
            const writePromise = atomicWriteBytesAsync(targetPath, bytes).catch(err =>
              logError(err, 'SoleraCapture Scroll write'),
            );
            this.pendingWrites.push(writePromise);
          }
        } catch (err) {
          logError(err, 'SoleraCapture Scroll');
        }
      },
    );
  }

  private updateStatus(): void {
    const text =
      this.frameCount >= MAX_FRAMES
        ? _('Scrolling capture · Frame limit reached ({count})')
        : _('Scrolling capture · {count} frames · Scroll the content');
    this.statusLabel?.set_text(fmt(text, { count: this.frameCount }));
  }

  private cleanupUi(): void {
    this.stopped = true;
    if (this.hoverTimerId) {
      GLib.source_remove(this.hoverTimerId);
      this.hoverTimerId = 0;
    }
    if (this.timerId) {
      GLib.source_remove(this.timerId);
      this.timerId = 0;
    }
    this.border?.destroy();
    this.border = null;
    this.hud?.destroy();
    this.hud = null;
    this.statusLabel = null;
  }
}
