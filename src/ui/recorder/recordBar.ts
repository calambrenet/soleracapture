import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GLibUnix from 'gi://GLibUnix?version=2.0';
import Gtk from 'gi://Gtk?version=4.0';
import {
  DBUS_NAME,
  DBUS_PATH,
  ensureUniquePath,
  findPrimaryMonitorIndex,
  formatFilename,
  formatRecordClock,
  getStagingDir,
  MonitorInfo,
  PIN_WINDOW_PREFIX,
  pruneStagingDir,
  Rect,
  selectRecordableWindows,
  WindowInfo,
} from '../../shared/core';
import { installUiCss, notifySavedFile, sendDesktopNotification } from '../helpers';
import { _, fmt } from '../../shared/i18n';
import { recoverInterruptedAnimations, recoverInterruptedRecordings } from './finalize';
import { listMicrophones, MicDevice, RecordFormat, RecordOptions, ScreenRecorder } from './engine';

export interface RecordBarOptions {
  target: { kind: 'screen' } | { kind: 'area'; rect: Rect } | { kind: 'window'; windowId: number };
  format: RecordFormat;
  fps: number;
  includeCursor: boolean;
  showClicks: boolean;
  desktopAudio: boolean;
  micAudio: boolean;
  micDevice: string;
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

function getShellWindows(): WindowInfo[] {
  try {
    const res = Gio.DBus.session.call_sync(
      DBUS_NAME,
      DBUS_PATH,
      DBUS_NAME,
      'ListWindows',
      null,
      new GLib.VariantType('(s)'),
      Gio.DBusCallFlags.NONE,
      2000,
      null,
    );
    const json = res.deepUnpack()[0] as string;
    const parsed = JSON.parse(json) as WindowInfo[];
    return selectRecordableWindows(Array.isArray(parsed) ? parsed : []);
  } catch {
    return [];
  }
}

function selectRegionViaShellAsync(): Promise<Rect | null> {
  return new Promise(resolve => {
    Gio.DBus.session.call(
      DBUS_NAME,
      DBUS_PATH,
      DBUS_NAME,
      'SelectRegion',
      null,
      new GLib.VariantType('(iiii)'),
      Gio.DBusCallFlags.NONE,
      GLib.MAXINT32,
      null,
      (_conn: any, res: any) => {
        try {
          const out = Gio.DBus.session.call_finish(res);
          const [x, y, width, height] = out.deepUnpack() as [number, number, number, number];
          resolve(width >= 16 && height >= 16 ? { x, y, width, height } : null);
        } catch {
          resolve(null);
        }
      },
    );
  });
}

function getMonitorChoices(): { choices: MonitorChoice[]; defaultIndex: number } {
  const shellMonitors = getShellMonitors();
  if (shellMonitors) {
    const choices: MonitorChoice[] = shellMonitors.map(m => ({
      label: m.isPrimary
        ? `${m.name} · ${_('Primary')} (${m.rect.width}×${m.rect.height})`
        : `${m.name} (${m.rect.width}×${m.rect.height})`,
      rect: m.rect,
      isPrimary: m.isPrimary,
    }));
    return {
      choices,
      defaultIndex: findPrimaryMonitorIndex(shellMonitors),
    };
  }

  const list = Gdk.Display.get_default().get_monitors();

  const out: MonitorChoice[] = [];
  const count = list.get_n_items();
  for (let i = 0; i < count; i++) {
    const mon = list.get_item(i);
    const g = mon.get_geometry();
    const name = mon.get_connector() || mon.get_model() || `${i + 1}`;
    out.push({
      label: `${fmt(_('Monitor {number}'), { number: i + 1 })} · ${name} (${g.width}×${g.height})`,
      rect: { x: g.x, y: g.y, width: g.width, height: g.height },
      isPrimary: i === 0,
    });
  }
  return out.length > 0
    ? { choices: out, defaultIndex: 0 }
    : {
        choices: [{ label: _('Primary display'), rect: { x: 0, y: 0, width: 1920, height: 1080 }, isPrimary: true }],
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

const SIGHUP = 1;
const SIGINT = 2;
const SIGTERM = 15;

const FORMATS: RecordFormat[] = ['mp4', 'webm', 'mkv', 'gif', 'webp', 'apng'];
type UiTargetMode = 'screen' | 'region' | 'window';
const TARGET_MODES: UiTargetMode[] = ['screen', 'region', 'window'];

function getRecordingsDir(): string {
  const videos =
    GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_VIDEOS) ||
    GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) ||
    GLib.get_home_dir();
  return GLib.build_filenamev([videos, 'Screencasts']);
}

function defaultRecordPath(format: RecordFormat): string {
  const base = formatFilename(`SoleraRecord_%Y-%m-%d_%H-%M-%S.png`).replace(/\.png$/, `.${format}`);
  return ensureUniquePath(GLib.build_filenamev([getRecordingsDir(), base]));
}

async function recoverAndNotify(outputPath: string): Promise<void> {
  const dirs = new Set([getRecordingsDir()]);
  if (outputPath)
    dirs.add(GLib.path_get_dirname(outputPath));
  const recovered = [];
  for (const dir of dirs)
    recovered.push(...(await recoverInterruptedRecordings(dir)));
  const stagingDir = getStagingDir();
  recovered.push(...recoverInterruptedAnimations(stagingDir, getRecordingsDir()));

  for (const { path, remuxed } of recovered) {
    const template = remuxed
      ? _('Interrupted recording recovered: {file}')
      : _('Interrupted recording kept as MKV: {file}');
    notifySavedFile(
      'SoleraCapture',
      fmt(template, { file: GLib.path_get_basename(path) }),
      path,
      'camera-video-symbolic',
    );
  }
  pruneStagingDir(stagingDir);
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
    let selectedMicDevice = opts.micDevice || '@DEFAULT_SOURCE@';
    let recorder: ScreenRecorder | null = null;
    let starting = false;
    let elapsedSec = 0;
    let tickId = 0;
    let startDelayId = 0;
    let controlSubId = 0;
    let extensionWatchId = 0;
    let panelAttached = false;
    let appHeld = false;
    let paused = false;
    let finishing = false;
    let canClose = false;

    const { choices: monitors, defaultIndex } = getMonitorChoices();
    let selectedMonitorIdx = defaultIndex;
    let uiTargetMode: UiTargetMode = 'screen';
    let selectedRegion: Rect | null = null;
    let windowChoices: WindowInfo[] = [];
    let selectedWindowIdx = 0;

    const detectedMics = listMicrophones();
    const micChoices: MicDevice[] =
      detectedMics.length > 0
        ? [{ name: '@DEFAULT_SOURCE@', label: _('System microphone (default)') }, ...detectedMics]
        : [];

    const win = new Gtk.ApplicationWindow({
      application: app,
      title: `${PIN_WINDOW_PREFIX}${_('Recording')}`,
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

    const statusLabel = new Gtk.Label({ label: _('Record') });

    // Target mode dropdown (Screen / Region / Window) shown when launched without fixed CLI target
    const targetDrop = Gtk.DropDown.new_from_strings([_('Screen'), _('Region'), _('Window')]);
    targetDrop.set_selected(0);
    targetDrop.set_tooltip_text(_('What to record: full screen, region or window'));
    targetDrop.visible = opts.target.kind === 'screen';

    // Monitor selector shown automatically when recording screen with >1 monitor
    const monitorDrop = Gtk.DropDown.new_from_strings(monitors.map(m => m.label));
    monitorDrop.set_selected(defaultIndex);
    monitorDrop.set_tooltip_text(_('Choose the screen to record'));
    monitorDrop.connect('notify::selected', () => {
      selectedMonitorIdx = monitorDrop.get_selected();
    });

    const pickRegionBtn = new Gtk.Button({
      label: _('Choose area…'),
      tooltip_text: _('Select a region of the screen'),
      visible: false,
    });

    let windowModel = Gtk.StringList.new([_('No windows')]);
    const windowDrop = new Gtk.DropDown({
      model: windowModel,
      tooltip_text: _('Choose the window to record'),
      visible: false,
    });
    windowDrop.connect('notify::selected', () => {
      selectedWindowIdx = windowDrop.get_selected();
    });

    const refreshWindowsList = () => {
      windowChoices = getShellWindows();
      const labels =
        windowChoices.length > 0
          ? windowChoices.map(w => (w.title.length > 36 ? `${w.title.slice(0, 35)}…` : w.title))
          : [_('No windows available')];
      windowModel = Gtk.StringList.new(labels);
      windowDrop.set_model(windowModel);
      selectedWindowIdx = 0;
      windowDrop.set_selected(0);
    };

    const syncTargetWidgets = () => {
      const showPicker = opts.target.kind === 'screen';
      targetDrop.visible = showPicker;
      monitorDrop.visible = showPicker && uiTargetMode === 'screen' && monitors.length > 1;
      pickRegionBtn.visible = showPicker && uiTargetMode === 'region';
      windowDrop.visible = showPicker && uiTargetMode === 'window';
    };

    targetDrop.connect('notify::selected', () => {
      uiTargetMode = TARGET_MODES[targetDrop.get_selected()] ?? 'screen';
      if (uiTargetMode === 'window')
        refreshWindowsList();
      syncTargetWidgets();
    });

    const pickRegionInteractive = async (): Promise<Rect | null> => {
      if (!appHeld) {
        app.hold();
        appHeld = true;
      }
      win.set_visible(false);
      const rect = await selectRegionViaShellAsync();
      win.set_visible(true);
      win.present();
      if (!recorder && !starting) {
        appHeld = false;
        app.release();
      }
      if (rect) {
        selectedRegion = rect;
        pickRegionBtn.set_label(`${rect.width}×${rect.height}`);
      }
      return rect;
    };

    pickRegionBtn.connect('clicked', () => {
      pickRegionInteractive().catch(() => {});
    });

    const fmtDrop = Gtk.DropDown.new_from_strings(FORMATS.map(f => f.toUpperCase()));
    fmtDrop.set_selected(Math.max(0, FORMATS.indexOf(format)));
    fmtDrop.set_tooltip_text(_('Output format'));
    fmtDrop.connect('notify::selected', () => {
      format = FORMATS[fmtDrop.get_selected()] ?? 'mp4';
    });

    const desktopToggle = new Gtk.ToggleButton({
      icon_name: 'audio-speakers-symbolic',
      tooltip_text: _('Record desktop audio'),
      active: desktopAudio,
    });
    desktopToggle.connect('toggled', () => {
      desktopAudio = desktopToggle.active;
    });

    const micToggle = new Gtk.ToggleButton({
      icon_name: 'audio-input-microphone-symbolic',
      tooltip_text:
        micChoices.length === 0
          ? _('No microphone was found')
          : _('Record microphone'),
      active: micAudio && micChoices.length > 0,
      sensitive: micChoices.length > 0,
    });

    const micDrop = Gtk.DropDown.new_from_strings(
      micChoices.length > 0 ? micChoices.map(m => m.label) : [_('No microphone')],
    );
    const initialMicIdx = Math.max(0, micChoices.findIndex(m => m.name === selectedMicDevice));
    micDrop.set_selected(initialMicIdx);
    micDrop.set_tooltip_text(_('Choose a microphone'));
    micDrop.visible = micChoices.length > 1 && micToggle.active;
    micDrop.connect('notify::selected', () => {
      const m = micChoices[micDrop.get_selected()];
      if (m)
        selectedMicDevice = m.name;
    });

    micToggle.connect('toggled', () => {
      micAudio = micToggle.active;
      micDrop.visible = micChoices.length > 1 && micAudio;
    });

    const clicksToggleContent = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 4,
    });
    clicksToggleContent.append(new Gtk.Image({ icon_name: 'input-mouse-symbolic' }));
    clicksToggleContent.append(new Gtk.Label({ label: _('Clicks') }));
    const clicksToggle = new Gtk.ToggleButton({
      child: clicksToggleContent,
      tooltip_text: _('Show mouse click animation in the recording'),
      active: showClicks,
    });
    clicksToggle.connect('toggled', () => {
      showClicks = clicksToggle.active;
    });

    const startBtn = new Gtk.Button({
      icon_name: 'media-record-symbolic',
      tooltip_text: _('Start recording'),
    });
    startBtn.add_css_class('destructive-action');

    const pauseBtn = new Gtk.Button({
      icon_name: 'media-playback-pause-symbolic',
      tooltip_text: _('Pause / Resume'),
      visible: false,
    });

    const stopBtn = new Gtk.Button({
      icon_name: 'media-playback-stop-symbolic',
      tooltip_text: _('Stop and save'),
      visible: false,
    });
    stopBtn.add_css_class('suggested-action');

    const cancelBtn = new Gtk.Button({
      icon_name: 'window-close-symbolic',
      tooltip_text: _('Cancel'),
      has_frame: false,
    });

    box.append(statusLabel);
    box.append(targetDrop);
    box.append(monitorDrop);
    box.append(pickRegionBtn);
    box.append(windowDrop);
    box.append(fmtDrop);
    box.append(desktopToggle);
    box.append(micToggle);
    box.append(micDrop);
    box.append(clicksToggle);
    box.append(startBtn);
    box.append(pauseBtn);
    box.append(stopBtn);
    box.append(cancelBtn);

    syncTargetWidgets();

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
      if (extensionWatchId) {
        Gio.bus_unwatch_name(extensionWatchId);
        extensionWatchId = 0;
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

    const restoreSetupUi = () => {
      pauseBtn.visible = false;
      stopBtn.visible = false;
      syncTargetWidgets();
      fmtDrop.visible = true;
      desktopToggle.visible = true;
      micToggle.visible = true;
      micDrop.visible = micChoices.length > 1 && micAudio;
      clicksToggle.visible = true;
      startBtn.visible = true;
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

    const closeWindow = () => {
      canClose = true;
      releaseAppHold();
      win.close();
    };

    const finishRecording = (discard: boolean) => {
      if (finishing)
        return;
      stopTimers();
      clearPanelState();
      starting = false;

      if (!recorder) {
        closeWindow();
        return;
      }
      // The process must outlive stop(): it flushes the muxer and runs ffmpeg asynchronously
      finishing = true;
      stopBtn.sensitive = false;
      pauseBtn.sensitive = false;
      cancelBtn.sensitive = false;
      statusLabel.set_label(discard ? _('Cancelling…') : _('Saving…'));
      const active = recorder;
      recorder = null;
      active
        .stop(discard)
        .then(savedPath => {
          if (savedPath) {
            notifySavedFile(
              'SoleraCapture',
              fmt(_('Recording saved: {file}'), { file: GLib.path_get_basename(savedPath) }),
              savedPath,
              'camera-video-symbolic',
            );
            print(savedPath);
          }
        })
        .catch(err => {
          const msg = err instanceof Error ? err.message : String(err);
          sendDesktopNotification(_('SoleraCapture — Recording error'), msg, 'dialog-error-symbolic');
          printerr(`SoleraCapture record stop: ${msg}`);
        })
        .finally(closeWindow);
    };

    const launchRecorder = (recOpts: RecordOptions) => {
      recorder = new ScreenRecorder(recOpts);
      recorder
        .start()
        .then(() => {
          if (finishing)
            return;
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
          if (finishing)
            return;
          starting = false;
          recorder = null;
          clearPanelState();
          statusLabel.set_label(`Error: ${err instanceof Error ? err.message : String(err)}`);
          restoreSetupUi();
          win.set_visible(true);
          win.present();
          releaseAppHold();
        });
    };

    const beginRecording = async () => {
      if (starting || recorder)
        return;

      let resolvedTarget: RecordOptions['target'];
      if (opts.target.kind === 'screen') {
        if (uiTargetMode === 'region') {
          const rect = selectedRegion ?? (await pickRegionInteractive());
          if (!rect)
            return;
          resolvedTarget = { kind: 'area', rect };
        } else if (uiTargetMode === 'window') {
          const w = windowChoices[selectedWindowIdx];
          if (!w) {
            statusLabel.set_label(_('No windows available'));
            return;
          }
          resolvedTarget = { kind: 'window', windowId: w.id };
        } else {
          resolvedTarget = { kind: 'area', rect: (monitors[selectedMonitorIdx] ?? monitors[0]).rect };
        }
      } else {
        resolvedTarget = opts.target;
      }

      starting = true;
      const outPath = opts.outputPath || defaultRecordPath(format);

      const recOpts: RecordOptions = {
        target: resolvedTarget,
        format,
        fps,
        includeCursor,
        desktopAudio,
        micAudio: micAudio && micChoices.length > 0,
        micDevice: selectedMicDevice,
        outputPath: outPath,
        onExternalStop: () => finishRecording(false),
        onStatus: msg => {
          statusLabel.set_label(msg);
          // Show lightweight progress indicator during async GIF/WebP/MP4 finalization
          pauseBtn.visible = false;
          stopBtn.visible = false;
          cancelBtn.visible = false;
          win.set_visible(true);
          win.present();
        },
      };

      targetDrop.visible = false;
      monitorDrop.visible = false;
      pickRegionBtn.visible = false;
      windowDrop.visible = false;
      fmtDrop.visible = false;
      desktopToggle.visible = false;
      micToggle.visible = false;
      micDrop.visible = false;
      clicksToggle.visible = false;
      startBtn.visible = false;
      pauseBtn.visible = true;
      stopBtn.visible = true;
      statusLabel.set_label(_('Starting…'));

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

        // If the GNOME Shell extension is disabled mid-recording, re-show the floating
        // control bar, and hand the controls back to the panel when it returns
        extensionWatchId = Gio.bus_watch_name(
          Gio.BusType.SESSION,
          DBUS_NAME,
          Gio.BusNameWatcherFlags.NONE,
          () => {
            if (panelAttached || !recorder)
              return;
            panelAttached = pushRecordingState(true, paused, elapsedSec, format.toUpperCase(), showClicks);
            if (panelAttached)
              win.set_visible(false);
          },
          () => {
            if (panelAttached && (recorder || starting)) {
              panelAttached = false;
              win.set_visible(true);
              win.present();
            }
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

    startBtn.connect('clicked', () => {
      beginRecording().catch(() => {});
    });
    pauseBtn.connect('clicked', togglePause);
    stopBtn.connect('clicked', () => finishRecording(false));
    cancelBtn.connect('clicked', () => finishRecording(true));

    win.connect('close-request', () => {
      if (canClose)
        return false;
      if (finishing)
        return true;
      if (recorder) {
        finishRecording(false);
        return true;
      }
      stopTimers();
      clearPanelState();
      releaseAppHold();
      return false;
    });

    // Logout, `kill` and Ctrl+C save the recording instead of dropping it
    for (const signum of [SIGHUP, SIGINT, SIGTERM]) {
      GLibUnix.signal_add(GLib.PRIORITY_HIGH, signum, () => {
        finishRecording(false);
        return GLib.SOURCE_CONTINUE;
      });
    }

    // Keep the process alive until any remux ends, even if the bar is closed right away
    app.hold();
    recoverAndNotify(opts.outputPath)
      .catch(err => printerr(`SoleraCapture recover: ${err}`))
      .finally(() => app.release());

    if (opts.autostart) {
      beginRecording().catch(() => {});
    } else {
      win.present();
    }
  });

  return app.run([]);
}
