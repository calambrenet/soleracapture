import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { formatAccelLabel, formatRecordClock } from '../shared/core';
import { formatMenuLabel, t } from '../shared/i18n';

export interface IndicatorCallbacks {
  onRegion: () => void;
  onWindow: () => void;
  onScreen: () => void;
  onScroll: () => void;
  onRecord: () => void;
  onRecordStop: () => void;
  onRecordPauseToggle: () => void;
  onRecordCancel: () => void;
  onOcr: () => void;
  onColor: () => void;
  onPreferences: () => void;
  getSaveDir: () => string;
}

interface ShortcutBoundItem {
  item: any;
  labelKey:
    | 'capture.region'
    | 'capture.window'
    | 'capture.screen'
    | 'capture.scroll'
    | 'capture.record'
    | 'capture.ocr'
    | 'capture.color'
    | 'record.stop';
  settingKey: string;
}

export class PanelIndicator {
  private button: PanelMenu.Button | null = null;
  private panelBox: any = null;
  private icon: any = null;
  private recLabel: any = null;
  private stopItem: any = null;
  private pauseItem: any = null;
  private cancelItem: any = null;
  private recSep: any = null;
  private startRecordItem: any = null;
  private boundItems: ShortcutBoundItem[] = [];
  private settingsSignalIds: number[] = [];

  constructor(private settings: any, private callbacks: IndicatorCallbacks) {}

  enable(): void {
    const btn = new PanelMenu.Button(0.0, 'SoleraCapture', false);
    this.panelBox = new St.BoxLayout({
      style_class: 'soleracapture-panel-box',
      y_align: Clutter.ActorAlign.CENTER,
    });
    this.icon = new St.Icon({
      icon_name: 'camera-photo-symbolic',
      style_class: 'system-status-icon',
    });
    this.recLabel = new St.Label({
      style_class: 'soleracapture-panel-recording-label',
      text: '',
      y_align: Clutter.ActorAlign.CENTER,
      visible: false,
    });
    this.panelBox.add_child(this.icon);
    this.panelBox.add_child(this.recLabel);
    btn.add_child(this.panelBox);

    const readShortcut = (settingKey: string): string => {
      try {
        const arr = this.settings?.get_strv?.(settingKey) as string[];
        return arr && arr.length > 0 ? formatAccelLabel(arr[0]) : '';
      } catch {
        return '';
      }
    };

    const addImmediateAction = (label: string, fn: () => void) => {
      const item = new PopupMenu.PopupMenuItem(label);
      item.connect('activate', () => {
        btn.menu.close();
        fn();
      });
      btn.menu.addMenuItem(item);
      return item;
    };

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
      return item;
    };

    const bindShortcutLabel = (
      item: any,
      labelKey: ShortcutBoundItem['labelKey'],
      settingKey: string,
    ) => {
      this.boundItems.push({ item, labelKey, settingKey });
      item.label.set_text(formatMenuLabel(t(labelKey), readShortcut(settingKey)));
    };

    // Active recording controls (shown only while recording)
    this.stopItem = addImmediateAction(t('record.stop'), this.callbacks.onRecordStop);
    bindShortcutLabel(this.stopItem, 'record.stop', 'shortcut-record');
    this.pauseItem = addImmediateAction(t('record.pause'), this.callbacks.onRecordPauseToggle);
    this.cancelItem = addImmediateAction(t('record.cancel'), this.callbacks.onRecordCancel);
    this.recSep = new PopupMenu.PopupSeparatorMenuItem();
    btn.menu.addMenuItem(this.recSep);
    this.stopItem.visible = false;
    this.pauseItem.visible = false;
    this.cancelItem.visible = false;
    this.recSep.visible = false;

