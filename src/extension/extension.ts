import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import {
  captureDirectScreen,
  captureFrozenStage,
  captureWindowActor,
  compositeTextureToPng,
  copyTextToClipboard,
  deliverCapture,
  getEffectiveSaveDir,
  listCaptureWindows,
} from './compositorCapture';
import { CaptureDBusService, CaptureServiceBackend } from './dbusService';
import { KeybindingManager } from './keybindings';
import { PanelIndicator } from './panelIndicator';
import { PinWindowTracker } from './pinWindowTracker';
import { OverlayMode, SelectionOverlay } from './selectionOverlay';

export default class SoleraCaptureExtension extends Extension implements CaptureServiceBackend {
  private settings: any = null;
  private keybindings: KeybindingManager | null = null;
  private indicator: PanelIndicator | null = null;
  private dbus: CaptureDBusService | null = null;
  private pinTracker: PinWindowTracker | null = null;
  private activeOverlay: SelectionOverlay | null = null;

  enable(): void {
    this.settings = this.getSettings();

    const trigger = (fn: () => Promise<unknown>) => {
      fn().catch(err => logError(err, 'SoleraCapture'));
    };

    this.keybindings = new KeybindingManager(this.settings, {
      onRegion: () => trigger(() => this.captureRegionInteractive(this.defaultCursor(), false)),
      onScreen: () => trigger(() => this.captureScreenDirect(this.defaultCursor(), false)),
      onWindow: () => trigger(() => this.captureWindow(0, this.defaultCursor(), false)),
      onColor: () => trigger(() => this.pickColorInteractive()),
    });
    this.keybindings.enable();

    this.indicator = new PanelIndicator({
      onRegion: () => trigger(() => this.captureRegionInteractive(this.defaultCursor(), false)),
      onWindow: () => trigger(() => this.captureWindow(0, this.defaultCursor(), false)),
      onScreen: () => trigger(() => this.captureScreenDirect(this.defaultCursor(), false)),
      onColor: () => trigger(() => this.pickColorInteractive()),
      onPreferences: () => this.openPreferences(),
      getSaveDir: () => getEffectiveSaveDir(this.settings),
    });
    this.indicator.enable();

    this.dbus = new CaptureDBusService(this);
    this.dbus.enable();

    this.pinTracker = new PinWindowTracker();
    this.pinTracker.enable();
  }

  disable(): void {
    this.activeOverlay?.close();
    this.activeOverlay = null;
    this.pinTracker?.disable();
    this.pinTracker = null;
    this.dbus?.disable();
    this.dbus = null;
    this.indicator?.disable();
    this.indicator = null;
    this.keybindings?.disable();
    this.keybindings = null;
    this.settings = null;
  }

  listWindows() {
    return listCaptureWindows().map(({ actor: _actor, ...info }) => info);
  }

  async captureRegionInteractive(_includeCursor: boolean, tempFile: boolean): Promise<string> {
    return this.runOverlay('region', tempFile);
  }

  async captureScreenDirect(includeCursor: boolean, tempFile: boolean): Promise<string> {
    const pngBytes = await captureDirectScreen(includeCursor);
    return deliverCapture(pngBytes, this.settings, tempFile);
  }

  async captureWindow(windowId: number, _includeCursor: boolean, tempFile: boolean): Promise<string> {
    if (windowId > 0) {
      const target = listCaptureWindows().find(w => w.id === windowId);
      if (!target)
        throw new Error(`No se encontró la ventana con ID ${windowId}`);
      const pngBytes = await captureWindowActor(target.actor);
      return deliverCapture(pngBytes, this.settings, tempFile);
    }
    return this.runOverlay('window', tempFile);
  }

  async pickColorInteractive(): Promise<string> {
    return this.runOverlay('color', false);
  }

  private defaultCursor(): boolean {
    return this.settings?.get_boolean('include-cursor') ?? false;
  }

  private async runOverlay(mode: OverlayMode, tempFile: boolean): Promise<string> {
    if (this.activeOverlay)
      return '';

    const frozen = await captureFrozenStage();
    const windows = listCaptureWindows();
    const overlay = new SelectionOverlay(mode, frozen, windows);
    this.activeOverlay = overlay;

    try {
      const result = await overlay.open();
      if (result.kind === 'cancelled')
        return '';

      if (result.kind === 'color') {
        copyTextToClipboard(result.hex);
        Main.notify('SoleraCapture', `Color ${result.hex} copiado al portapapeles`);
        return result.hex;
      }

      if (result.kind === 'window') {
        const pngBytes = await captureWindowActor(result.entry.actor);
        return deliverCapture(pngBytes, this.settings, tempFile);
      }

      const pngBytes = await compositeTextureToPng(
        frozen.texture,
        result.rect.x,
        result.rect.y,
        result.rect.width,
        result.rect.height,
        frozen.scale,
      );
      return deliverCapture(pngBytes, this.settings, tempFile);
    } finally {
      this.activeOverlay = null;
    }
  }
}
