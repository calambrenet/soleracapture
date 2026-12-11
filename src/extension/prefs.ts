import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import { loadOcrApiKeySecret, storeOcrApiKeySecret } from '../shared/secrets';

function detectTesseract(): string | null {
  const inPath = GLib.find_program_in_path('tesseract');
  if (inPath)
    return inPath;
  const brewPath = '/home/linuxbrew/.linuxbrew/bin/tesseract';
  if (GLib.file_test(brewPath, GLib.FileTest.IS_EXECUTABLE))
    return brewPath;
  return null;
}

function clearLocalOcrCache(): number {
  try {
    const dir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'soleracapture', 'ocr']);
    const folder = Gio.File.new_for_path(dir);
    if (!folder.query_exists(null))
      return 0;
    let removed = 0;
    const en = folder.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    let info: any;
    while ((info = en.next_file(null)) !== null) {
      if (info.get_name().endsWith('.json')) {
        folder.get_child(info.get_name()).delete(null);
        removed++;
      }
    }
    en.close(null);
    return removed;
  } catch {
    return 0;
  }
}

const OCR_BACKENDS: Array<{ id: string; label: string }> = [
  { id: 'tesseract', label: 'Tesseract (local offline)' },
  { id: 'http', label: 'API HTTP / Vision externa' },
];

const RECORD_FORMATS: Array<{ id: string; label: string }> = [
  { id: 'mp4', label: 'MP4 (H.264)' },
  { id: 'webm', label: 'WebM (VP9 / VP8)' },
  { id: 'mkv', label: 'MKV (Matroska)' },
  { id: 'gif', label: 'GIF animado' },
  { id: 'webp', label: 'WebP animado' },
  { id: 'apng', label: 'APNG animado' },
];

const SHORTCUT_DEFS: Array<{ key: string; title: string; fallback: string[] }> = [
  { key: 'shortcut-region', title: 'Capturar región', fallback: ['Print'] },
  { key: 'shortcut-screen', title: 'Capturar pantalla completa', fallback: ['<Shift>Print'] },
  { key: 'shortcut-window', title: 'Capturar ventana', fallback: ['<Alt>Print'] },
  { key: 'shortcut-scroll', title: 'Captura con scroll', fallback: ['<Ctrl><Shift>Print'] },
  { key: 'shortcut-record', title: 'Grabar / detener pantalla', fallback: ['<Ctrl><Shift><Alt>R'] },
  { key: 'shortcut-ocr', title: 'Extraer texto (OCR)', fallback: ['<Super><Shift>o'] },
  { key: 'shortcut-color', title: 'Selector de color', fallback: ['<Super><Shift>c'] },
];

const MODIFIER_KEYS = new Set<number>([
  Gdk.KEY_Shift_L,
  Gdk.KEY_Shift_R,
  Gdk.KEY_Control_L,
  Gdk.KEY_Control_R,
  Gdk.KEY_Alt_L,
  Gdk.KEY_Alt_R,
  Gdk.KEY_Super_L,
  Gdk.KEY_Super_R,
  Gdk.KEY_Meta_L,
  Gdk.KEY_Meta_R,
  Gdk.KEY_ISO_Level3_Shift,
]);

function addComboSetting(
  group: any,
  settings: any,
  key: string,
  title: string,
  options: ReadonlyArray<{ id: string; label: string }>,
): void {
  const model = Gtk.StringList.new(options.map(o => o.label));
  const row = new Adw.ComboRow({ title, model });
  const syncFromSettings = () => {
    const cur = settings.get_string(key);
    const idx = Math.max(0, options.findIndex(o => o.id === cur));
    if (row.get_selected() !== idx)
      row.set_selected(idx);
  };
  syncFromSettings();
  row.connect('notify::selected', () => {
    const opt = options[row.get_selected()];
    if (opt && settings.get_string(key) !== opt.id)
      settings.set_string(key, opt.id);
  });
  settings.connect(`changed::${key}`, syncFromSettings);
  group.add(row);
}