    const regionItem = addAction(t('capture.region'), this.callbacks.onRegion);
    bindShortcutLabel(regionItem, 'capture.region', 'shortcut-region');
    const windowItem = addAction(t('capture.window'), this.callbacks.onWindow);
    bindShortcutLabel(windowItem, 'capture.window', 'shortcut-window');
    const screenItem = addAction(t('capture.screen'), this.callbacks.onScreen);
    bindShortcutLabel(screenItem, 'capture.screen', 'shortcut-screen');
    const scrollItem = addAction(t('capture.scroll'), this.callbacks.onScroll);
    bindShortcutLabel(scrollItem, 'capture.scroll', 'shortcut-scroll');
    this.startRecordItem = addAction(t('capture.record'), this.callbacks.onRecord);
    bindShortcutLabel(this.startRecordItem, 'capture.record', 'shortcut-record');
    const ocrItem = addAction(t('capture.ocr'), this.callbacks.onOcr);
    bindShortcutLabel(ocrItem, 'capture.ocr', 'shortcut-ocr');
    const colorItem = addAction(t('capture.color'), this.callbacks.onColor);
    bindShortcutLabel(colorItem, 'capture.color', 'shortcut-color');

    // Keep menu shortcut hints synchronized live with user preferences
    const uniqueKeys = new Set(this.boundItems.map(b => b.settingKey));
    for (const key of uniqueKeys) {
      if (this.settings?.connect) {
        const id = this.settings.connect(`changed::${key}`, () => {
          const accel = readShortcut(key);
          for (const entry of this.boundItems) {
            if (entry.settingKey === key)
              entry.item.label.set_text(formatMenuLabel(t(entry.labelKey), accel));
          }
        });
        this.settingsSignalIds.push(id);
      }
    }

    btn.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

    const openDirItem = new PopupMenu.PopupMenuItem(t('menu.openDir'));
    openDirItem.connect('activate', () => {
      const dir = this.callbacks.getSaveDir();
      const file = Gio.File.new_for_path(dir);
      if (!file.query_exists(null))
        file.make_directory_with_parents(null);
      Gio.AppInfo.launch_default_for_uri(file.get_uri(), null);
    });
    btn.menu.addMenuItem(openDirItem);

    const prefsItem = new PopupMenu.PopupMenuItem(t('menu.prefs'));
    prefsItem.connect('activate', () => this.callbacks.onPreferences());
    btn.menu.addMenuItem(prefsItem);

    Main.panel.addToStatusArea('soleracapture', btn);
    this.button = btn;
  }

  setRecordingState(active: boolean, paused: boolean, elapsedSec: number, _format: string): void {
    if (!this.button || !this.panelBox || !this.icon || !this.recLabel)
      return;

    if (active) {
      this.panelBox.set_style_class_name(
        paused
          ? 'soleracapture-panel-box soleracapture-panel-recording-paused'
          : 'soleracapture-panel-box soleracapture-panel-recording',
      );
      this.icon.set_icon_name(paused ? 'media-playback-pause-symbolic' : 'media-record-symbolic');
      this.recLabel.set_text(formatRecordClock(elapsedSec));
      this.recLabel.visible = true;
    } else {
      this.panelBox.set_style_class_name('soleracapture-panel-box');
      this.icon.set_icon_name('camera-photo-symbolic');
      this.recLabel.set_text('');
      this.recLabel.visible = false;
    }

    if (this.stopItem)
      this.stopItem.visible = active;
    if (this.pauseItem) {
      this.pauseItem.visible = active;
      this.pauseItem.label.set_text(paused ? t('record.resume') : t('record.pause'));
    }
    if (this.cancelItem)
      this.cancelItem.visible = active;
    if (this.recSep)
      this.recSep.visible = active;
    if (this.startRecordItem)
      this.startRecordItem.visible = !active;
  }

  disable(): void {
    for (const id of this.settingsSignalIds) {
      try {
        this.settings?.disconnect?.(id);
      } catch {}
    }
    this.settingsSignalIds = [];
    this.boundItems = [];
    this.button?.destroy();
    this.button = null;
    this.panelBox = null;
    this.icon = null;
    this.recLabel = null;
    this.stopItem = null;
    this.pauseItem = null;
    this.cancelItem = null;
    this.recSep = null;
    this.startRecordItem = null;
  }
}
