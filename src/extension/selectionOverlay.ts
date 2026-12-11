import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
  computeHudPosition,
  findMonitorAtPoint,
  MonitorInfo,
  normalizeRect,
  Rect,
} from '../shared/core';
import { _, fmt } from '../shared/i18n';
import {
  CapturedWindowEntry,
  FrozenStage,
  pickColorAt,
  pickColorExactAt,
} from './compositorCapture';

export type OverlayMode = 'region' | 'window' | 'screen' | 'color';

export type OverlayResult =
  | { kind: 'region'; rect: Rect }
  | { kind: 'window'; entry: CapturedWindowEntry }
  | { kind: 'screen'; rect: Rect; monitorIndex: number | null }
  | { kind: 'color'; hex: string }
  | { kind: 'cancelled' };

interface MonitorBadgeWidgets {
  box: any;
  icon: any;
  title: any;
  subtitle: any;
}

export class SelectionOverlay {
  private root: any = null;
  private dimTop: any = null;
  private dimBottom: any = null;
  private dimLeft: any = null;
  private dimRight: any = null;
  private selectionFrame: any = null;
  private hud: any = null;
  private loupe: any = null;
  private swatch: any = null;
  private loupeLabel: any = null;
  private monitorBadges: MonitorBadgeWidgets[] = [];
  private grab: any = null;
  private monitorsChangedId = 0;

  private mode: OverlayMode;
  private frozen: FrozenStage;
  private windows: CapturedWindowEntry[];
  private monitors: MonitorInfo[];
  private selectedWindowIdx = 0;
  private selectedMonitorIdx = 0;

  private dragging = false;
  private startX = 0;
  private startY = 0;
  private curX = 0;
  private curY = 0;
  private selection: Rect | null = null;
  private lastHex = '#000000';
  private lastColorSampleMs = 0;
  private pickingColor = false;
  private resolved = false;
  private resolveFn: ((res: OverlayResult) => void) | null = null;

  constructor(
    mode: OverlayMode,
    frozen: FrozenStage,
    windows: CapturedWindowEntry[],
    monitors: MonitorInfo[] = [],
  ) {
    this.mode = mode;
    this.frozen = frozen;
    this.windows = windows;
    this.monitors = monitors;
  }

