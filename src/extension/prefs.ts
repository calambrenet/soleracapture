import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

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
