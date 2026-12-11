import GLib from 'gi://GLib';
import {
  computeThumbnailPosition,
  PIN_WINDOW_PREFIX,
  THUMB_WINDOW_PREFIX,
} from '../shared/core';

const ALLOWED_APP_IDS = new Set([
  'org.soleralinux.Capture.Pin',
  'org.soleralinux.Capture.Thumbnail',
  'org.soleralinux.Capture.Recorder',
]);

function isSoleraUiWindow(metaWin: any): boolean {
  const appId = String(metaWin.get_gtk_application_id?.() || '');
  if (ALLOWED_APP_IDS.has(appId))
    return true;
  const wmClass = String(metaWin.get_wm_class?.() || '').toLowerCase();
  const wmInstance = String(metaWin.get_wm_class_instance?.() || '').toLowerCase();
  return (
    wmClass.startsWith('org.soleralinux.capture.') ||
    wmInstance.startsWith('org.soleralinux.capture.') ||
    wmClass === 'soleracapture-ui' ||
    wmInstance === 'soleracapture-ui'
  );
}

export class PinWindowTracker {
  private createdId = 0;
  private watched = new Map<any, { titleId: number; unmanagedId: number }>();

  enable(): void {
    this.createdId = global.display.connect('window-created', (_d: any, metaWin: any) => {
      this.inspectWindow(metaWin);
    });
  }

  disable(): void {
    if (this.createdId) {
      global.display.disconnect(this.createdId);
      this.createdId = 0;
    }
    for (const [metaWin, ids] of this.watched) {
      try {
        metaWin.disconnect(ids.titleId);
      } catch {}
      try {
        metaWin.disconnect(ids.unmanagedId);
      } catch {}
    }
    this.watched.clear();
  }

  private unwatch(metaWin: any): void {
    const ids = this.watched.get(metaWin);
    if (!ids)
      return;
    this.watched.delete(metaWin);
    try {
      metaWin.disconnect(ids.titleId);
    } catch {}
    try {
      metaWin.disconnect(ids.unmanagedId);
    } catch {}
  }

  private inspectWindow(metaWin: any): void {
    const title = metaWin.get_title?.() || '';
    if (this.applyIfMatching(metaWin, title))
      return;

    // Title may arrive one tick after window-created on Wayland
    const titleId = metaWin.connect('notify::title', () => {
      if (this.applyIfMatching(metaWin, metaWin.get_title?.() || ''))
        this.unwatch(metaWin);
    });
    const unmanagedId = metaWin.connect('unmanaged', () => {
      this.unwatch(metaWin);
    });
    this.watched.set(metaWin, { titleId, unmanagedId });
  }

  private applyIfMatching(metaWin: any, title: string): boolean {
    const isPin = title.startsWith(PIN_WINDOW_PREFIX);
    const isThumb = title.startsWith(THUMB_WINDOW_PREFIX);
    if ((!isPin && !isThumb) || !isSoleraUiWindow(metaWin))
      return false;

    metaWin.make_above();
    metaWin.stick();

    if (isThumb) {
      // Position thumbnail at bottom-right of current monitor once its frame size is known
      GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        try {
          const monIdx = global.display.get_current_monitor();
          const wa = metaWin.get_work_area_for_monitor(monIdx);
          const frame = metaWin.get_frame_rect();
          const pos = computeThumbnailPosition(
            { x: wa.x, y: wa.y, width: wa.width, height: wa.height },
            frame.width || 316,
            frame.height || 235,
          );
          metaWin.move_frame(false, pos.x, pos.y);
        } catch {}
        return GLib.SOURCE_REMOVE;
      });
    }
    return true;
  }
}
