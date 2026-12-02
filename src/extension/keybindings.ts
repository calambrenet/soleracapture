import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const GNOME_KEYBINDING_SCHEMA = 'org.gnome.shell.keybindings';
const OVERRIDDEN_KEYS = ['show-screenshot-ui', 'screenshot', 'screenshot-window', 'show-screen-recording-ui'] as const;

export interface ShortcutHandlers {
  onRegion: () => void;
  onScreen: () => void;
  onWindow: () => void;
  onColor: () => void;
  onScroll: () => void;
  onOcr: () => void;
  onRecord: () => void;
}

export class KeybindingManager {
  private settings: any;
  private gnomeKeybindings: any;
  private registeredNames: string[] = [];
  private replaceChangedId = 0;

  constructor(settings: any, private handlers: ShortcutHandlers) {
    this.settings = settings;
    this.gnomeKeybindings = new Gio.Settings({ schema_id: GNOME_KEYBINDING_SCHEMA });
  }

  enable(): void {
    if (this.settings.get_boolean('replace-gnome-keybindings'))
      this.overrideGnomeKeybindings();

    this.replaceChangedId = this.settings.connect('changed::replace-gnome-keybindings', () => {
      if (this.settings.get_boolean('replace-gnome-keybindings'))
        this.overrideGnomeKeybindings();
      else
        this.restoreGnomeKeybindings();
    });

    this.bind('shortcut-region', this.handlers.onRegion);
    this.bind('shortcut-screen', this.handlers.onScreen);
    this.bind('shortcut-window', this.handlers.onWindow);
    this.bind('shortcut-color', this.handlers.onColor);
    this.bind('shortcut-scroll', this.handlers.onScroll);
    this.bind('shortcut-ocr', this.handlers.onOcr);
    this.bind('shortcut-record', this.handlers.onRecord);
  }

  disable(): void {
    if (this.replaceChangedId) {
      this.settings.disconnect(this.replaceChangedId);
      this.replaceChangedId = 0;
    }

    for (const name of this.registeredNames)
      Main.wm.removeKeybinding(name);
    this.registeredNames = [];

    this.restoreGnomeKeybindings();
  }

  private bind(keyName: string, handler: () => void): void {
    Main.wm.addKeybinding(
      keyName,
      this.settings,
      Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
      Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
      handler,
    );
    this.registeredNames.push(keyName);
  }

  private overrideGnomeKeybindings(): void {
    // Only snapshot GNOME defaults if no backup exists yet (protects against shell restarts)
    if (!this.settings.get_string('saved-gnome-keybindings')) {
      const backup: Record<string, string[]> = {};
      for (const key of OVERRIDDEN_KEYS)
        backup[key] = this.gnomeKeybindings.get_strv(key);
      this.settings.set_string('saved-gnome-keybindings', JSON.stringify(backup));
    }

    for (const key of OVERRIDDEN_KEYS)
      this.gnomeKeybindings.set_strv(key, []);
  }

  private restoreGnomeKeybindings(): void {
    const raw = this.settings.get_string('saved-gnome-keybindings');
    if (!raw)
      return;

    try {
      const backup = JSON.parse(raw) as Record<string, string[]>;
      for (const key of OVERRIDDEN_KEYS) {
        if (Array.isArray(backup[key]))
          this.gnomeKeybindings.set_strv(key, backup[key]);
      }
    } catch (err) {
      logError(err, 'SoleraCapture: fallo al restaurar atajos de GNOME');
    } finally {
      this.settings.set_string('saved-gnome-keybindings', '');
    }
  }
}
