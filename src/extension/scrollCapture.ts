import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { atomicWriteBytesAsync, Rect, rectsIntersect, removeDirRecursive } from '../shared/core';

export class ScrollCaptureSession {
  private border: any = null;
  private hud: any = null;
  private statusLabel: any = null;
  private hudOverlapsRect = false;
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
    const base = GLib.file_test('/dev/shm', GLib.FileTest.IS_DIR) ? '/dev/shm' : GLib.get_tmp_dir();
    this.sessionDir = GLib.build_filenamev([base, `soleracapture-scroll-${Date.now()}`]);
    Gio.File.new_for_path(this.sessionDir).make_directory_with_parents(null);
  }

  start(): void {
    // Non-reactive hollow frame so mouse wheel & scrollbar go directly to the app underneath
    this.border = new St.Widget({
      reactive: false,
      x: Math.max(0, this.rect.x - 2),
      y: Math.max(0, this.rect.y - 2),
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
      text: 'Scroll Capture · 0 fotogramas · Desplaza el contenido ',
      y_align: 2, // Clutter.ActorAlign.CENTER
    });
    this.hud.add_child(this.statusLabel);

    const doneBtn = new St.Button({
      label: 'Finalizar',
      style: 'background-color: #f59e0b; color: #111827; font-weight: 700; border-radius: 6px; padding: 4px 10px; margin-left: 8px;',
    });
    doneBtn.connect('clicked', () => this.finish());
    this.hud.add_child(doneBtn);

    const cancelBtn = new St.Button({
      label: 'Cancelar',
      style: 'background-color: rgba(255,255,255,0.14); color: #f3f4f6; border-radius: 6px; padding: 4px 10px; margin-left: 6px;',
    });
    cancelBtn.connect('clicked', () => this.cancel());
    this.hud.add_child(cancelBtn);

    const hudX = Math.max(12, this.rect.x);
    const hudY = Math.min(
      global.stage.height - 52,
      this.rect.y >= 56 ? this.rect.y - 48 : this.rect.y + this.rect.height + 10,
    );
    this.hud.set_position(hudX, hudY);
    Main.layoutManager.uiGroup.add_child(this.hud);
    const [, , hudW, hudH] = this.hud.get_preferred_size();
    this.hudOverlapsRect = rectsIntersect(this.rect, {
      x: hudX,
      y: hudY,
      width: hudW || 420,
      height: hudH || 44,
    });

    this.captureTick();
    // Poll every 320ms while the user scrolls naturally; duplicate frames are skipped by hash
    this.timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 320, () => {
      if (this.stopped)
        return GLib.SOURCE_REMOVE;
      this.captureTick();
      return GLib.SOURCE_CONTINUE;
    });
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
    if (this.capturing || this.stopped || this.frameCount >= 120)
      return;
    this.capturing = true;

    // Hide the HUD if it overlaps the capture rectangle (e.g. full-height selections)
    // so its changing frame counter never appears inside frames or causes false diffs.
    const hideHud = this.hudOverlapsRect && Boolean(this.hud?.visible);
    if (hideHud)
      this.hud.hide();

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
        if (hideHud && !this.stopped)
          this.hud?.show();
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
            this.statusLabel?.set_text(`Scroll Capture · ${this.frameCount} fotogramas · Desplaza el contenido `);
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

  private cleanupUi(): void {
    this.stopped = true;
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
