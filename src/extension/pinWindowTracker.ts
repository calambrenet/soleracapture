import {
  computeThumbnailPosition,
  isSoleraAppId,
  PIN_WINDOW_PREFIX,
  THUMB_WINDOW_PREFIX,
} from '../shared/core';

function isSoleraUiWindow(metaWin: any): boolean {
  return isSoleraAppId(
    metaWin.get_gtk_application_id?.(),
    metaWin.get_wm_class?.(),
    metaWin.get_wm_class_instance?.(),
  );
}

export class PinWindowTracker {
  private createdId = 0;
  private watched = new Map<any, number[]>();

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
    for (const metaWin of [...this.watched.keys()])
      this.unwatch(metaWin);
  }

  private unwatch(metaWin: any): void {
    const ids = this.watched.get(metaWin);
    if (!ids)
      return;
    this.watched.delete(metaWin);
    for (const id of ids) {
      try {
        metaWin.disconnect(id);
      } catch {}
    }
  }

  private inspectWindow(metaWin: any): void {
    if (this.applyIfMatching(metaWin))
      return;

    // On Wayland the title and the app-id arrive in separate requests after
    // window-created (GTK sends the title first), so re-check on each of them.
    const recheck = () => this.applyIfMatching(metaWin);
    this.watched.set(metaWin, [
      metaWin.connect('notify::title', recheck),
      metaWin.connect('notify::wm-class', recheck),
      metaWin.connect('notify::gtk-application-id', recheck),
      metaWin.connect('unmanaged', () => this.unwatch(metaWin)),
    ]);
  }

  private applyIfMatching(metaWin: any): boolean {
    const title: string = metaWin.get_title?.() || '';
    const isPin = title.startsWith(PIN_WINDOW_PREFIX);
    const isThumb = title.startsWith(THUMB_WINDOW_PREFIX);
    if ((!isPin && !isThumb) || !isSoleraUiWindow(metaWin))
      return false;

    this.unwatch(metaWin);
    // Mutter stacks and centers new windows right before showing them, so changing the
    // layer or the position any earlier is either rejected or overwritten
    if (metaWin.get_compositor_private()?.visible) {
      this.keepAbove(metaWin, isThumb);
    } else {
      this.watched.set(metaWin, [
        metaWin.connect('shown', () => {
          this.unwatch(metaWin);
          this.keepAbove(metaWin, isThumb);
        }),
        metaWin.connect('unmanaged', () => this.unwatch(metaWin)),
      ]);
    }
    return true;
  }

  private keepAbove(metaWin: any, isThumb: boolean): void {
    metaWin.make_above();
    metaWin.stick();
    if (!isThumb)
      return;

    // Thumbnails go to the bottom-right corner of the current monitor
    const wa = metaWin.get_work_area_for_monitor(global.display.get_current_monitor());
    const frame = metaWin.get_frame_rect();
    const pos = computeThumbnailPosition(
      { x: wa.x, y: wa.y, width: wa.width, height: wa.height },
      frame.width,
      frame.height,
    );
    metaWin.move_frame(false, pos.x, pos.y);
  }
}
