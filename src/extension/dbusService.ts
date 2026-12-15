import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
  DBUS_IFACE_XML,
  DBUS_NAME,
  DBUS_PATH,
  isSoleraCliArgv,
  MonitorInfo,
  Rect,
  WindowInfo,
} from '../shared/core';
import { _ } from '../shared/i18n';

function getSenderPid(sender: string): Promise<number> {
  return new Promise((resolve, reject) => {
    Gio.DBus.session.call(
      'org.freedesktop.DBus',
      '/org/freedesktop/DBus',
      'org.freedesktop.DBus',
      'GetConnectionUnixProcessID',
      new GLib.Variant('(s)', [sender]),
      new GLib.VariantType('(u)'),
      Gio.DBusCallFlags.NONE,
      1000,
      null,
      (bus: any, res: any) => {
        try {
          resolve(bus.call_finish(res).deepUnpack()[0]);
        } catch (err) {
          reject(err);
        }
      },
    );
  });
}

function readArgv(pid: number): Promise<string[]> {
  return new Promise((resolve, reject) => {
    Gio.File.new_for_path(`/proc/${pid}/cmdline`).load_contents_async(null, (file: any, res: any) => {
      try {
        const [, bytes] = file.load_contents_finish(res);
        resolve(new TextDecoder().decode(bytes).split('\0').filter(Boolean));
      } catch (err) {
        reject(err);
      }
    });
  });
}

export type RecordingControlAction = 'toggle-pause' | 'stop' | 'cancel';

export interface CaptureServiceBackend {
  captureRegionInteractive(includeCursor: boolean, tempFile: boolean): Promise<string>;
  captureScreenDirect(includeCursor: boolean, tempFile: boolean): Promise<string>;
  captureWindow(windowId: number, includeCursor: boolean, tempFile: boolean): Promise<string>;
  listWindows(): WindowInfo[];
  listMonitors(): MonitorInfo[];
  pickColorInteractive(): Promise<string>;
  selectRegionInteractive(): Promise<Rect | null>;
  getStageSize(): [number, number];
  notifySaved(title: string, body: string, filePath: string): void;
  setRecordingState(
    active: boolean,
    paused: boolean,
    elapsedSec: number,
    format: string,
    showClicks: boolean,
    sender: string,
  ): void;
  onRecorderSenderVanished(sender: string): void;
}

export class CaptureDBusService {
  private exported: any = null;
  private ownerId = 0;
  private recorderWatchId = 0;
  private watchedSender = '';

  constructor(private backend: CaptureServiceBackend) {}

