import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

function detectTesseract(): string | null {
  const inPath = GLib.find_program_in_path('tesseract');
  if (inPath)
    return inPath;
  const brewPath = '/home/linuxbrew/.linuxbrew/bin/tesseract';
  if (GLib.file_test(brewPath, GLib.FileTest.IS_EXECUTABLE))
    return brewPath;
  return null;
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
    addSwitch(captureGroup, 'include-cursor', 'Incluir cursor del ratón por defecto');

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
        : 'Instala «tesseract» (p. ej. brew install tesseract) o cambia el motor OCR a «http».',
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
    addEntry(ocrGroup, 'ocr-backend', 'Motor OCR ("tesseract" o "http")');
    addEntry(ocrGroup, 'ocr-langs', 'Idiomas Tesseract (ej. spa+eng)');
    addEntry(ocrGroup, 'ocr-api-url', 'URL API OCR externa (si motor = http)');
    addEntry(ocrGroup, 'ocr-api-key', 'API Key OCR externa (opcional)');
    addEntry(ocrGroup, 'ocr-api-model', 'Modelo API OCR (ej. gpt-4o-mini)');
    page.add(ocrGroup);

    const recGroup = new Adw.PreferencesGroup({
      title: 'Grabación de pantalla y animaciones',
      description: 'Usa PipeWire + GStreamer (MP4, WebM, MKV) y ffmpeg (GIF, WebP, APNG).',
    });
    addEntry(recGroup, 'record-format', 'Formato por defecto (mp4, webm, mkv, gif, webp, apng)');
    const fpsRow = Adw.SpinRow.new_with_range(5, 60, 5);
    fpsRow.set_title('FPS por defecto');
    settings.bind('record-fps', fpsRow, 'value', Gio.SettingsBindFlags.DEFAULT);
    recGroup.add(fpsRow);
    addSwitch(recGroup, 'record-desktop-audio', 'Grabar audio del escritorio por defecto');
    addSwitch(recGroup, 'record-mic-audio', 'Grabar micrófono por defecto');
    addSwitch(
      recGroup,
      'record-hdr-tonemap',
      'Conversión HDR → SDR (BT.709) en grabaciones',
      'Actívalo en monitores HDR para máxima compatibilidad al compartir vídeos.',
    );
    addSwitch(
      recGroup,
      'record-show-clicks',
      'Mostrar animación de clics de ratón por defecto',
      'Resalta cada clic con circunferencias concéntricas durante la grabación (también ajustable al iniciar).',
    );
    page.add(recGroup);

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
