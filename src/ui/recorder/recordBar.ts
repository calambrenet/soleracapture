import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import { formatFilename, PIN_WINDOW_PREFIX, Rect } from '../../shared/core';
import { installUiCss, notifySavedFile, sendDesktopNotification } from '../helpers';
import { listMicrophones, RecordFormat, RecordOptions, ScreenRecorder } from './engine';

export interface RecordBarOptions {
  target: { kind: 'screen' } | { kind: 'area'; rect: Rect } | { kind: 'window'; windowId: number };
  format: RecordFormat;
  fps: number;
  includeCursor: boolean;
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
}

function getMonitorChoices(): MonitorChoice[] {
  const display = Gdk.Display.get_default();
  const list = display?.get_monitors?.();
  if (!list)
    return [{ label: 'Pantalla principal', rect: { x: 0, y: 0, width: 1920, height: 1080 } }];

  const out: MonitorChoice[] = [];
  const count = list.get_n_items();
  for (let i = 0; i < count; i++) {
    const mon = list.get_item(i);
    const g = mon.get_geometry();
    const name = mon.get_connector?.() || mon.get_model?.() || `Pantalla ${i + 1}`;
    out.push({
      label: `Pantalla ${i + 1} · ${name} (${g.width}×${g.height})`,
      rect: { x: g.x, y: g.y, width: g.width, height: g.height },
    });
  }
  return out.length > 0
    ? out
    : [{ label: 'Pantalla principal', rect: { x: 0, y: 0, width: 1920, height: 1080 } }];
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

function formatClock(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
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
    let desktopAudio = opts.desktopAudio;
    let micAudio = opts.micAudio;
    let selectedMicDevice = opts.micDevice;
    let recorder: ScreenRecorder | null = null;
    let elapsedSec = 0;
    let tickId = 0;
    let paused = false;

    const monitors = getMonitorChoices();
    let selectedMonitorIdx = 0;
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
    monitorDrop.set_selected(0);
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
    box.append(startBtn);
    box.append(pauseBtn);
    box.append(stopBtn);
    box.append(cancelBtn);

    const stopTimer = () => {
      if (tickId) {
        GLib.source_remove(tickId);
        tickId = 0;
      }
    };

    const finishRecording = (discard: boolean) => {
      stopTimer();
      stopBtn.sensitive = false;
      pauseBtn.sensitive = false;
      if (!recorder) {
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
          win.close();
        })
        .catch(err => {
          const msg = err instanceof Error ? err.message : String(err);
          sendDesktopNotification('SoleraCapture — Error al grabar', msg, 'dialog-error-symbolic');
          printerr(`SoleraCapture record stop: ${msg}`);
          win.close();
        });
    };

    const beginRecording = () => {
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
      };

      monitorDrop.visible = false;
      fmtDrop.visible = false;
      desktopToggle.visible = false;
      micToggle.visible = false;
      micDrop.visible = false;
      startBtn.visible = false;
      pauseBtn.visible = true;
      stopBtn.visible = true;
      statusLabel.set_label('Iniciando…');

      recorder = new ScreenRecorder(recOpts);
      recorder
        .start()
        .then(() => {
          elapsedSec = 0;
          statusLabel.set_label(`● ${formatClock(0)} (${format.toUpperCase()})`);
          tickId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            if (!paused) {
              elapsedSec++;
              statusLabel.set_label(`● ${formatClock(elapsedSec)} (${format.toUpperCase()})`);
              if (opts.durationSec > 0 && elapsedSec >= opts.durationSec) {
                finishRecording(false);
                return GLib.SOURCE_REMOVE;
              }
            }
            return GLib.SOURCE_CONTINUE;
          });
        })
        .catch(err => {
          statusLabel.set_label(`Error: ${err instanceof Error ? err.message : String(err)}`);
          pauseBtn.visible = false;
          stopBtn.visible = false;
          recorder = null;
        });
    };

    startBtn.connect('clicked', beginRecording);
    pauseBtn.connect('clicked', () => {
      if (!recorder)
        return;
      paused = recorder.togglePause();
      pauseBtn.set_icon_name(paused ? 'media-playback-start-symbolic' : 'media-playback-pause-symbolic');
      statusLabel.set_label(`${paused ? '❚❚' : '●'} ${formatClock(elapsedSec)} (${format.toUpperCase()})`);
    });
    stopBtn.connect('clicked', () => finishRecording(false));
    cancelBtn.connect('clicked', () => finishRecording(true));

    win.connect('close-request', () => {
      stopTimer();
      if (recorder) {
        const active = recorder;
        recorder = null;
        active.stop(false).catch(() => {});
      }
      return false;
    });

    win.present();
    if (opts.autostart)
      beginRecording();
  });

  return app.run([]);
}
