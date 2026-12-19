import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import { errorMessage, normalizeRect, Rect, removeDirRecursive, resolveUiBinary } from '../shared/core';
import { _, fmt } from '../shared/i18n';
import {
  captureDirectScreen,
  captureFrozenStage,
  captureWindowActor,
  compositeTextureToPng,
  copyTextToClipboard,
  deliverCapture,
  destroyNotificationSource,
  FrozenStage,
  getEffectiveSaveDir,
  listCaptureMonitors,
  listCaptureWindows,
  notifySavedInShell,
} from './compositorCapture';
import { ClickHighlighter } from './clickHighlighter';
import { CaptureDBusService, CaptureServiceBackend } from './dbusService';
import { KeybindingManager } from './keybindings';
import { PanelIndicator } from './panelIndicator';
import { PinWindowTracker } from './pinWindowTracker';
import { ScrollCaptureSession } from './scrollCapture';
import { OverlayMode, OverlayResult, SelectionOverlay } from './selectionOverlay';

export default class SoleraCaptureExtension extends Extension implements CaptureServiceBackend {
  private settings: any = null;
  private keybindings: KeybindingManager | null = null;
  private indicator: PanelIndicator | null = null;
  private dbus: CaptureDBusService | null = null;
  private pinTracker: PinWindowTracker | null = null;
  private clickHighlighter: ClickHighlighter | null = null;
  private activeOverlay: SelectionOverlay | null = null;
  private activeScroll: ScrollCaptureSession | null = null;
  private enabled = false;
  private openingOverlay = false;
  private recordingActive = false;
  private recordingSender = '';

  enable(): void {
    this.enabled = true;
    this.openingOverlay = false;
    this.settings = this.getSettings();

    const trigger = (fn: () => Promise<unknown>) => {
      fn().catch(err => {
        logError(err, 'SoleraCapture');
        if (this.enabled)
          Main.notify('SoleraCapture', fmt(_('Capture failed: {error}'), { error: errorMessage(err) }));
      });
    };

    this.keybindings = new KeybindingManager(this.settings, {
      onRegion: () => trigger(() => this.captureRegionInteractive(this.defaultCursor(), false)),
      onScreen: () => trigger(() => this.captureScreenDirect(this.defaultCursor(), false)),
      onWindow: () => trigger(() => this.captureWindow(0, this.defaultCursor(), false)),
      onColor: () => trigger(() => this.pickColorInteractive()),
      onScroll: () => trigger(() => this.captureScrollInteractive()),
      onOcr: () => trigger(() => this.captureOcrInteractive()),
      onRecord: () => trigger(() => this.recordRegionInteractive()),
    });
    this.keybindings.enable();

    this.indicator = new PanelIndicator(this.settings, {
      onRegion: () => trigger(() => this.captureRegionInteractive(this.defaultCursor(), false)),
      onWindow: () => trigger(() => this.captureWindow(0, this.defaultCursor(), false)),
      onScreen: () => trigger(() => this.captureScreenDirect(this.defaultCursor(), false)),
      onScroll: () => trigger(() => this.captureScrollInteractive()),
      onRecord: () => trigger(() => this.recordRegionInteractive()),
      onRecordStop: () => this.dbus!.emitRecordingControl('stop'),
      onRecordPauseToggle: () => this.dbus!.emitRecordingControl('toggle-pause'),
      onRecordCancel: () => this.dbus!.emitRecordingControl('cancel'),
      onOcr: () => trigger(() => this.captureOcrInteractive()),
      onColor: () => trigger(() => this.pickColorInteractive()),
      onPreferences: () => this.openPreferences(),
      getSaveDir: () => getEffectiveSaveDir(this.settings),
    });
    this.indicator.enable();

    this.dbus = new CaptureDBusService(this);
    this.dbus.enable();

    this.pinTracker = new PinWindowTracker();
    this.pinTracker.enable();

    this.clickHighlighter = new ClickHighlighter();
  }

