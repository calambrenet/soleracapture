import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import {
  DBUS_NAME,
  DBUS_PATH,
  findPrimaryMonitorIndex,
  formatFilename,
  formatRecordClock,
  MonitorInfo,
  PIN_WINDOW_PREFIX,
  Rect,
} from '../../shared/core';
import { installUiCss, notifySavedFile, sendDesktopNotification } from '../helpers';
import { listMicrophones, RecordFormat, RecordOptions, ScreenRecorder } from './engine';

export interface RecordBarOptions {
  target: { kind: 'screen' } | { kind: 'area'; rect: Rect } | { kind: 'window'; windowId: number };
  format: RecordFormat;
  fps: number;
  includeCursor: boolean;
  showClicks: boolean;
  desktopAudio: boolean;
  micAudio: boolean;
  micDevice: string;
  hdrTonemap: boolean;
  outputPath: string;
  durationSec: number;
  autostart: boolean;
}

interface MonitorChoice {
  label: string;
  rect: Rect;
  isPrimary: boolean;
}

function getShellMonitors(): MonitorInfo[] | null {
  try {
    const res = Gio.DBus.session.call_sync(
      DBUS_NAME,
      DBUS_PATH,
      DBUS_NAME,
      'ListMonitors',
      null,
      new GLib.VariantType('(s)'),
      Gio.DBusCallFlags.NONE,
      2000,
      null,
    );
    const json = res.deepUnpack()[0] as string;
    const parsed = JSON.parse(json) as MonitorInfo[];
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function getMonitorChoices(): { choices: MonitorChoice[]; defaultIndex: number } {
  const shellMonitors = getShellMonitors();
  if (shellMonitors) {
    const choices: MonitorChoice[] = shellMonitors.map(m => ({
      label: m.isPrimary
        ? `${m.name} · Principal (${m.rect.width}×${m.rect.height})`
        : `${m.name} (${m.rect.width}×${m.rect.height})`,
      rect: m.rect,
      isPrimary: m.isPrimary,
    }));
    return {
      choices,
      defaultIndex: findPrimaryMonitorIndex(shellMonitors),
    };
  }

  const display = Gdk.Display.get_default();
  const list = display?.get_monitors?.();
  if (!list) {
    return {
      choices: [{ label: 'Pantalla principal', rect: { x: 0, y: 0, width: 1920, height: 1080 }, isPrimary: true }],
      defaultIndex: 0,
    };
  }

  const out: MonitorChoice[] = [];
  const count = list.get_n_items();
  for (let i = 0; i < count; i++) {
    const mon = list.get_item(i);
    const g = mon.get_geometry();
    const name = mon.get_connector?.() || mon.get_model?.() || `Pantalla ${i + 1}`;
    out.push({
      label: `Pantalla ${i + 1} · ${name} (${g.width}×${g.height})`,
      rect: { x: g.x, y: g.y, width: g.width, height: g.height },
      isPrimary: i === 0,
    });
  }
  return out.length > 0
    ? { choices: out, defaultIndex: 0 }
    : {
        choices: [{ label: 'Pantalla principal', rect: { x: 0, y: 0, width: 1920, height: 1080 }, isPrimary: true }],
        defaultIndex: 0,
      };
}

function pushRecordingState(
  active: boolean,
  paused: boolean,
  elapsedSec: number,
  format: string,
  showClicks: boolean,
): boolean {
  try {
    Gio.DBus.session.call_sync(
      DBUS_NAME,
      DBUS_PATH,
      DBUS_NAME,
      'SetRecordingState',
      new GLib.Variant('(bbusb)', [
        active,
        paused,
        Math.max(0, Math.floor(elapsedSec)),
        format,
        showClicks,
      ]),
      null,
      Gio.DBusCallFlags.NONE,
      2000,
      null,
    );
    return true;
  } catch {
    return false;
  }
}

const FORMATS: RecordFormat[] = ['mp4', 'webm', 'mkv', 'gif', 'webp', 'apng'];

function defaultRecordPath(format: RecordFormat): string {
  const videos =
    GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_VIDEOS) ||
    GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) ||
    GLib.get_home_dir();
  const base = formatFilename(`SoleraRecord_%Y-%m-%d_%H-%M-%S.png`).replace(/\.png$/, `.${format}`);
  return GLib.build_filenamev([videos, 'Screencasts', base]);
}