function openShortcutCaptureDialog(
  parentWindow: any,
  title: string,
  onSelected: (accel: string[]) => void,
): void {
  const dialog = new Gtk.Window({
    transient_for: parentWindow,
    modal: true,
    resizable: false,
    title: `Atajo: ${title}`,
    default_width: 380,
  });

  const box = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 12,
    margin_top: 24,
    margin_bottom: 24,
    margin_start: 24,
    margin_end: 24,
  });
  box.append(
    new Gtk.Label({
      label: `Pulsa la nueva combinación de teclas para «${title}».`,
      wrap: true,
    }),
  );
  box.append(
    new Gtk.Label({
      label: 'Esc para cancelar · Retroceso para desactivar el atajo',
      css_classes: ['dim-label'],
    }),
  );
  dialog.set_child(box);

  const keyCtrl = new Gtk.EventControllerKey();
  keyCtrl.connect('key-pressed', (_c: any, keyval: number, _keycode: number, state: number) => {
    const mask = state & Gtk.accelerator_get_default_mod_mask();
    if (keyval === Gdk.KEY_Escape && mask === 0) {
      dialog.close();
      return true;
    }
    if (keyval === Gdk.KEY_BackSpace && mask === 0) {
      onSelected([]);
      dialog.close();
      return true;
    }
    if (MODIFIER_KEYS.has(keyval))
      return true;

    const accel = Gtk.accelerator_name(keyval, mask);
    if (accel) {
      onSelected([accel]);
      dialog.close();
    }
    return true;
  });
  dialog.add_controller(keyCtrl);
  dialog.present();
}