  open(): Promise<OverlayResult> {
    return new Promise(resolve => {
      this.resolveFn = resolve;
      const [px, py] = global.get_pointer();
      this.curX = px;
      this.curY = py;

      this.root = new St.Widget({
        reactive: true,
        can_focus: true,
        x: 0,
        y: 0,
        width: this.frozen.width,
        height: this.frozen.height,
        cursor_type: this.mode === 'screen' ? Clutter.CursorType.POINTER : Clutter.CursorType.CROSSHAIR,
      });

      // Frozen desktop background prevents UI/menus from shifting or appearing in capture
      const bg = new St.Widget({
        x: 0,
        y: 0,
        width: this.frozen.width,
        height: this.frozen.height,
        content: this.frozen.content,
      });
      this.root.add_child(bg);

      // 4 lightweight GPU-composited dimming bands + 1 border frame (no per-motion Cairo redraws)
      const dimClass = this.mode === 'screen' ? 'soleracapture-dim-screen' : 'soleracapture-dim';
      const makeDim = () =>
        new St.Widget({
          style_class: dimClass,
          reactive: false,
          visible: false,
        });
      this.dimTop = makeDim();
      this.dimBottom = makeDim();
      this.dimLeft = makeDim();
      this.dimRight = makeDim();
      this.selectionFrame = new St.Widget({
        style_class:
          this.mode === 'screen'
            ? 'soleracapture-selection-frame-screen'
            : 'soleracapture-selection-frame',
        reactive: false,
        visible: false,
      });
      this.root.add_child(this.dimTop);
      this.root.add_child(this.dimBottom);
      this.root.add_child(this.dimLeft);
      this.root.add_child(this.dimRight);
      this.root.add_child(this.selectionFrame);

      this.monitorBadges = [];
      if (this.mode === 'screen') {
        for (const mon of this.monitors) {
          const box = new St.BoxLayout({
            style_class: 'soleracapture-monitor-badge',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: false,
          });
          const header = new St.BoxLayout({
            style_class: 'soleracapture-monitor-badge-header',
            reactive: false,
          });
          const icon = new St.Icon({
            icon_name: 'video-display-symbolic',
            style_class: 'soleracapture-monitor-badge-icon',
          });
          const labelText = mon.isPrimary ? `${mon.name} · ${_('Primary')}` : mon.name;
          const title = new St.Label({
            style_class: 'soleracapture-monitor-badge-title',
            text: labelText,
            y_align: Clutter.ActorAlign.CENTER,
          });
          header.add_child(icon);
          header.add_child(title);
          const subtitle = new St.Label({
            style_class: 'soleracapture-monitor-badge-subtitle',
            text: `${mon.rect.width} × ${mon.rect.height}`,
          });
          box.add_child(header);
          box.add_child(subtitle);
          this.root.add_child(box);
          this.monitorBadges.push({ box, icon, title, subtitle });
        }
      }

      this.hud = new St.Label({
        style_class: 'soleracapture-hud',
        text: '',
      });
      this.root.add_child(this.hud);

      this.loupe = new St.BoxLayout({
        style_class: 'soleracapture-loupe',
      });
      this.swatch = new St.Widget({ style_class: 'soleracapture-swatch' });
      this.loupeLabel = new St.Label({ style_class: 'soleracapture-loupe-label', text: '' });
      this.loupe.add_child(this.swatch);
      this.loupe.add_child(this.loupeLabel);
      this.root.add_child(this.loupe);

      this.root.connect('button-press-event', (_a: any, ev: any) => this.onButtonPress(ev));
      this.root.connect('motion-event', (_a: any, ev: any) => this.onMotion(ev));
      this.root.connect('button-release-event', (_a: any, ev: any) => this.onButtonRelease(ev));
      this.root.connect('key-press-event', (_a: any, ev: any) => this.onKeyPress(ev));

      Main.layoutManager.uiGroup.add_child(this.root);

      try {
        this.grab = Main.pushModal(this.root);
      } catch (err) {
        logError(err, 'SoleraCapture: pushModal failed');
        this.finish({ kind: 'cancelled' });
        return;
      }

      if (
        !this.grab ||
        (typeof this.grab.is_revoked === 'function' && this.grab.is_revoked()) ||
        (typeof this.grab.get_seat_state === 'function' && this.grab.get_seat_state() === 0)
      ) {
        this.finish({ kind: 'cancelled' });
        return;
      }

      this.monitorsChangedId = Main.layoutManager.connect('monitors-changed', () => {
        this.finish({ kind: 'cancelled' });
      });

      const initialMon = findMonitorAtPoint(this.monitors, px, py);
      this.selectedMonitorIdx = initialMon >= 0 ? initialMon : 0;
      this.updateHoverWindow(px, py);
      if (this.mode === 'color')
        this.sampleColor(px, py);
      this.refreshUI();
    });
  }

  close(): void {
    this.finish({ kind: 'cancelled' });
  }

  private finish(result: OverlayResult): void {
    if (this.resolved)
      return;
    this.resolved = true;

    if (this.monitorsChangedId) {
      try {
        Main.layoutManager.disconnect(this.monitorsChangedId);
      } catch {}
      this.monitorsChangedId = 0;
    }
    if (this.grab) {
      try {
        Main.popModal(this.grab);
      } catch {}
      this.grab = null;
    }
    if (this.root) {
      this.root.destroy();
      this.root = null;
    }
    this.dimTop = null;
    this.dimBottom = null;
    this.dimLeft = null;
    this.dimRight = null;
    this.selectionFrame = null;
    this.monitorBadges = [];
    this.resolveFn?.(result);
    this.resolveFn = null;
  }

  private captureMonitorByIndex(idx: number): void {
    const mon = this.monitors[idx];
    if (mon) {
      this.finish({ kind: 'screen', rect: mon.rect, monitorIndex: mon.index });
    } else {
      this.finish({
        kind: 'screen',
        rect: { x: 0, y: 0, width: this.frozen.width, height: this.frozen.height },
        monitorIndex: null,
      });
    }
  }

  private commitColorAt(x: number, y: number): void {
    if (this.pickingColor || this.resolved)
      return;
    this.pickingColor = true;
    pickColorExactAt(x, y)
      .then(({ hex }) => {
        this.lastHex = hex;
        this.finish({ kind: 'color', hex });
      })
      .catch(() => {
        this.finish({ kind: 'color', hex: this.lastHex });
      });
  }

