// Evaluates code inside gnome-shell. Only tests/shell/run.sh installs it, in a throwaway home.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const IFACE = `<node><interface name="org.soleralinux.CaptureTest">
  <method name="Eval"><arg type="s" direction="in"/><arg type="s" direction="out"/></method>
</interface></node>`;

export default class TestHelper {
  enable() {
    this.notifications = [];
    this.castHandles = [];
    const watch = source =>
      source.connect('notification-added', (_s, n) => this.notifications.push(`${n.title}: ${n.body ?? ''}`));
    Main.messageTray.getSources().forEach(watch);
    this.sourceId = Main.messageTray.connect('source-added', (_tray, source) => watch(source));
    this.controller = global.backend.get_remote_access_controller();
    this.handleId = this.controller.connect('new-handle', (_c, handle) => this.castHandles.push(handle));

    const seat = global.stage.get_context().get_backend().get_default_seat();
    this.keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    this.pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);

    const capture = () => Main.extensionManager.lookup('soleracapture@soleralinux.org').stateObj;
    this.exported = Gio.DBusExportedObject.wrapJSObject(IFACE, {
      Eval: code => {
        const fn = new Function('Main', 'Meta', 'GLib', 'helper', 'capture', 'Clutter', code);
        return JSON.stringify(fn(Main, Meta, GLib, this, capture, Clutter)) ?? 'null';
      },
    });
    this.exported.export(Gio.DBus.session, '/org/soleralinux/CaptureTest');
    this.ownerId = Gio.bus_own_name(
      Gio.BusType.SESSION, 'org.soleralinux.CaptureTest', Gio.BusNameOwnerFlags.NONE, null, null, null);
  }

  disable() {
    Gio.bus_unown_name(this.ownerId);
    this.exported.unexport();
    this.controller.disconnect(this.handleId);
    Main.messageTray.disconnect(this.sourceId);
  }
}
