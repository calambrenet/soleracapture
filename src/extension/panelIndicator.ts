import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

export interface IndicatorCallbacks {
  onRegion: () => void;
  onWindow: () => void;
  onScreen: () => void;
  onScroll: () => void;
  onRecord: () => void;
  onOcr: () => void;
  onColor: () => void;
  onPreferences: () => void;
  getSaveDir: () => string;
}

export class PanelIndicator {
  private button: PanelMenu.Button | null = null;

  constructor(private callbacks: IndicatorCallbacks) {}

  enable(): void {
    const btn = new PanelMenu.Button(0.0, 'SoleraCapture', false);
    btn.add_child(new St.Icon({
      icon_name: 'camera-photo-symbolic',
      style_class: 'system-status-icon',
    }));

    const addAction = (label: string, fn: () => void) => {
      const item = new PopupMenu.PopupMenuItem(label);
      item.connect('activate', () => {
        btn.menu.close();
        // Wait one idle tick so the menu closes before freezing the stage
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
          fn();
          return GLib.SOURCE_REMOVE;
        });
      });
      btn.menu.addMenuItem(item);
    };

    addAction('Capturar región (Print)', this.callbacks.onRegion);
    addAction('Capturar ventana / ocluidas (Alt+Print)', this.callbacks.onWindow);
    addAction('Capturar pantalla completa (Shift+Print)', this.callbacks.onScreen);
    addAction('Captura con scroll (Ctrl+Shift+Print)', this.callbacks.onScroll);
    addAction('Grabar pantalla / vídeo (Ctrl+Shift+Alt+R)', this.callbacks.onRecord);
    addAction('Extraer texto OCR (Super+Shift+O)', this.callbacks.onOcr);
    addAction('Selector de color (Super+Shift+C)', this.callbacks.onColor);

    btn.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

    const openDirItem = new PopupMenu.PopupMenuItem('Abrir carpeta de capturas');
    openDirItem.connect('activate', () => {
      const dir = this.callbacks.getSaveDir();
      const file = Gio.File.new_for_path(dir);
      if (!file.query_exists(null))
        file.make_directory_with_parents(null);
      Gio.AppInfo.launch_default_for_uri(file.get_uri(), null);
    });
    btn.menu.addMenuItem(openDirItem);

    const prefsItem = new PopupMenu.PopupMenuItem('Preferencias…');
    prefsItem.connect('activate', () => this.callbacks.onPreferences());
    btn.menu.addMenuItem(prefsItem);

    Main.panel.addToStatusArea('soleracapture', btn);
    this.button = btn;
  }

  disable(): void {
    this.button?.destroy();
    this.button = null;
  }
}