  disable(): void {
    this.enabled = false;
    this.openingOverlay = false;
    this.clickHighlighter!.destroy();
    this.clickHighlighter = null;
    this.activeOverlay?.close();
    this.activeOverlay = null;
    this.activeScroll?.cancel();
    this.activeScroll = null;
    this.recordingActive = false;
    this.recordingSender = '';
    this.pinTracker!.disable();
    this.pinTracker = null;
    this.dbus!.disable();
    this.dbus = null;
    this.indicator!.disable();
    this.indicator = null;
    this.keybindings!.disable();
    this.keybindings = null;
    destroyNotificationSource();
    this.settings = null;
  }

  listWindows() {
    return listCaptureWindows(false).map(({ actor: _actor, ...info }) => info);
  }

  listMonitors() {
    return listCaptureMonitors();
  }

  async captureRegionInteractive(includeCursor: boolean, tempFile: boolean): Promise<string> {
    return this.runOverlay('region', tempFile, includeCursor);
  }

  async captureScreenDirect(includeCursor: boolean, tempFile: boolean): Promise<string> {
    const monitors = listCaptureMonitors();
    if (monitors.length > 1)
      return this.runOverlay('screen', tempFile, includeCursor);

    const pngBytes = await captureDirectScreen(includeCursor);
    return this.deliver(pngBytes, tempFile);
  }

  async captureWindow(windowId: number, _includeCursor: boolean, tempFile: boolean): Promise<string> {
    if (windowId > 0) {
      const target = listCaptureWindows(false).find(w => w.id === windowId);
      if (!target)
        throw new Error(fmt(_('There is no window with ID {id}'), { id: windowId }));
      const pngBytes = await captureWindowActor(target.actor);
      return this.deliver(pngBytes, tempFile);
    }
    return this.runOverlay('window', tempFile);
  }

  async pickColorInteractive(): Promise<string> {
    return this.runOverlay('color', false);
  }

  getStageSize(): [number, number] {
    return [global.stage.width, global.stage.height];
  }

  notifySaved(title: string, body: string, filePath: string): void {
    if (this.enabled)
      notifySavedInShell(title, body, filePath);
  }

  setRecordingState(
    active: boolean,
    paused: boolean,
    elapsedSec: number,
    format: string,
    showClicks: boolean,
    sender: string,
  ): void {
    this.recordingActive = active;
    this.recordingSender = active ? sender : '';
    this.indicator!.setRecordingState(active, paused, elapsedSec, format);
    this.clickHighlighter!.setEnabled(active && !paused && showClicks);
  }

  onRecorderSenderVanished(sender: string): void {
    if (this.recordingActive && (!this.recordingSender || this.recordingSender === sender)) {
      this.recordingActive = false;
      this.recordingSender = '';
      this.indicator!.setRecordingState(false, false, 0, '');
      this.clickHighlighter!.setEnabled(false);
    }
  }

  /** Returns the chosen region, or the visible part of the window picked after pressing Tab. */
  async selectRegionInteractive(): Promise<Rect | null> {
    const result = (await this.openOverlay('region'))?.result;
    if (result?.kind === 'region')
      return result.rect;
    if (result?.kind !== 'window')
      return null;
    const { x, y, width, height } = result.entry.rect;
    const visible = normalizeRect(x, y, x + width, y + height, global.stage.width, global.stage.height);
    return visible.width > 0 && visible.height > 0 ? visible : null;
  }

  async recordRegionInteractive(): Promise<void> {
    if (this.recordingActive) {
      this.dbus!.emitRecordingControl('stop');
      return;
    }
    const args = [
      '--record',
      '--format',
      this.settings.get_string('record-format') || 'mp4',
      '--fps',
      String(this.settings.get_int('record-fps') || 30),
    ];
    if (this.settings.get_boolean('record-desktop-audio'))
      args.push('--audio');
    if (this.settings.get_boolean('record-mic-audio'))
      args.push('--mic');
    // Always include mouse cursor in screen recordings (macOS behavior)
    args.push('--cursor');
    args.push(this.settings.get_boolean('record-show-clicks') ? '--show-clicks' : '--no-show-clicks');
    this.spawnUiHelper(args);
  }