export default class SoleraCapturePrefs extends ExtensionPreferences {
  fillPreferencesWindow(window: any): void {
    const settings = this.getSettings();
    const page = new Adw.PreferencesPage({
      title: 'SoleraCapture',
      icon_name: 'camera-photo-symbolic',
    });

    const captureGroup = new Adw.PreferencesGroup({ title: 'Captura y guardado' });

    const dirRow = new Adw.EntryRow({ title: 'Carpeta de guardado (vacío = Imágenes/Screenshots)' });
    settings.bind('save-dir', dirRow, 'text', Gio.SettingsBindFlags.DEFAULT);
    captureGroup.add(dirRow);

    const tplRow = new Adw.EntryRow({ title: 'Plantilla de nombre (%Y %m %d %H %M %S)' });
    settings.bind('filename-template', tplRow, 'text', Gio.SettingsBindFlags.DEFAULT);
    captureGroup.add(tplRow);

    const addSwitch = (group: any, key: string, title: string, subtitle?: string) => {
      const row = new Adw.SwitchRow({ title, subtitle: subtitle ?? '' });
      settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
      group.add(row);
    };

    addSwitch(captureGroup, 'copy-to-clipboard', 'Copiar automáticamente al portapapeles');
    addSwitch(captureGroup, 'save-to-file', 'Guardar archivo PNG automáticamente');
    addSwitch(captureGroup, 'show-thumbnail', 'Mostrar miniatura flotante tras capturar');
    addSwitch(captureGroup, 'include-cursor', 'Incluir cursor del ratón en capturas de imagen');

    const timeoutRow = Adw.SpinRow.new_with_range(0, 60, 1);
    timeoutRow.set_title('Auto-cierre de miniatura (segundos, 0 = manual)');
    settings.bind('thumbnail-timeout', timeoutRow, 'value', Gio.SettingsBindFlags.DEFAULT);
    captureGroup.add(timeoutRow);

    page.add(captureGroup);

    const ocrGroup = new Adw.PreferencesGroup({
      title: 'OCR (Reconocimiento de texto)',
      description: 'Tesseract offline por defecto, o endpoint compatible con OpenAI Vision / HTTP.',
    });

    const tesseractPath = detectTesseract();
    const ocrStatusRow = new Adw.ActionRow({
      title: tesseractPath ? 'Tesseract local disponible' : 'Tesseract local no está instalado',
      subtitle: tesseractPath
        ? tesseractPath
        : 'Instala «tesseract» (p. ej. brew install tesseract) o cambia el motor OCR a «API HTTP».',
    });
    const statusIcon = new Gtk.Image({
      icon_name: tesseractPath ? 'emblem-ok-symbolic' : 'dialog-warning-symbolic',
    });
    if (!tesseractPath)
      statusIcon.add_css_class('warning');
    ocrStatusRow.add_prefix(statusIcon);
    ocrGroup.add(ocrStatusRow);

    const addEntry = (group: any, key: string, title: string) => {
      const row = new Adw.EntryRow({ title });
      settings.bind(key, row, 'text', Gio.SettingsBindFlags.DEFAULT);
      group.add(row);
    };

    addComboSetting(ocrGroup, settings, 'ocr-backend', 'Motor OCR', OCR_BACKENDS);
    addEntry(ocrGroup, 'ocr-langs', 'Idiomas Tesseract (ej. spa+eng)');
    addEntry(ocrGroup, 'ocr-api-url', 'URL API OCR externa (si motor = HTTP)');

    const apiKeyRow = new Adw.PasswordEntryRow({
      title: 'API Key OCR externa (almacenada en el depósito de claves)',
    });
    const existingKey = loadOcrApiKeySecret() ?? (settings.get_string('ocr-api-key') || '');
    if (existingKey) {
      apiKeyRow.set_text(existingKey);
      if (settings.get_string('ocr-api-key') && storeOcrApiKeySecret(existingKey))
        settings.set_string('ocr-api-key', '');
    }
    apiKeyRow.connect('changed', () => {
      const val = apiKeyRow.get_text();
      if (storeOcrApiKeySecret(val))
        settings.set_string('ocr-api-key', '');
    });
    ocrGroup.add(apiKeyRow);

    addEntry(ocrGroup, 'ocr-api-model', 'Modelo API OCR (ej. gpt-4o-mini)');
    addSwitch(
      ocrGroup,
      'ocr-cache-enabled',
      'Guardar caché local de resultados OCR',
      'Desactívalo si extraes texto de documentos confidenciales.',
    );

    const clearCacheRow = new Adw.ActionRow({
      title: 'Caché local de OCR',
      subtitle: 'Elimina los textos extraídos guardados en disco.',
    });
    const clearCacheBtn = new Gtk.Button({
      label: 'Vaciar caché',
      valign: Gtk.Align.CENTER,
    });
    clearCacheBtn.connect('clicked', () => {
      const removed = clearLocalOcrCache();
      clearCacheRow.set_subtitle(`Caché vaciada (${removed} archivos eliminados).`);
    });
    clearCacheRow.add_suffix(clearCacheBtn);
    ocrGroup.add(clearCacheRow);
    page.add(ocrGroup);

    const recGroup = new Adw.PreferencesGroup({
      title: 'Grabación de pantalla y animaciones',
      description: 'Usa PipeWire + GStreamer (MP4, WebM, MKV) y ffmpeg (GIF, WebP, APNG).',
    });
    addComboSetting(recGroup, settings, 'record-format', 'Formato por defecto', RECORD_FORMATS);
    const fpsRow = Adw.SpinRow.new_with_range(5, 60, 5);
    fpsRow.set_title('FPS por defecto');
    settings.bind('record-fps', fpsRow, 'value', Gio.SettingsBindFlags.DEFAULT);
    recGroup.add(fpsRow);
    addSwitch(recGroup, 'record-desktop-audio', 'Grabar audio del escritorio por defecto');
    addSwitch(recGroup, 'record-mic-audio', 'Grabar micrófono por defecto');
    addSwitch(
      recGroup,
      'record-show-clicks',
      'Mostrar animación de clics de ratón por defecto',
      'Resalta cada clic con circunferencias concéntricas durante la grabación (también ajustable al iniciar).',
    );
    page.add(recGroup);

    const shortcutsGroup = new Adw.PreferencesGroup({
      title: 'Atajos de teclado',
      description: 'Haz clic en «Cambiar» para asignar una combinación nueva.',
    });
    for (const def of SHORTCUT_DEFS) {
      const row = new Adw.ActionRow({ title: def.title });
      const shortcutLabel = new Gtk.ShortcutLabel({
        disabled_text: 'Desactivado',
        valign: Gtk.Align.CENTER,
      });
      const refreshShortcut = () => {
        const cur = settings.get_strv(def.key) as string[];
        shortcutLabel.set_accelerator(cur[0] || '');
      };
      refreshShortcut();
      settings.connect(`changed::${def.key}`, refreshShortcut);

      const editBtn = new Gtk.Button({
        label: 'Cambiar',
        valign: Gtk.Align.CENTER,
      });
      editBtn.connect('clicked', () => {
        openShortcutCaptureDialog(window, def.title, accels => {
          settings.set_strv(def.key, accels);
        });
      });

      const resetBtn = new Gtk.Button({
        icon_name: 'edit-undo-symbolic',
        tooltip_text: 'Restaurar atajo por defecto',
        valign: Gtk.Align.CENTER,
        has_frame: false,
      });
      resetBtn.connect('clicked', () => {
        settings.set_strv(def.key, def.fallback);
      });

      row.add_suffix(shortcutLabel);
      row.add_suffix(editBtn);
      row.add_suffix(resetBtn);
      shortcutsGroup.add(row);
    }
    page.add(shortcutsGroup);

    const sysGroup = new Adw.PreferencesGroup({ title: 'Integración con GNOME' });
    addSwitch(
      sysGroup,
      'replace-gnome-keybindings',
      'Reemplazar atajos nativos de GNOME (Impr Pant)',
      'Restaura automáticamente los atajos originales si desactivas la extensión.',
    );
    page.add(sysGroup);

    window.add(page);
  }
}
