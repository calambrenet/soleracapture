import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { DBUS_IFACE_XML, DBUS_NAME, DBUS_PATH, Rect, WindowInfo } from '../shared/core';

export interface CaptureServiceBackend {
  captureRegionInteractive(includeCursor: boolean, tempFile: boolean): Promise<string>;
  captureScreenDirect(includeCursor: boolean, tempFile: boolean): Promise<string>;
  captureWindow(windowId: number, includeCursor: boolean, tempFile: boolean): Promise<string>;
  listWindows(): WindowInfo[];
  pickColorInteractive(): Promise<string>;
  selectRegionInteractive(): Promise<Rect | null>;
  getStageSize(): [number, number];
  notifySaved(title: string, body: string, filePath: string): void;
}

export class CaptureDBusService {
  private exported: any = null;
  private ownerId = 0;

  constructor(private backend: CaptureServiceBackend) {}

  enable(): void {
    const impl = {
      CaptureRegionAsync: ([includeCursor, tempFile]: [boolean, boolean], invocation: any) => {
        this.replyAsync(invocation, () => this.backend.captureRegionInteractive(includeCursor, tempFile));
      },
      CaptureScreenAsync: ([includeCursor, tempFile]: [boolean, boolean], invocation: any) => {
        this.replyAsync(invocation, () => this.backend.captureScreenDirect(includeCursor, tempFile));
      },
      CaptureWindowAsync: (
        [windowId, includeCursor, tempFile]: [number, boolean, boolean],
        invocation: any,
      ) => {
        this.replyAsync(invocation, () =>
          this.backend.captureWindow(windowId, includeCursor, tempFile),
        );
      },
      ListWindows: (): string => JSON.stringify(this.backend.listWindows()),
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

  disable(): void {
    if (this.exported) {
      this.exported.unexport();
      this.exported = null;
    }
    if (this.ownerId) {
      Gio.bus_unown_name(this.ownerId);
      this.ownerId = 0;
    }
  }

  private replyAsync(invocation: any, task: () => Promise<string>): void {
    task()
      .then(result => invocation.return_value(new GLib.Variant('(s)', [result])))
      .catch(err =>
        invocation.return_dbus_error(
          `${DBUS_NAME}.Error`,
          err instanceof Error ? err.message : String(err),
        ),
      );
  }
}