  private onButtonPress(event: any): number {
    const button = event.get_button();
    if (button === Clutter.BUTTON_SECONDARY) {
      this.finish({ kind: 'cancelled' });
      return Clutter.EVENT_STOP;
    }
    if (button !== Clutter.BUTTON_PRIMARY)
      return Clutter.EVENT_PROPAGATE;

    const [x, y] = event.get_coords();
    this.curX = x;
    this.curY = y;

    if (this.mode === 'color') {
      this.commitColorAt(x, y);
      return Clutter.EVENT_STOP;
    }

    if (this.mode === 'screen') {
      const idx = findMonitorAtPoint(this.monitors, x, y);
      this.captureMonitorByIndex(idx >= 0 ? idx : this.selectedMonitorIdx);
      return Clutter.EVENT_STOP;
    }

    if (this.mode === 'window') {
      const win = this.windows[this.selectedWindowIdx];
      if (win)
        this.finish({ kind: 'window', entry: win });
      else
        this.finish({ kind: 'cancelled' });
      return Clutter.EVENT_STOP;
    }

    this.dragging = true;
    this.startX = x;
    this.startY = y;
    this.selection = normalizeRect(x, y, x, y, this.frozen.width, this.frozen.height);
    this.refreshUI();
    return Clutter.EVENT_STOP;
  }

  private onMotion(event: any): number {
    const [x, y] = event.get_coords();
    this.curX = x;
    this.curY = y;

    if (this.mode === 'region' && this.dragging) {
      this.selection = normalizeRect(
        this.startX,
        this.startY,
        x,
        y,
        this.frozen.width,
        this.frozen.height,
      );
    } else if (this.mode === 'window') {
      this.updateHoverWindow(x, y);
    } else if (this.mode === 'screen') {
      const idx = findMonitorAtPoint(this.monitors, x, y);
      if (idx >= 0)
        this.selectedMonitorIdx = idx;
    }

    if (this.mode === 'color')
      this.sampleColor(x, y);

    this.refreshUI();
    return Clutter.EVENT_STOP;
  }

  private onButtonRelease(event: any): number {
    if (this.mode !== 'region' || !this.dragging || event.get_button() !== Clutter.BUTTON_PRIMARY)
      return Clutter.EVENT_PROPAGATE;

    this.dragging = false;
    const [x, y] = event.get_coords();
    const rect = normalizeRect(
      this.startX,
      this.startY,
      x,
      y,
      this.frozen.width,
      this.frozen.height,
    );
    if (rect.width >= 4 && rect.height >= 4)
      this.finish({ kind: 'region', rect });
    else
      this.refreshUI();
    return Clutter.EVENT_STOP;
  }

  private onKeyPress(event: any): number {
    const key = event.get_key_symbol();

    if (key === Clutter.KEY_Escape) {
      this.finish({ kind: 'cancelled' });
      return Clutter.EVENT_STOP;
    }

    if (this.mode === 'screen') {
      if (key === Clutter.KEY_a || key === Clutter.KEY_A) {
        this.finish({
          kind: 'screen',
          rect: { x: 0, y: 0, width: this.frozen.width, height: this.frozen.height },
          monitorIndex: null,
        });
        return Clutter.EVENT_STOP;
      }

      if (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) {
        this.captureMonitorByIndex(this.selectedMonitorIdx);
        return Clutter.EVENT_STOP;
      }

      if (this.monitors.length > 0) {
        if (key >= Clutter.KEY_1 && key <= Clutter.KEY_9) {
          const numIdx = key - Clutter.KEY_1;
          if (numIdx < this.monitors.length) {
            this.captureMonitorByIndex(numIdx);
            return Clutter.EVENT_STOP;
          }
        }
        if (key >= Clutter.KEY_KP_1 && key <= Clutter.KEY_KP_9) {
          const numIdx = key - Clutter.KEY_KP_1;
          if (numIdx < this.monitors.length) {
            this.captureMonitorByIndex(numIdx);
            return Clutter.EVENT_STOP;
          }
        }

        if (
          key === Clutter.KEY_Tab ||
          key === Clutter.KEY_Right ||
          key === Clutter.KEY_Down
        ) {
          this.selectedMonitorIdx = (this.selectedMonitorIdx + 1) % this.monitors.length;
          this.refreshUI();
          return Clutter.EVENT_STOP;
        }
        if (
          key === Clutter.KEY_ISO_Left_Tab ||
          key === Clutter.KEY_Left ||
          key === Clutter.KEY_Up
        ) {
          this.selectedMonitorIdx =
            (this.selectedMonitorIdx - 1 + this.monitors.length) % this.monitors.length;
          this.refreshUI();
          return Clutter.EVENT_STOP;
        }
      }

      return Clutter.EVENT_PROPAGATE;
    }

    if (key === Clutter.KEY_Tab || key === Clutter.KEY_ISO_Left_Tab) {
      if (this.mode === 'region') {
        this.mode = 'window';
      } else if (this.mode === 'window' && this.windows.length > 0) {
        const delta = key === Clutter.KEY_ISO_Left_Tab ? -1 : 1;
        this.selectedWindowIdx = (this.selectedWindowIdx + delta + this.windows.length) % this.windows.length;
      }
      this.refreshUI();
      return Clutter.EVENT_STOP;
    }

    if ((key === Clutter.KEY_c || key === Clutter.KEY_C) && this.mode === 'color') {
      this.commitColorAt(this.curX, this.curY);
      return Clutter.EVENT_STOP;
    }

    if (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) {
      if (this.mode === 'window' && this.windows[this.selectedWindowIdx])
        this.finish({ kind: 'window', entry: this.windows[this.selectedWindowIdx] });
      else if (this.mode === 'color')
        this.commitColorAt(this.curX, this.curY);
      return Clutter.EVENT_STOP;
    }

    return Clutter.EVENT_PROPAGATE;
  }