export function runRecordBarApp(opts: RecordBarOptions): number {
  const app = new Adw.Application({
    application_id: 'org.soleralinux.Capture.Recorder',
    flags: Gio.ApplicationFlags.NON_UNIQUE,
  });

  app.connect('activate', () => {
    installUiCss();

    let format: RecordFormat = opts.format;
    let fps = opts.fps;
    let includeCursor = opts.includeCursor;
    let showClicks = opts.showClicks;
    let desktopAudio = opts.desktopAudio;
    let micAudio = opts.micAudio;
    let selectedMicDevice = opts.micDevice;
    let recorder: ScreenRecorder | null = null;
    let starting = false;
    let elapsedSec = 0;
    let tickId = 0;
    let startDelayId = 0;
    let controlSubId = 0;
    let panelAttached = false;
    let appHeld = false;
    let paused = false;

    const { choices: monitors, defaultIndex } = getMonitorChoices();
    let selectedMonitorIdx = defaultIndex;
    const mics = listMicrophones();
    if (!selectedMicDevice && mics.length > 0)
      selectedMicDevice = mics[0].name;

    const win = new Gtk.ApplicationWindow({
      application: app,
      title: `${PIN_WINDOW_PREFIX}Grabación`,
      decorated: false,
      resizable: false,
    });
    win.add_css_class('soleracapture-card');

    const handle = new Gtk.WindowHandle();
    const box = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 6,
      margin_top: 8,
      margin_bottom: 8,
      margin_start: 10,
      margin_end: 10,
    });
    handle.set_child(box);
    win.set_child(handle);

    const statusLabel = new Gtk.Label({ label: 'Grabar' });

    // Monitor selector shown automatically when there is more than one screen
    const monitorDrop = Gtk.DropDown.new_from_strings(monitors.map(m => m.label));
    monitorDrop.set_selected(defaultIndex);
    monitorDrop.set_tooltip_text('Seleccionar pantalla a grabar');
    monitorDrop.visible = opts.target.kind === 'screen' && monitors.length > 1;
    monitorDrop.connect('notify::selected', () => {
      selectedMonitorIdx = monitorDrop.get_selected();
    });

    const fmtDrop = Gtk.DropDown.new_from_strings(FORMATS.map(f => f.toUpperCase()));
    fmtDrop.set_selected(Math.max(0, FORMATS.indexOf(format)));
    fmtDrop.set_tooltip_text('Formato de salida');
    fmtDrop.connect('notify::selected', () => {
      format = FORMATS[fmtDrop.get_selected()] ?? 'mp4';
    });

    const desktopToggle = new Gtk.ToggleButton({
      icon_name: 'audio-speakers-symbolic',
      tooltip_text: 'Grabar audio del escritorio',
      active: desktopAudio,
    });
    desktopToggle.connect('toggled', () => {
      desktopAudio = desktopToggle.active;
    });

    const micToggle = new Gtk.ToggleButton({
      icon_name: 'audio-input-microphone-symbolic',
      tooltip_text:
        mics.length === 0
          ? 'No se detectó ningún micrófono'
          : mics.length === 1
            ? `Grabar micrófono: ${mics[0].label}`
            : 'Grabar micrófono',
      active: micAudio && mics.length > 0,
      sensitive: mics.length > 0,
    });

    const micDrop = Gtk.DropDown.new_from_strings(
      mics.length > 0 ? mics.map(m => m.label) : ['Sin micrófono'],
    );
    const initialMicIdx = Math.max(0, mics.findIndex(m => m.name === selectedMicDevice));
    micDrop.set_selected(initialMicIdx);
    micDrop.set_tooltip_text('Seleccionar micrófono');
    micDrop.visible = mics.length > 1 && micToggle.active;
    micDrop.connect('notify::selected', () => {
      const m = mics[micDrop.get_selected()];
      if (m)
        selectedMicDevice = m.name;
    });

    micToggle.connect('toggled', () => {
      micAudio = micToggle.active;
      micDrop.visible = mics.length > 1 && micAudio;
    });

    const clicksToggleContent = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 4,
    });
    clicksToggleContent.append(new Gtk.Image({ icon_name: 'input-mouse-symbolic' }));
    clicksToggleContent.append(new Gtk.Label({ label: 'Clics' }));
    const clicksToggle = new Gtk.ToggleButton({
      child: clicksToggleContent,
      tooltip_text: 'Mostrar animación de clics de ratón en la grabación',
      active: showClicks,
    });
    clicksToggle.connect('toggled', () => {
      showClicks = clicksToggle.active;
    });

    const startBtn = new Gtk.Button({
      icon_name: 'media-record-symbolic',
      tooltip_text: 'Iniciar grabación',
    });
    startBtn.add_css_class('destructive-action');

    const pauseBtn = new Gtk.Button({
      icon_name: 'media-playback-pause-symbolic',
      tooltip_text: 'Pausar / Reanudar',
      visible: false,
    });

    const stopBtn = new Gtk.Button({
      icon_name: 'media-playback-stop-symbolic',
      tooltip_text: 'Detener y guardar',
      visible: false,
    });
    stopBtn.add_css_class('suggested-action');

    const cancelBtn = new Gtk.Button({
      icon_name: 'window-close-symbolic',
      tooltip_text: 'Cancelar',
      has_frame: false,
    });

    box.append(statusLabel);
    box.append(monitorDrop);
    box.append(fmtDrop);
    box.append(desktopToggle);
    box.append(micToggle);
    box.append(micDrop);
    box.append(clicksToggle);
    box.append(startBtn);
    box.append(pauseBtn);
    box.append(stopBtn);
    box.append(cancelBtn);

    const stopTimers = () => {
      if (tickId) {
        GLib.source_remove(tickId);
        tickId = 0;
      }
      if (startDelayId) {
        GLib.source_remove(startDelayId);
        startDelayId = 0;
      }
    };

    const unsubscribeControl = () => {
      if (controlSubId) {
        Gio.DBus.session.signal_unsubscribe(controlSubId);
        controlSubId = 0;
      }
    };

    const releaseAppHold = () => {
      if (appHeld) {
        appHeld = false;
        app.release();
      }
    };

    const clearPanelState = () => {
      unsubscribeControl();
      if (panelAttached) {
        panelAttached = false;
        pushRecordingState(false, false, 0, '', false);
      }
    };

    const togglePause = () => {
      if (!recorder)
        return;
      paused = recorder.togglePause();
      pauseBtn.set_icon_name(paused ? 'media-playback-start-symbolic' : 'media-playback-pause-symbolic');
      statusLabel.set_label(`${paused ? '❚❚' : '●'} ${formatRecordClock(elapsedSec)} (${format.toUpperCase()})`);
      if (panelAttached)
        pushRecordingState(true, paused, elapsedSec, format.toUpperCase(), showClicks);
    };

    const finishRecording = (discard: boolean) => {
      stopTimers();
      clearPanelState();
      starting = false;
      stopBtn.sensitive = false;
      pauseBtn.sensitive = false;

      if (!recorder) {
        releaseAppHold();
        win.close();
        return;
      }
      statusLabel.set_label(discard ? 'Cancelando…' : 'Guardando…');
      const active = recorder;
      recorder = null;
      active
        .stop(discard)
        .then(savedPath => {
          if (savedPath) {
            notifySavedFile(
              'SoleraCapture',
              `Grabación guardada: ${GLib.path_get_basename(savedPath)}`,
              savedPath,
              'camera-video-symbolic',
            );
            print(savedPath);
          }
          releaseAppHold();
          win.close();
        })
        .catch(err => {
          const msg = err instanceof Error ? err.message : String(err);
          sendDesktopNotification('SoleraCapture — Error al grabar', msg, 'dialog-error-symbolic');
          printerr(`SoleraCapture record stop: ${msg}`);
          releaseAppHold();
          win.close();
        });
    };

    const launchRecorder = (recOpts: RecordOptions) => {
      recorder = new ScreenRecorder(recOpts);
      recorder
        .start()
        .then(() => {
          starting = false;
          elapsedSec = 0;
          paused = false;
          statusLabel.set_label(`● ${formatRecordClock(0)} (${format.toUpperCase()})`);
          if (panelAttached)
            pushRecordingState(true, false, 0, format.toUpperCase(), showClicks);

          tickId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            if (!paused) {
              elapsedSec++;
              statusLabel.set_label(`● ${formatRecordClock(elapsedSec)} (${format.toUpperCase()})`);
              if (panelAttached)
                pushRecordingState(true, false, elapsedSec, format.toUpperCase(), showClicks);
              if (opts.durationSec > 0 && elapsedSec >= opts.durationSec) {
                finishRecording(false);
                return GLib.SOURCE_REMOVE;
              }
            }
            return GLib.SOURCE_CONTINUE;
          });
        })
        .catch(err => {
          starting = false;
          recorder = null;
          clearPanelState();
          statusLabel.set_label(`Error: ${err instanceof Error ? err.message : String(err)}`);
          pauseBtn.visible = false;
          stopBtn.visible = false;
          monitorDrop.visible = opts.target.kind === 'screen' && monitors.length > 1;
          fmtDrop.visible = true;
          desktopToggle.visible = true;
          micToggle.visible = true;
          micDrop.visible = mics.length > 1 && micAudio;
          clicksToggle.visible = true;
          startBtn.visible = true;
          win.set_visible(true);
          win.present();
          releaseAppHold();
        });
    };

    const beginRecording = () => {
      if (starting || recorder)
        return;
      starting = true;

      const outPath = opts.outputPath || defaultRecordPath(format);
      const resolvedTarget: RecordOptions['target'] =
        opts.target.kind === 'screen'
          ? { kind: 'area', rect: (monitors[selectedMonitorIdx] ?? monitors[0]).rect }
          : opts.target;

      const recOpts: RecordOptions = {
        target: resolvedTarget,
        format,
        fps,
        includeCursor,
        desktopAudio,
        micAudio: micAudio && mics.length > 0,
        micDevice: selectedMicDevice,
        hdrTonemap: opts.hdrTonemap,
        outputPath: outPath,
        durationSec: opts.durationSec,
        onExternalStop: () => finishRecording(false),
      };

      monitorDrop.visible = false;
      fmtDrop.visible = false;
      desktopToggle.visible = false;
      micToggle.visible = false;
      micDrop.visible = false;
      clicksToggle.visible = false;
      startBtn.visible = false;
      pauseBtn.visible = true;
      stopBtn.visible = true;
      statusLabel.set_label('Iniciando…');

      panelAttached = pushRecordingState(true, false, 0, format.toUpperCase(), showClicks);
      if (panelAttached) {
        controlSubId = Gio.DBus.session.signal_subscribe(
          DBUS_NAME,
          DBUS_NAME,
          'RecordingControl',
          DBUS_PATH,
          null,
          Gio.DBusSignalFlags.NONE,
          (_conn: any, _sender: any, _obj: any, _iface: any, _sig: any, params: any) => {
            const action = params.deepUnpack()[0] as string;
            if (action === 'toggle-pause')
              togglePause();
            else if (action === 'stop')
              finishRecording(false);
            else if (action === 'cancel')
              finishRecording(true);
          },
        );

        // Hide the floating control bar before capturing frame 0 so it never appears in the video
        if (!appHeld) {
          app.hold();
          appHeld = true;
        }
        win.set_visible(false);
        startDelayId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 180, () => {
          startDelayId = 0;
          launchRecorder(recOpts);
          return GLib.SOURCE_REMOVE;
        });
      } else {
        // Standalone fallback without the GNOME Shell extension: keep floating bar visible
        win.present();
        launchRecorder(recOpts);
      }
    };

    startBtn.connect('clicked', beginRecording);
    pauseBtn.connect('clicked', togglePause);
    stopBtn.connect('clicked', () => finishRecording(false));
    cancelBtn.connect('clicked', () => finishRecording(true));

    win.connect('close-request', () => {
      stopTimers();
      clearPanelState();
      releaseAppHold();
      if (recorder) {
        const active = recorder;
        recorder = null;
        active.stop(false).catch(() => {});
      }
      return false;
    });

    if (opts.autostart) {
      beginRecording();
    } else {
      win.present();
    }
  });

  return app.run([]);
}