  async captureOcrInteractive(): Promise<void> {
    if (!this.hasUiHelper())
      return;
    const tmpPath = await this.runOverlay('region', true);
    if (!tmpPath)
      return;
    this.spawnUiHelper(['--ocr', tmpPath, '--temp']);
  }

  async captureScrollInteractive(): Promise<void> {
    if (!this.hasUiHelper())
      return;
    const rect = await this.selectRegionInteractive();
    if (!rect)
      return;

    const session = new ScrollCaptureSession(
      rect,
      (sessionDir, frameCount) => {
        this.activeScroll = null;
        if (!this.enabled || frameCount === 0) {
          removeDirRecursive(sessionDir);
          return;
        }
        this.spawnUiHelper([
          '--stitch',
          sessionDir,
          '--timeout',
          String(this.settings.get_int('thumbnail-timeout')),
        ]);
      },
      () => {
        this.activeScroll = null;
      },
    );
    this.activeScroll = session;
    session.start();
  }

  private hasUiHelper(): boolean {
    if (GLib.file_test(resolveUiBinary(), GLib.FileTest.IS_EXECUTABLE))
      return true;
    Main.notify('SoleraCapture', _('soleracapture-ui was not found in PATH'));
    return false;
  }

  private spawnUiHelper(args: string[]): void {
    if (this.hasUiHelper())
      Gio.Subprocess.new([resolveUiBinary(), ...args], Gio.SubprocessFlags.NONE);
  }

  private defaultCursor(): boolean {
    return this.settings.get_boolean('include-cursor');
  }

  private async openOverlay(mode: OverlayMode): Promise<{ frozen: FrozenStage; result: OverlayResult } | null> {
    if (!this.enabled || this.openingOverlay || this.activeOverlay || this.activeScroll)
      return null;

    this.openingOverlay = true;
    try {
      const frozen = await captureFrozenStage();
      if (!this.enabled)
        return null;
      const windows = mode === 'screen' ? [] : listCaptureWindows(true);
      this.activeOverlay = new SelectionOverlay(mode, frozen, windows, listCaptureMonitors());
      const result = await this.activeOverlay.open();
      return this.enabled ? { frozen, result } : null;
    } finally {
      this.openingOverlay = false;
      this.activeOverlay?.close();
      this.activeOverlay = null;
    }
  }

  private deliver(pngBytes: any, tempFile: boolean): Promise<string> {
    if (!this.enabled)
      return Promise.resolve('');
    return deliverCapture(pngBytes, this.settings, tempFile, () => this.enabled);
  }

  private async runOverlay(mode: OverlayMode, tempFile: boolean, includeCursor = false): Promise<string> {
    const opened = await this.openOverlay(mode);
    if (!opened || opened.result.kind === 'cancelled')
      return '';
    const { frozen, result } = opened;

    if (result.kind === 'color') {
      copyTextToClipboard(result.hex);
      Main.notify('SoleraCapture', fmt(_('Color {hex} copied to the clipboard'), { hex: result.hex }));
      return result.hex;
    }

    if (result.kind === 'window') {
      const pngBytes = await captureWindowActor(result.entry.actor);
      return this.deliver(pngBytes, tempFile);
    }

    const pngBytes = await compositeTextureToPng(
      frozen.texture,
      result.rect.x,
      result.rect.y,
      result.rect.width,
      result.rect.height,
      frozen.scale,
      includeCursor ? frozen.cursor : null,
    );
    return this.deliver(pngBytes, tempFile);
  }
}
