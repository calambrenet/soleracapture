// Compact GJS + GNOME Shell 51 ambient declarations (only what SoleraCapture uses).
declare const global: any;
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

declare module 'gi://GLib' {
  const GLib: any;
  export default GLib;
}
declare module 'gi://Gio' {
  const Gio: any;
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
    getSettings(schema?: string): any;
    openPreferences(): void;
    enable(): void;
    disable(): void;
  }
}

declare module 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js' {
  export class ExtensionPreferences {
    getSettings(schema?: string): any;
    fillPreferencesWindow(window: any): void | Promise<void>;
  }
}

declare module 'resource:///org/gnome/shell/ui/main.js' {
  export const panel: any;
  export const wm: any;
  export const layoutManager: any;
  export const messageTray: any;
  export function pushModal(actor: any, params?: any): any;
  export function popModal(grab: any): void;
  export function notify(title: string, body: string): void;
}

declare module 'resource:///org/gnome/shell/ui/messageTray.js' {
  export class Source {
    constructor(params: Record<string, any>);
    addNotification(notification: any): void;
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
    menu: any;
    add_child(actor: any): void;
    destroy(): void;
  }
}

declare module 'resource:///org/gnome/shell/ui/popupMenu.js' {
  export class PopupMenuItem {
    constructor(text: string, params?: any);
    connect(signal: string, cb: (...args: any[]) => void): number;
  }
  export class PopupSeparatorMenuItem {
    constructor(text?: string);
  }
}
