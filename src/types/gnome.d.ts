// Strict GJS + GNOME Shell 51 ambient declarations (zero-dependency build).

interface GObjectLike {
  connect(signal: string, callback: (...args: any[]) => any): number;
  disconnect(id: number): void;
}

interface GioSettingsLike extends GObjectLike {
  get_string(key: string): string;
  set_string(key: string, value: string): boolean;
  get_boolean(key: string): boolean;
  set_boolean(key: string, value: boolean): boolean;
  get_int(key: string): number;
  set_int(key: string, value: number): boolean;
  get_strv(key: string): string[];
  set_strv(key: string, value: string[]): boolean;
  bind(key: string, object: any, property: string, flags: number): void;
}

interface MonitorLike {
  index?: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface GlobalLike {
  stage: {
    width: number;
    height: number;
    connect(signal: string, cb: (...args: any[]) => any): number;
    disconnect(id: number): void;
  };
  display: {
    connect(signal: string, cb: (...args: any[]) => any): number;
    disconnect(id: number): void;
    get_current_monitor(): number;
  };
  workspace_manager: {
    get_active_workspace(): any;
    get_active_workspace_index(): number;
  };
  get_pointer(): [number, number, number];
  get_window_actors(): any[];
}

declare const global: GlobalLike;
declare const ARGV: string[];
declare function print(...args: unknown[]): void;
declare function printerr(...args: unknown[]): void;
declare function logError(err: unknown, prefix?: string): void;
declare class TextEncoder {
  encode(input?: string): Uint8Array;
}
declare class TextDecoder {
  decode(input?: Uint8Array | ArrayBuffer): string;
}

declare module 'system' {
  export function exit(code: number): never;
}

declare module 'gettext' {
  export function dgettext(domain: string, msgid: string): string;
  export function bindtextdomain(domain: string, dir: string): void;
}

declare module 'gi://GLib' {
  const GLib: {
    MAXINT32: number;
    PRIORITY_DEFAULT: number;
    PRIORITY_DEFAULT_IDLE: number;
    SOURCE_REMOVE: boolean;
    SOURCE_CONTINUE: boolean;
    FileTest: Record<string, number>;
    UserDirectory: Record<string, number>;
    ChecksumType: Record<string, number>;
    Bytes: {
      new (data: Uint8Array): any;
      new: (data: Uint8Array) => any;
    };
    Variant: new (sig: string, value: any) => any;
    VariantType: new (sig: string) => any;
    DateTime: {
      new_now_local(): { format(fmt: string): string | null };
    };
    get_home_dir(): string;
    get_tmp_dir(): string;
    get_user_name(): string;
    get_user_cache_dir(): string;
    get_user_data_dir(): string;
    get_system_data_dirs(): string[];
    get_user_runtime_dir(): string;
    get_user_special_dir(dir: number): string | null;
    get_language_names(): string[];
    get_monotonic_time(): number;
    path_get_basename(path: string): string;
    build_filenamev(parts: string[]): string;
    mkdir_with_parents(path: string, mode: number): number;
    file_test(path: string, test: number): boolean;
    file_get_contents(path: string): [boolean, Uint8Array];
    find_program_in_path(program: string): string | null;
    base64_encode(bytes: Uint8Array): string;
    compute_checksum_for_bytes(type: number, bytes: any): string;
    compute_checksum_for_string(type: number, str: string, len: number): string;
    idle_add(priority: number, cb: () => boolean): number;
    timeout_add(priority: number, intervalMs: number, cb: () => boolean): number;
    timeout_add_seconds(priority: number, intervalSec: number, cb: () => boolean): number;
    source_remove(id: number): boolean;
    [key: string]: any;
  };
  export default GLib;
}

declare module 'gi://Gio' {
  const Gio: {
    Settings: new (params: { schema_id?: string; settings_schema?: any }) => GioSettingsLike;
    SettingsBindFlags: Record<string, number>;
    SettingsSchemaSource: any;
    File: {
      new_for_path(path: string): any;
    };
    FileCreateFlags: Record<string, number>;
    FileCopyFlags: Record<string, number>;
    FileQueryInfoFlags: Record<string, number>;
    AppInfo: {
      launch_default_for_uri(uri: string, context: any): boolean;
    };
    Subprocess: {
      new: (argv: string[], flags: number) => any;
    };
    SubprocessFlags: Record<string, number>;
    MemoryOutputStream: {
      new_resizable(): any;
    };
    UnixOutputStream: new (params: { fd: number; close_fd: boolean }) => any;
    DBus: { session: any };
    DBusCallFlags: Record<string, number>;
    DBusSignalFlags: Record<string, number>;
    DBusExportedObject: {
      wrapJSObject(xml: string, impl: Record<string, any>): any;
    };
    BusType: Record<string, number>;
    BusNameOwnerFlags: Record<string, number>;
    BusNameWatcherFlags: Record<string, number>;
    bus_own_name(...args: any[]): number;
    bus_unown_name(id: number): void;
    bus_watch_name(...args: any[]): number;
    bus_unwatch_name(id: number): void;
    [key: string]: any;
  };
  export default Gio;
}

declare module 'gi://GObject' {
  const GObject: any;
  export default GObject;
}
declare module 'gi://Clutter' {
  const Clutter: any;
  export default Clutter;
}
declare module 'gi://Cogl' {
  const Cogl: any;
  export default Cogl;
}
declare module 'gi://Meta' {
  const Meta: any;
  export default Meta;
}
declare module 'gi://Shell' {
  const Shell: any;
  export default Shell;
}
declare module 'gi://St' {
  const St: any;
  export default St;
}
declare module 'gi://Gtk' {
  const Gtk: any;
  export default Gtk;
}
declare module 'gi://Gtk?version=4.0' {
  const Gtk: any;
  export default Gtk;
}
declare module 'gi://Gdk' {
  const Gdk: any;
  export default Gdk;
}
declare module 'gi://Gdk?version=4.0' {
  const Gdk: any;
  export default Gdk;
}
declare module 'gi://Adw' {
  const Adw: any;
  export default Adw;
}
declare module 'gi://Adw?version=1' {
  const Adw: any;
  export default Adw;
}
declare module 'cairo' {
  const Cairo: any;
  export default Cairo;
}
declare module 'gi://Cairo' {
  const Cairo: any;
  export default Cairo;
}
declare module 'gi://GdkPixbuf' {
  const GdkPixbuf: any;
  export default GdkPixbuf;
}
declare module 'gi://Soup?version=3.0' {
  const Soup: any;
  export default Soup;
}
declare module 'gi://Secret?version=1' {
  const Secret: any;
  export default Secret;
}
declare module 'gi://GLibUnix?version=2.0' {
  const GLibUnix: {
    signal_add(priority: number, signum: number, handler: () => boolean): number;
    [key: string]: any;
  };
  export default GLibUnix;
}
declare module 'gi://Gst?version=1.0' {
  const Gst: any;
  export default Gst;
}
declare module 'gi://Graphene' {
  const Graphene: any;
  export default Graphene;
}

declare module 'resource:///org/gnome/shell/extensions/extension.js' {
  export class Extension {
    metadata: Record<string, any>;
    path: string;
    uuid: string;
    getSettings(schema?: string): GioSettingsLike;
    openPreferences(): void;
    enable(): void;
    disable(): void;
  }
}

declare module 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js' {
  export class ExtensionPreferences {
    metadata: Record<string, any>;
    getSettings(schema?: string): GioSettingsLike;
    fillPreferencesWindow(window: any): void | Promise<void>;
  }
}