  enable(): void {
    const impl = {
      CaptureRegionAsync: ([includeCursor, tempFile]: [boolean, boolean], invocation: any) => {
        this.replyAsync(invocation, () => this.backend.captureRegionInteractive(includeCursor, tempFile));
      },
      CaptureScreenAsync: ([includeCursor, tempFile]: [boolean, boolean], invocation: any) => {
        const notice = this.externalCaptureNotice(
          invocation,
          _('Another program took a screenshot through D-Bus'),
        );
        this.replyAsync(invocation, () => this.backend.captureScreenDirect(includeCursor, tempFile), notice);
      },
      CaptureWindowAsync: (
        [windowId, includeCursor, tempFile]: [number, boolean, boolean],
        invocation: any,
      ) => {
        const notice =
          windowId > 0
            ? this.externalCaptureNotice(invocation, _('Another program captured a window through D-Bus'))
            : null;
        this.replyAsync(
          invocation,
          () => this.backend.captureWindow(windowId, includeCursor, tempFile),
          notice,
        );
      },
      ListWindows: (): string => JSON.stringify(this.backend.listWindows()),
      ListMonitors: (): string => JSON.stringify(this.backend.listMonitors()),
      PickColorAsync: (_params: [], invocation: any) => {
        this.replyAsync(invocation, () => this.backend.pickColorInteractive());
      },
      SelectRegionAsync: (_params: [], invocation: any) => {
        this.backend
          .selectRegionInteractive()
          .then(rect => {
            const r = rect ?? { x: 0, y: 0, width: 0, height: 0 };
            invocation.return_value(new GLib.Variant('(iiii)', [r.x, r.y, r.width, r.height]));
          })
          .catch(err =>
            invocation.return_dbus_error(
              `${DBUS_NAME}.Error`,
              err instanceof Error ? err.message : String(err),
            ),
          );
      },
      GetStageSize: (): [number, number] => this.backend.getStageSize(),
      NotifySaved: (title: string, body: string, filePath: string): void => {
        this.backend.notifySaved(title, body, filePath);
      },
      SetRecordingStateAsync: (
        [active, paused, elapsedSec, format, showClicks]: [boolean, boolean, number, string, boolean],
        invocation: any,
      ) => {
        const sender = invocation.get_sender?.() || '';
        if (active && sender)
          this.watchRecorderSender(sender);
        else if (!active)
          this.clearRecorderWatch();
        this.backend.setRecordingState(active, paused, elapsedSec, format, showClicks, sender);
        invocation.return_value(null);
      },
    };

    this.exported = Gio.DBusExportedObject.wrapJSObject(DBUS_IFACE_XML, impl);
    this.exported.export(Gio.DBus.session, DBUS_PATH);
    this.ownerId = Gio.bus_own_name(
      Gio.BusType.SESSION,
      DBUS_NAME,
      Gio.BusNameOwnerFlags.NONE,
      null,
      null,
      null,
    );
  }

  emitRecordingControl(action: RecordingControlAction): void {
    if (!this.exported)
      return;
    try {
      this.exported.emit_signal('RecordingControl', new GLib.Variant('(s)', [action]));
    } catch (err) {
      logError(err, 'SoleraCapture: could not emit the RecordingControl signal');
    }
  }

  disable(): void {
    this.clearRecorderWatch();
    if (this.exported) {
      this.exported.unexport();
      this.exported = null;
    }
    if (this.ownerId) {
      Gio.bus_unown_name(this.ownerId);
      this.ownerId = 0;
    }
  }

  private watchRecorderSender(sender: string): void {
    if (this.watchedSender === sender && this.recorderWatchId)
      return;
    this.clearRecorderWatch();
    this.watchedSender = sender;
    this.recorderWatchId = Gio.bus_watch_name(
      Gio.BusType.SESSION,
      sender,
      Gio.BusNameWatcherFlags.NONE,
      null,
      () => {
        const vanished = this.watchedSender;
        this.clearRecorderWatch();
        this.backend.onRecorderSenderVanished(vanished);
      },
    );
  }

  private clearRecorderWatch(): void {
    if (this.recorderWatchId) {
      Gio.bus_unwatch_name(this.recorderWatchId);
      this.recorderWatchId = 0;
    }
    this.watchedSender = '';
  }

  /**
   * Informative only: any process in the session can call this service or run our CLI.
   * Runs alongside the capture, while the caller is still waiting for its reply.
   */
  private async externalCaptureNotice(invocation: any, message: string): Promise<string | null> {
    try {
      const argv = await readArgv(await getSenderPid(invocation.get_sender()));
      return isSoleraCliArgv(argv) ? null : message;
    } catch {
      return message;
    }
  }

  private replyAsync(
    invocation: any,
    task: () => Promise<string>,
    pendingNotice: Promise<string | null> | null = null,
  ): void {
    Promise.all([task(), pendingNotice])
      .then(([result, notice]) => {
        // Notify after the pixels are grabbed so the banner never shows up in the capture
        if (notice && result)
          Main.notify('SoleraCapture', notice);
        invocation.return_value(new GLib.Variant('(s)', [result]));
      })
      .catch(err =>
        invocation.return_dbus_error(
          `${DBUS_NAME}.Error`,
          err instanceof Error ? err.message : String(err),
        ),
      );
  }
}