  private updateHoverWindow(x: number, y: number): void {
    const idx = this.windows.findIndex(
      w =>
        x >= w.rect.x &&
        x <= w.rect.x + w.rect.width &&
        y >= w.rect.y &&
        y <= w.rect.y + w.rect.height,
    );
    if (idx >= 0)
      this.selectedWindowIdx = idx;
  }

  private sampleColor(x: number, y: number): void {
    const now = GLib.get_monotonic_time() / 1000;
    if (now - this.lastColorSampleMs < 35)
      return;
    this.lastColorSampleMs = now;

    pickColorAt(x, y)
      .then(({ hex }) => {
        if (this.resolved)
          return;
        this.lastHex = hex;
        this.swatch?.set_style(`background-color: ${hex};`);
        this.loupeLabel?.set_text(`${hex}  (${Math.round(this.curX)}, ${Math.round(this.curY)})`);
      })
      .catch(() => {});
  }

  private getActiveMonitorRect(): Rect {
    if (this.monitors.length > 0) {
      const idx =
        this.mode === 'screen'
          ? this.selectedMonitorIdx
          : findMonitorAtPoint(this.monitors, this.curX, this.curY);
      const mon = this.monitors[idx] ?? this.monitors[0];
      if (mon)
        return mon.rect;
    }
    return { x: 0, y: 0, width: this.frozen.width, height: this.frozen.height };
  }

  private updateDimBands(activeRect: Rect | null): void {
    if (!this.dimTop || !this.dimBottom || !this.dimLeft || !this.dimRight || !this.selectionFrame)
      return;

    const w = this.frozen.width;
    const h = this.frozen.height;

    if (this.mode === 'color') {
      this.dimTop.visible = false;
      this.dimBottom.visible = false;
      this.dimLeft.visible = false;
      this.dimRight.visible = false;
      this.selectionFrame.visible = false;
      return;
    }

    if (!activeRect || activeRect.width <= 0 || activeRect.height <= 0) {
      this.dimTop.set_position(0, 0);
      this.dimTop.set_size(w, h);
      this.dimTop.visible = true;
      this.dimBottom.visible = false;
      this.dimLeft.visible = false;
      this.dimRight.visible = false;
      this.selectionFrame.visible = false;
      return;
    }

    const rx = Math.max(0, Math.min(w, Math.round(activeRect.x)));
    const ry = Math.max(0, Math.min(h, Math.round(activeRect.y)));
    const rr = Math.max(rx, Math.min(w, Math.round(activeRect.x + activeRect.width)));
    const rb = Math.max(ry, Math.min(h, Math.round(activeRect.y + activeRect.height)));
    const rw = rr - rx;
    const rh = rb - ry;

    this.dimTop.set_position(0, 0);
    this.dimTop.set_size(w, ry);
    this.dimTop.visible = ry > 0;

    this.dimBottom.set_position(0, rb);
    this.dimBottom.set_size(w, h - rb);
    this.dimBottom.visible = h - rb > 0;

    this.dimLeft.set_position(0, ry);
    this.dimLeft.set_size(rx, rh);
    this.dimLeft.visible = rx > 0 && rh > 0;

    this.dimRight.set_position(rr, ry);
    this.dimRight.set_size(w - rr, rh);
    this.dimRight.visible = w - rr > 0 && rh > 0;

    this.selectionFrame.set_position(rx, ry);
    this.selectionFrame.set_size(rw, rh);
    this.selectionFrame.visible = rw > 0 && rh > 0;
  }