declare module 'resource:///org/gnome/shell/ui/main.js' {
  export const panel: {
    addToStatusArea(role: string, indicator: any): void;
  };
  export const wm: {
    addKeybinding(name: string, settings: GioSettingsLike, flags: number, modes: number, handler: () => void): void;
    removeKeybinding(name: string): void;
  };
  export const layoutManager: {
    monitors: MonitorLike[];
    primaryIndex: number;
    uiGroup: { add_child(actor: any): void };
    connect(signal: string, cb: (...args: any[]) => void): number;
    disconnect(id: number): void;
  };
  export const messageTray: {
    add(source: any): void;
  };
  export function pushModal(actor: any, params?: any): any;
  export function popModal(grab: any): void;
  export function notify(title: string, body: string): void;
}

declare module 'resource:///org/gnome/shell/ui/messageTray.js' {
  export class Source {
    constructor(params: Record<string, any>);
    connect(signal: string, cb: (...args: any[]) => void): number;
    addNotification(notification: any): void;
    destroy(): void;
  }
  export class Notification {
    constructor(params: Record<string, any>);
    addAction(label: string, callback: () => void): void;
    connect(signal: string, cb: (...args: any[]) => void): number;
  }
}

declare module 'resource:///org/gnome/shell/ui/panelMenu.js' {
  export class Button {
    constructor(menuAlignment: number, nameText: string, dontCreateMenu?: boolean);
    menu: {
      addMenuItem(item: any): void;
      close(params?: { animate?: boolean }): void;
    };
    add_child(actor: any): void;
    destroy(): void;
  }
}

declare module 'resource:///org/gnome/shell/ui/popupMenu.js' {
  export class PopupMenuItem {
    constructor(text: string, params?: any);
    label: { set_text(text: string): void };
    visible: boolean;
    connect(signal: string, cb: (...args: any[]) => void): number;
  }
  export class PopupSeparatorMenuItem {
    constructor(text?: string);
    visible: boolean;
  }
}
