import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import { clearOcrCache, errorMessage, findTesseract, toggleSuggestedShortcut } from '../shared/core';
import { loadOcrApiKey, storeOcrApiKeySecret } from '../shared/secrets';
import { _, N_, fmt } from '../shared/i18n';

const OCR_BACKENDS: Array<{ id: string; label: string }> = [
  { id: 'tesseract', label: 'Tesseract (local offline)' },
  { id: 'http', label: N_('External HTTP / Vision API') },
];

const RECORD_FORMATS: Array<{ id: string; label: string }> = [
  { id: 'mp4', label: 'MP4 (H.264)' },
  { id: 'webm', label: 'WebM (VP9 / VP8)' },
  { id: 'mkv', label: 'MKV (Matroska)' },
  { id: 'gif', label: N_('Animated GIF') },
  { id: 'webp', label: N_('Animated WebP') },
  { id: 'apng', label: N_('Animated APNG') },
];

const SHORTCUT_DEFS: Array<{ key: string; title: string; fallback: string[] }> = [
  { key: 'shortcut-region', title: N_('Capture region'), fallback: ['Print'] },
  { key: 'shortcut-screen', title: N_('Capture full screen'), fallback: ['<Shift>Print'] },
  { key: 'shortcut-window', title: N_('Capture window'), fallback: ['<Alt>Print'] },
  { key: 'shortcut-scroll', title: N_('Scrolling capture'), fallback: ['<Ctrl><Shift>Print'] },
  { key: 'shortcut-record', title: N_('Record / stop screen'), fallback: ['<Ctrl><Shift><Alt>R'] },
  { key: 'shortcut-ocr', title: N_('Extract text (OCR)'), fallback: ['<Super><Shift>o'] },
  { key: 'shortcut-color', title: N_('Color picker'), fallback: ['<Super><Shift>c'] },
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
  const model = Gtk.StringList.new(options.map(o => _(o.label)));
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
    title: fmt(_('Shortcut: {action}'), { action: title }),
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
      label: fmt(_('Press the new key combination for "{action}".'), { action: title }),
      wrap: true,
    }),
  );
  box.append(
    new Gtk.Label({
      label: _('Esc to cancel · Backspace to disable the shortcut'),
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

function openAboutDialog(parentWindow: any, metadata: Record<string, any>): void {
  const repoUrl = metadata.url || 'https://github.com/calambrenet/soleracapture';
  const version = metadata['version-name'] || (metadata.version ? String(metadata.version) : '');
  const dialog = new Adw.AboutDialog({
    application_name: metadata.name || 'SoleraCapture',
    application_icon: 'camera-photo-symbolic',
    developer_name: 'José Luis Castro',
    version,
    comments: _('Screenshots, annotations, OCR, scrolling capture, and screen recording for GNOME Shell.'),
    website: repoUrl,
    issue_url: `${repoUrl}/issues`,
    copyright: '© 2026 José Luis Castro',
    license_type: Gtk.License.GPL_3_0,
    developers: ['José Luis Castro https://github.com/calambrenet'],
  });
  dialog.add_link('Solera Linux', 'https://soleralinux.org');
  dialog.present(parentWindow);
}

export default class SoleraCapturePrefs extends ExtensionPreferences {
  fillPreferencesWindow(window: any): void {
    const settings = this.getSettings();
    const page = new Adw.PreferencesPage({
      title: 'SoleraCapture',
      icon_name: 'camera-photo-symbolic',
    });

    const captureGroup = new Adw.PreferencesGroup({ title: _('Capture and saving') });

    const dirRow = new Adw.EntryRow({ title: _('Save folder (empty = Pictures/Screenshots)') });
    settings.bind('save-dir', dirRow, 'text', Gio.SettingsBindFlags.DEFAULT);
    captureGroup.add(dirRow);

    const tplRow = new Adw.EntryRow({ title: _('File name template (%Y %m %d %H %M %S)') });
    settings.bind('filename-template', tplRow, 'text', Gio.SettingsBindFlags.DEFAULT);
    captureGroup.add(tplRow);

    const addSwitch = (group: any, key: string, title: string, subtitle?: string) => {
      const row = new Adw.SwitchRow({ title, subtitle: subtitle ?? '' });
      settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
      group.add(row);
    };

    addSwitch(captureGroup, 'copy-to-clipboard', _('Copy to the clipboard automatically'));
    addSwitch(captureGroup, 'save-to-file', _('Save a PNG file automatically'));
    addSwitch(captureGroup, 'show-thumbnail', _('Show a floating thumbnail after capturing'));
    addSwitch(captureGroup, 'include-cursor', _('Include the mouse pointer in screenshots'));

    const timeoutRow = Adw.SpinRow.new_with_range(0, 60, 1);
    timeoutRow.set_title(_('Close the thumbnail after (seconds, 0 = manually)'));
    settings.bind('thumbnail-timeout', timeoutRow, 'value', Gio.SettingsBindFlags.DEFAULT);
    captureGroup.add(timeoutRow);

    page.add(captureGroup);

    const ocrGroup = new Adw.PreferencesGroup({
      title: _('OCR (text recognition)'),
      description: _('Offline Tesseract by default, or an OpenAI Vision compatible HTTP endpoint.'),
    });

    const tesseractPath = findTesseract();
    const ocrStatusRow = new Adw.ActionRow({
      title: tesseractPath ? _('Local Tesseract available') : _('Local Tesseract is not installed'),
      subtitle: tesseractPath
        ? tesseractPath
        : _('Install "tesseract" or switch the OCR engine to the external API.'),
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

    addComboSetting(ocrGroup, settings, 'ocr-backend', _('OCR engine'), OCR_BACKENDS);
    addEntry(ocrGroup, 'ocr-langs', _('Tesseract languages (e.g. spa+eng)'));
    addEntry(ocrGroup, 'ocr-api-url', _('External OCR API URL'));

    const apiKeyRow = new Adw.PasswordEntryRow({
      title: _('External OCR API key (stored in the keyring)'),
    });
    // Reading the key may prompt to unlock the keyring: only do it once the HTTP engine is in use
    let apiKeyLoaded = false;
    const loadApiKeyIfNeeded = () => {
      if (apiKeyLoaded || settings.get_string('ocr-backend') !== 'http')
        return;
      apiKeyLoaded = true;
      apiKeyRow.set_text(loadOcrApiKey(settings));
    };
    loadApiKeyIfNeeded();
    settings.connect('changed::ocr-backend', loadApiKeyIfNeeded);
    apiKeyRow.set_show_apply_button(true);
    apiKeyRow.connect('apply', () => {
      const saved = storeOcrApiKeySecret(apiKeyRow.get_text());
      if (saved)
        settings.set_string('ocr-api-key', '');
      window.add_toast(
        new Adw.Toast({
          title: saved ? _('API key saved to the keyring') : _('Could not save the API key to the keyring'),
        }),
      );
    });
    ocrGroup.add(apiKeyRow);

    addEntry(ocrGroup, 'ocr-api-model', _('OCR API model (e.g. gpt-4o-mini)'));
    addSwitch(
      ocrGroup,
      'ocr-cache-enabled',
      _('Keep a local cache of OCR results'),
      _('Turn it off if you extract text from confidential documents.'),
    );

    const clearCacheRow = new Adw.ActionRow({
      title: _('Local OCR cache'),
      subtitle: _('Deletes the extracted text stored on disk.'),
    });
    const clearCacheBtn = new Gtk.Button({
      label: _('Clear cache'),
      valign: Gtk.Align.CENTER,
    });
    clearCacheBtn.connect('clicked', () => {
      try {
        const removed = clearOcrCache();
        clearCacheRow.set_subtitle(fmt(_('Cache cleared ({count} files deleted).'), { count: removed }));
      } catch (err) {
        clearCacheRow.set_subtitle(errorMessage(err));
      }
    });
    clearCacheRow.add_suffix(clearCacheBtn);
    ocrGroup.add(clearCacheRow);
    page.add(ocrGroup);

    const recGroup = new Adw.PreferencesGroup({
      title: _('Screen recording and animations'),
      description: _('Uses PipeWire + GStreamer (MP4, WebM, MKV) and ffmpeg (GIF, WebP, APNG).'),
    });
    addComboSetting(recGroup, settings, 'record-format', _('Default format'), RECORD_FORMATS);
    const fpsRow = Adw.SpinRow.new_with_range(5, 60, 5);
    fpsRow.set_title(_('Default FPS'));
    settings.bind('record-fps', fpsRow, 'value', Gio.SettingsBindFlags.DEFAULT);
    recGroup.add(fpsRow);
    addSwitch(recGroup, 'record-desktop-audio', _('Record desktop audio by default'));
    addSwitch(recGroup, 'record-mic-audio', _('Record the microphone by default'));
    addSwitch(
      recGroup,
      'record-show-clicks',
      _('Show mouse click animation by default'),
      _('Highlights each click with concentric circles while recording (can also be set when starting).'),
    );
    page.add(recGroup);

    const shortcutsGroup = new Adw.PreferencesGroup({
      title: _('Keyboard shortcuts'),
      description: _('Click "Change" to assign a new combination.'),
    });
    for (const def of SHORTCUT_DEFS) {
      const row = new Adw.ActionRow({ title: _(def.title) });
      const shortcutLabel = new Gtk.ShortcutLabel({
        disabled_text: _('Disabled'),
        valign: Gtk.Align.CENTER,
      });
      const refreshShortcut = () => {
        const cur = settings.get_strv(def.key) as string[];
        shortcutLabel.set_accelerator(cur[0] || '');
      };
      refreshShortcut();
      settings.connect(`changed::${def.key}`, refreshShortcut);

      const editBtn = new Gtk.Button({
        label: _('Change'),
        valign: Gtk.Align.CENTER,
      });
      editBtn.connect('clicked', () => {
        openShortcutCaptureDialog(window, _(def.title), accels => {
          settings.set_strv(def.key, accels);
        });
      });

      const resetBtn = new Gtk.Button({
        icon_name: 'edit-undo-symbolic',
        tooltip_text: _('Use the suggested shortcut'),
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

    const sysGroup = new Adw.PreferencesGroup({ title: _('GNOME integration') });
    addSwitch(
      sysGroup,
      'replace-gnome-keybindings',
      _('Use the suggested shortcuts (Print Screen)'),
      _('Replaces GNOME\'s own screenshot shortcuts. They are restored when you turn this off.'),
    );
    settings.connect('changed::replace-gnome-keybindings', () => {
      const enabled = settings.get_boolean('replace-gnome-keybindings');
      for (const { key, fallback } of SHORTCUT_DEFS)
        settings.set_strv(key, toggleSuggestedShortcut(settings.get_strv(key), fallback, enabled));
    });
    page.add(sysGroup);

    const aboutGroup = new Adw.PreferencesGroup();
    const aboutRow = new Adw.ActionRow({
      title: _('About SoleraCapture'),
      subtitle: this.metadata['version-name'] || '',
      activatable: true,
    });
    aboutRow.add_prefix(new Gtk.Image({ icon_name: 'help-about-symbolic' }));
    aboutRow.add_suffix(new Gtk.Image({ icon_name: 'go-next-symbolic' }));
    aboutRow.connect('activated', () => openAboutDialog(window, this.metadata));
    aboutGroup.add(aboutRow);
    page.add(aboutGroup);

    window.add(page);
  }
}
