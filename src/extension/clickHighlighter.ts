import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
  BUTTON1_MASK,
  BUTTON2_MASK,
  BUTTON3_MASK,
  detectNewlyPressedButtons,
} from '../shared/core';

const POLL_INTERVAL_MS = 16;
const DEDUP_WINDOW_MS = 85;
const RING_BASE_SIZE = 48;
const DOT_BASE_SIZE = 14;

function buttonToMask(button: number): number {
  if (button === 1)
    return BUTTON1_MASK;
  if (button === 2)
    return BUTTON2_MASK;
  if (button === 3)
    return BUTTON3_MASK;
  return 0;
}

export class ClickHighlighter {
  private enabled = false;
  private stageCaptureId = 0;
  private pollId = 0;
  private lastMask = 0;
  private lastClickMs: Record<number, number> = {};
  private activeActors = new Set<any>();
  private pendingTimers = new Set<number>();

  setEnabled(enable: boolean): void {
    if (this.enabled === enable)
      return;
    if (enable)
      this.start();
    else
      this.stop();
  }

  destroy(): void {
    this.stop();
    for (const tid of this.pendingTimers) {
      try {
        GLib.source_remove(tid);
      } catch {}
    }
    this.pendingTimers.clear();

    for (const actor of this.activeActors) {
      try {
        actor.destroy();
      } catch {}
    }
    this.activeActors.clear();
  }

  private start(): void {
    this.enabled = true;
    const [, , initialMods] = global.get_pointer();
    this.lastMask = initialMods || 0;
    this.lastClickMs = {};

    // Catch fast taps on GNOME Shell UI (panel, overview, menus) immediately
    this.stageCaptureId = global.stage.connect('captured-event', (_stage: any, event: any) => {
      if (event.type() === Clutter.EventType.BUTTON_PRESS) {
        const btn = event.get_button();
        if (btn >= 1 && btn <= 3) {
          const [x, y] = event.get_coords();
          this.lastMask |= buttonToMask(btn);
          this.triggerClick(x, y, btn);
        }
      }
      return Clutter.EVENT_PROPAGATE;
    });

    // Poll compositor pointer mask so clicks inside Wayland/XWayland app windows are always caught
    this.pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_INTERVAL_MS, () => {
      if (!this.enabled) {
        this.pollId = 0;
        return GLib.SOURCE_REMOVE;
      }
      const [x, y, mods] = global.get_pointer();
      const pressed = detectNewlyPressedButtons(this.lastMask, mods || 0);
      this.lastMask = mods || 0;
      for (const btn of pressed)
        this.triggerClick(x, y, btn);
      return GLib.SOURCE_CONTINUE;
    });
  }

  private stop(): void {
    this.enabled = false;
    if (this.stageCaptureId) {
      try {
        global.stage.disconnect(this.stageCaptureId);
      } catch {}
      this.stageCaptureId = 0;
    }
    if (this.pollId) {
      try {
        GLib.source_remove(this.pollId);
      } catch {}
      this.pollId = 0;
    }
    this.lastMask = 0;
  }

  private triggerClick(x: number, y: number, button: number): void {
    const now = GLib.get_monotonic_time() / 1000;
    const prev = this.lastClickMs[button] ?? 0;
    if (now - prev < DEDUP_WINDOW_MS)
      return;
    this.lastClickMs[button] = now;
    this.spawnRipple(x, y, button);
  }

  private spawnRipple(x: number, y: number, button: number): void {
    const outerClass =
      button === 3
        ? 'soleracapture-click-ring-right'
        : button === 2
          ? 'soleracapture-click-ring-middle'
          : 'soleracapture-click-ring-left';
    const dotClass =
      button === 3
        ? 'soleracapture-click-dot-right'
        : button === 2
          ? 'soleracapture-click-dot-middle'
          : 'soleracapture-click-dot-left';

    // 1. Center pulse dot
    this.animateCircle(x, y, DOT_BASE_SIZE, dotClass, 0.55, 1.35, 210, 220);

    // 2. Primary expanding outer ring
    this.animateCircle(x, y, RING_BASE_SIZE, outerClass, 0.25, 1.6, 240, 380);

    // 3. Delayed inner concentric ring (macOS-style double ripple)
    const tid = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 75, () => {
      this.pendingTimers.delete(tid);
      this.animateCircle(x, y, RING_BASE_SIZE, 'soleracapture-click-ring-inner', 0.2, 1.15, 215, 340);
      return GLib.SOURCE_REMOVE;
    });
    this.pendingTimers.add(tid);
  }

  private animateCircle(
    x: number,
    y: number,
    size: number,
    styleClass: string,
    startScale: number,
    endScale: number,
    startOpacity: number,
    duration: number,
  ): void {
    const circle = new St.Widget({
      style_class: styleClass,
      x: Math.round(x - size / 2),
      y: Math.round(y - size / 2),
      width: size,
      height: size,
      opacity: startOpacity,
      reactive: false,
      can_focus: false,
    });
    circle.set_pivot_point(0.5, 0.5);
    circle.set_scale(startScale, startScale);

    Main.layoutManager.uiGroup.add_child(circle);
    this.activeActors.add(circle);

    circle.ease({
      scale_x: endScale,
      scale_y: endScale,
      opacity: 0,
      duration,
      mode: Clutter.AnimationMode.EASE_OUT_QUAD,
      onStopped: () => {
        this.activeActors.delete(circle);
        try {
          circle.destroy();
        } catch {}
      },
    });
  }
}