  private refreshUI(): void {
    if (!this.hud || !this.loupe)
      return;

    let activeRect: Rect | null = null;
    if (this.mode === 'screen') {
      const mon = this.monitors[this.selectedMonitorIdx];
      activeRect = mon?.rect ?? null;
      if (mon) {
        const rangeHint = this.monitors.length > 1 ? fmt(_(' · Tab/1-{last}: switch'), { last: Math.min(9, this.monitors.length) }) : '';
        this.hud.set_text(
          fmt(_('{monitor} · Click/Enter: capture{switchHint} · A: all · Esc: cancel'), {
            monitor: `${mon.name} (${mon.rect.width}×${mon.rect.height})`,
            switchHint: rangeHint,
          }),
        );
      } else {
        this.hud.set_text(_('Click/Enter: capture screen · Esc: cancel'));
      }
      this.loupe.visible = false;

      for (let i = 0; i < this.monitorBadges.length; i++) {
        const badge = this.monitorBadges[i];
        const m = this.monitors[i];
        const isActive = i === this.selectedMonitorIdx;
        badge.box.set_style_class_name(
          isActive ? 'soleracapture-monitor-badge-active' : 'soleracapture-monitor-badge',
        );
        badge.icon.set_icon_name(isActive ? 'camera-photo-symbolic' : 'video-display-symbolic');
        badge.subtitle.set_text(
          isActive
            ? `${m.rect.width} × ${m.rect.height}  ·  ${_('Click to capture')}`
            : `${m.rect.width} × ${m.rect.height}`,
        );
        const [, , natW, natH] = badge.box.get_preferred_size();
        const bw = natW || 260;
        const bh = natH || 84;
        badge.box.set_position(
          m.rect.x + Math.round((m.rect.width - bw) / 2),
          m.rect.y + Math.round((m.rect.height - bh) / 2),
        );
      }
    } else if (this.mode === 'region') {
      if (this.selection && this.selection.width > 0 && this.selection.height > 0)
        activeRect = this.selection;
      const dims = this.selection ? `${this.selection.width} × ${this.selection.height}  ·  ` : '';
      this.hud.set_text(dims + _('Drag to capture · Tab: windows · Esc: cancel'));
      this.swatch.visible = false;
      this.loupeLabel.set_text(
        this.selection
          ? `${this.selection.width}×${this.selection.height}  (${Math.round(this.curX)}, ${Math.round(this.curY)})`
          : `(${Math.round(this.curX)}, ${Math.round(this.curY)})`,
      );
      this.loupe.visible = true;
    } else if (this.mode === 'window') {
      const win = this.windows[this.selectedWindowIdx];
      activeRect = win?.rect ?? null;
      if (win) {
        const tag = win.isOccluded ? ` [${_('Covered')}]` : '';
        this.hud.set_text(
          fmt(_('Window ({current}/{total}): {title} · Tab: switch · Click/Enter: capture'), {
            current: this.selectedWindowIdx + 1,
            total: this.windows.length,
            title: win.title + tag,
          }),
        );
      } else {
        this.hud.set_text(_('No windows available · Esc: cancel'));
      }
      this.loupe.visible = false;
    } else {
      this.hud.set_text(fmt(_('Color picker: {hex} · Click/Enter: copy · Esc: cancel'), { hex: this.lastHex }));
      this.swatch.visible = true;
      this.loupe.visible = true;
    }

    this.updateDimBands(activeRect);

    const activeMon = this.getActiveMonitorRect();
    const [, , hudNatW] = this.hud.get_preferred_size();
    const hudPos = computeHudPosition(activeMon, hudNatW || this.hud.width || 480, 24);
    this.hud.set_position(hudPos.x, hudPos.y);

    const lx = this.curX + 20 + 180 > activeMon.x + activeMon.width ? this.curX - 190 : this.curX + 20;
    const ly = this.curY + 20 + 48 > activeMon.y + activeMon.height ? this.curY - 56 : this.curY + 20;
    this.loupe.set_position(
      Math.max(activeMon.x + 8, Math.round(lx)),
      Math.max(activeMon.y + 8, Math.round(ly)),
    );
  }
}
