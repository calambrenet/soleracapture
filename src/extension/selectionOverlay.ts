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
import {
  CapturedWindowEntry,
  FrozenStage,
  pickColorAt,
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
  private canvas: any = null;
  private hud: any = null;
  private loupe: any = null;
  private swatch: any = null;
  private loupeLabel: any = null;
  private monitorBadges: MonitorBadgeWidgets[] = [];
  private grab: any = null;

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

      this.canvas = new St.DrawingArea({
        x: 0,
        y: 0,
        width: this.frozen.width,
        height: this.frozen.height,
      });
      this.canvas.connect('repaint', (area: any) => this.drawOverlay(area));
      this.root.add_child(this.canvas);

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
          const labelText = mon.isPrimary ? `${mon.name} · Principal` : mon.name;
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

      // shortcut: Fase 1 loupe shows live color swatch + HEX + coords; upgrade to 9x9 pixel zoom grid in Fase 2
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
      this.grab = Main.pushModal(this.root);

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

    if (this.grab) {
      Main.popModal(this.grab);
      this.grab = null;
    }
    if (this.root) {
      this.root.destroy();
      this.root = null;
    }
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
      this.finish({ kind: 'color', hex: this.lastHex });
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
    const state = event.get_state();
    const step = (state & Clutter.ModifierType.SHIFT_MASK) ? 10 : 1;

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
      this.finish({ kind: 'color', hex: this.lastHex });
      return Clutter.EVENT_STOP;
    }

    if (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) {
      if (this.mode === 'region' && this.selection && this.selection.width >= 4 && this.selection.height >= 4)
        this.finish({ kind: 'region', rect: this.selection });
      else if (this.mode === 'window' && this.windows[this.selectedWindowIdx])
        this.finish({ kind: 'window', entry: this.windows[this.selectedWindowIdx] });
      else if (this.mode === 'color')
        this.finish({ kind: 'color', hex: this.lastHex });
      return Clutter.EVENT_STOP;
    }

    if (this.mode === 'region' && this.selection) {
      if (key === Clutter.KEY_Left)
        this.selection.x = Math.max(0, this.selection.x - step);
      else if (key === Clutter.KEY_Right)
        this.selection.x = Math.min(this.frozen.width - this.selection.width, this.selection.x + step);
      else if (key === Clutter.KEY_Up)
        this.selection.y = Math.max(0, this.selection.y - step);
      else if (key === Clutter.KEY_Down)
        this.selection.y = Math.min(this.frozen.height - this.selection.height, this.selection.y + step);
      else
        return Clutter.EVENT_PROPAGATE;

      this.refreshUI();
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

  private refreshUI(): void {
    if (!this.hud || !this.loupe)
      return;

    if (this.mode === 'screen') {
      const mon = this.monitors[this.selectedMonitorIdx];
      if (mon) {
        const rangeHint = this.monitors.length > 1 ? ` · Tab/1-${Math.min(9, this.monitors.length)}: cambiar` : '';
        this.hud.set_text(
          `${mon.name} (${mon.rect.width}×${mon.rect.height}) · Clic/Enter: capturar${rangeHint} · A: todas · Esc: cancelar`,
        );
      } else {
        this.hud.set_text('Clic/Enter: capturar pantalla · Esc: cancelar');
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
            ? `${m.rect.width} × ${m.rect.height}  ·  Clic para capturar`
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
      const dims = this.selection ? `${this.selection.width} × ${this.selection.height}  ·  ` : '';
      this.hud.set_text(`${dims}Arrastra para capturar · Tab: ventanas · Esc: cancelar`);
      this.swatch.visible = false;
      this.loupeLabel.set_text(
        this.selection
          ? `${this.selection.width}×${this.selection.height}  (${Math.round(this.curX)}, ${Math.round(this.curY)})`
          : `(${Math.round(this.curX)}, ${Math.round(this.curY)})`,
      );
      this.loupe.visible = true;
    } else if (this.mode === 'window') {
      const win = this.windows[this.selectedWindowIdx];
      if (win) {
        const tag = win.isOccluded ? ' [Ocluida]' : '';
        this.hud.set_text(
          `Ventana (${this.selectedWindowIdx + 1}/${this.windows.length}): ${win.title}${tag}  ·  Tab: cambiar · Clic/Enter: capturar`,
        );
      } else {
        this.hud.set_text('No hay ventanas disponibles · Esc: cancelar');
      }
      this.loupe.visible = false;
    } else {
      this.hud.set_text(`Selector de color: ${this.lastHex}  ·  Clic/Enter: copiar · Esc: cancelar`);
      this.swatch.visible = true;
      this.loupe.visible = true;
    }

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

    this.canvas?.queue_repaint();
  }

  private drawOverlay(area: any): void {
    const cr = area.get_context();
    const [w, h] = area.get_surface_size();

    let activeRect: Rect | null = null;
    if (this.mode === 'region' && this.selection && this.selection.width > 0 && this.selection.height > 0)
      activeRect = this.selection;
    else if (this.mode === 'window' && this.windows[this.selectedWindowIdx])
      activeRect = this.windows[this.selectedWindowIdx].rect;
    else if (this.mode === 'screen' && this.monitors[this.selectedMonitorIdx])
      activeRect = this.monitors[this.selectedMonitorIdx].rect;

    if (this.mode !== 'color') {
      cr.setSourceRGBA(0, 0, 0, this.mode === 'screen' ? 0.50 : 0.42);
      cr.rectangle(0, 0, w, h);
      if (activeRect) {
        // Cut out the active selection/window/monitor using even-odd fill rule
        cr.setFillRule(1); // CAIRO_FILL_RULE_EVEN_ODD
        cr.rectangle(activeRect.x, activeRect.y, activeRect.width, activeRect.height);
      }
      cr.fill();
    }

    if (activeRect) {
      const lineW = this.mode === 'screen' ? 4 : 2;
      const inset = lineW / 2;
      cr.setSourceRGBA(0.96, 0.62, 0.04, 0.95);
      cr.setLineWidth(lineW);
      cr.rectangle(
        activeRect.x + inset,
        activeRect.y + inset,
        Math.max(0, activeRect.width - lineW),
        Math.max(0, activeRect.height - lineW),
      );
      cr.stroke();
    }

    cr.$dispose();
  }
}
