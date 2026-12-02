import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { normalizeRect, Rect } from '../shared/core';
import {
  CapturedWindowEntry,
  FrozenStage,
  pickColorAt,
} from './compositorCapture';

export type OverlayMode = 'region' | 'window' | 'color';

export type OverlayResult =
  | { kind: 'region'; rect: Rect }
  | { kind: 'window'; entry: CapturedWindowEntry }
  | { kind: 'color'; hex: string }
  | { kind: 'cancelled' };

export class SelectionOverlay {
  private root: any = null;
  private canvas: any = null;
  private hud: any = null;
  private loupe: any = null;
  private swatch: any = null;
  private loupeLabel: any = null;
  private grab: any = null;

  private mode: OverlayMode;
  private frozen: FrozenStage;
  private windows: CapturedWindowEntry[];
  private selectedWindowIdx = 0;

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

  constructor(mode: OverlayMode, frozen: FrozenStage, windows: CapturedWindowEntry[]) {
    this.mode = mode;
    this.frozen = frozen;
    this.windows = windows;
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
        cursor_type: Clutter.CursorType.CROSSHAIR,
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
    this.resolveFn?.(result);
    this.resolveFn = null;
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

  private refreshUI(): void {
    if (!this.hud || !this.loupe)
      return;

    if (this.mode === 'region') {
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

    const hudW = Math.min(this.frozen.width - 40, this.hud.width || 480);
    this.hud.set_position(Math.round((this.frozen.width - hudW) / 2), 24);

    const lx = this.curX + 20 + 180 > this.frozen.width ? this.curX - 190 : this.curX + 20;
    const ly = this.curY + 20 + 48 > this.frozen.height ? this.curY - 56 : this.curY + 20;
    this.loupe.set_position(Math.max(8, Math.round(lx)), Math.max(8, Math.round(ly)));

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

    if (this.mode !== 'color') {
      cr.setSourceRGBA(0, 0, 0, 0.42);
      cr.rectangle(0, 0, w, h);
      if (activeRect) {
        // Cut out the active selection/window using even-odd fill rule
        cr.setFillRule(1); // CAIRO_FILL_RULE_EVEN_ODD
        cr.rectangle(activeRect.x, activeRect.y, activeRect.width, activeRect.height);
      }
      cr.fill();
    }

    if (activeRect) {
      cr.setSourceRGBA(0.96, 0.62, 0.04, 0.95);
      cr.setLineWidth(2);
      cr.rectangle(activeRect.x + 1, activeRect.y + 1, Math.max(0, activeRect.width - 2), Math.max(0, activeRect.height - 2));
      cr.stroke();
    }

    cr.$dispose();
  }
}
