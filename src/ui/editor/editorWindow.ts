import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import {
  createShmTempPath,
  deleteFileQuietly,
  errorMessage,
  normalizeRect,
  Rect,
  rgbToHex,
} from '../../shared/core';
import { _, N_, fmt } from '../../shared/i18n';
import {
  copyTextureToClipboard,
  defaultSavePath,
  installUiCss,
  notifySavedFile,
  spawnUi,
} from '../helpers';
import {
  convertExportColorMode,
  ExportColorMode,
  hasHeifEncoder,
  replaceExtension,
} from '../hdr/export';
import {
  Annotation,
  cloneData,
  createInitialEditorState,
  EditorHistory,
  hitTestAnnotation,
  ToolId,
  translateAnnotation,
  WatermarkConfig,
  WatermarkPreset,
} from './model';
import {
  exportAnnotatedPng,
  loadImageSurface,
  renderEditorScene,
} from './render';

export interface EditorOptions {
  imagePath: string;
  isTemp: boolean;
}

const TOOL_BUTTONS: Array<{ id: ToolId; icon: string; tip: string }> = [
  { id: 'select', icon: 'edit-select-symbolic', tip: N_('Select / Move (V)') },
  { id: 'rect', icon: 'checkbox-symbolic', tip: N_('Rectangle (R)') },
  { id: 'filled-rect', icon: 'media-playback-stop-symbolic', tip: N_('Filled rectangle (Shift+D)') },
  { id: 'ellipse', icon: 'radio-symbolic', tip: N_('Ellipse (E)') },
  { id: 'arrow', icon: 'go-next-symbolic', tip: N_('Arrow (A)') },
  { id: 'line', icon: 'checkbox-mixed-symbolic', tip: N_('Line (W)') },
  { id: 'pen', icon: 'document-edit-symbolic', tip: N_('Freehand pen (D)') },
  { id: 'highlighter', icon: 'applications-graphics-symbolic', tip: N_('Highlighter (H)') },
  { id: 'text', icon: 'insert-text-symbolic', tip: N_('Text (T)') },
  { id: 'counter', icon: 'view-list-ordered-symbolic', tip: N_('Number counter (B)') },
  { id: 'mosaic', icon: 'view-grid-symbolic', tip: N_('Mosaic / Blur (G)') },
  { id: 'spotlight', icon: 'display-brightness-symbolic', tip: N_('Spotlight (Shift+B)') },
  { id: 'crop', icon: 'edit-cut-symbolic', tip: N_('Crop (C)') },
];

const COLOR_PRESETS = ['#EF4444', '#F59E0B', '#22C55E', '#3B82F6', '#A855F7', '#FFFFFF', '#111827'];

interface ToolStripCallbacks {
  initialTool: ToolId;
  initialColor: string;
  initialStrokeWidth: number;
  onToolChange: (tool: ToolId) => void;
  onColorChange: (hex: string) => void;
  onStrokeWidthChange: (width: number) => void;
  onBlurChange: (blur: boolean) => void;
}

function buildToolStrip(cb: ToolStripCallbacks): { box: any; toggles: Map<ToolId, any> } {
  const toolBar = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 4,
    halign: Gtk.Align.CENTER,
    margin_top: 6,
    margin_bottom: 6,
    margin_start: 8,
    margin_end: 8,
  });

  const toggles = new Map<ToolId, any>();
  let firstToggle: any = null;
  for (const def of TOOL_BUTTONS) {
    const btn = new Gtk.ToggleButton({
      icon_name: def.icon,
      tooltip_text: _(def.tip),
      active: def.id === cb.initialTool,
    });
    if (firstToggle)
      btn.set_group(firstToggle);
    else
      firstToggle = btn;
    btn.connect('toggled', () => {
      if (btn.active)
        cb.onToolChange(def.id);
    });
    toggles.set(def.id, btn);
    toolBar.append(btn);
  }

  toolBar.append(new Gtk.Separator({ orientation: Gtk.Orientation.VERTICAL }));

  const colorDialog = new Gtk.ColorDialog();
  const colorBtn = new Gtk.ColorDialogButton({ dialog: colorDialog, tooltip_text: _('Custom color') });
  const initialRgba = new Gdk.RGBA();
  initialRgba.parse(cb.initialColor);
  colorBtn.set_rgba(initialRgba);
  colorBtn.connect('notify::rgba', () => {
    const c = colorBtn.get_rgba();
    cb.onColorChange(rgbToHex(c.red * 255, c.green * 255, c.blue * 255));
  });
  toolBar.append(colorBtn);

  for (const hex of COLOR_PRESETS) {
    const sw = new Gtk.Button({ tooltip_text: hex, width_request: 22, height_request: 22 });
    const p = new Gtk.CssProvider();
    p.load_from_string(`button { background: ${hex}; min-width: 18px; min-height: 18px; padding: 0; border-radius: 999px; border: 1px solid rgba(255,255,255,0.35); }`);
    sw.get_style_context().add_provider(p, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
    sw.connect('clicked', () => {
      cb.onColorChange(hex);
      const rgba = new Gdk.RGBA();
      rgba.parse(hex);
      colorBtn.set_rgba(rgba);
    });
    toolBar.append(sw);
  }

  toolBar.append(new Gtk.Separator({ orientation: Gtk.Orientation.VERTICAL }));

  const widthSpin = Gtk.SpinButton.new_with_range(1, 24, 1);
  widthSpin.set_value(cb.initialStrokeWidth);
  widthSpin.set_tooltip_text(_('Stroke width'));
  widthSpin.connect('value-changed', () => cb.onStrokeWidthChange(widthSpin.get_value_as_int()));
  toolBar.append(widthSpin);

  const blurToggle = new Gtk.ToggleButton({
    icon_name: 'view-conceal-symbolic',
    tooltip_text: _('Toggle pixelated mosaic / soft blur (G tool)'),
  });
  blurToggle.connect('toggled', () => cb.onBlurChange(blurToggle.active));
  toolBar.append(blurToggle);

  return { box: toolBar, toggles };
}

function buildWatermarkMenu(
  win: any,
  onSelect: (preset: WatermarkPreset, imagePath?: string) => void,
): { button: any; resolveSurface: (wm: WatermarkConfig) => any | null } {
  const popover = new Gtk.Popover();
  const box = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 6,
    margin_top: 8,
    margin_bottom: 8,
    margin_start: 8,
    margin_end: 8,
  });
  const cache = new Map<string, any>();

  const pick = (preset: WatermarkPreset, imagePath = '') => {
    popover.popdown();
    onSelect(preset, imagePath);
  };
  const addBtn = (label: string, fn: () => void) => {
    const b = new Gtk.Button({ label, has_frame: false });
    b.connect('clicked', fn);
    box.append(b);
  };
  addBtn(_('No watermark'), () => pick('none'));
  addBtn(_('Preset: Activate Solera'), () => pick('activate-solera'));
  addBtn(_('Preset: Date and time'), () => pick('timestamp'));
  addBtn(_('PNG / JPG image…'), () => {
    popover.popdown();
    const dialog = new Gtk.FileDialog({ title: _('Choose a watermark image') });
    dialog.open(win, null, (_d: any, res: any) => {
      try {
        const f = dialog.open_finish(res);
        const p = f?.get_path();
        if (p) {
          cache.set(p, loadImageSurface(p));
          onSelect('image', p);
        }
      } catch {}
    });
  });
  popover.set_child(box);

  const button = new Gtk.MenuButton({
    icon_name: 'insert-image-symbolic',
    popover,
    tooltip_text: _('Watermark'),
  });

  const resolveSurface = (wm: WatermarkConfig): any | null => {
    if (wm.preset !== 'image' || !wm.imagePath)
      return null;
    let cached = cache.get(wm.imagePath);
    if (!cached) {
      try {
        cached = loadImageSurface(wm.imagePath);
        cache.set(wm.imagePath, cached);
      } catch {
        cached = null;
      }
    }
    return cached ?? null;
  };

  return { button, resolveSurface };
}

interface CanvasDragContext {
  imgW: number;
  imgH: number;
  getTool: () => ToolId;
  getColor: () => string;
  getStrokeWidth: () => number;
  getMosaicBlur: () => boolean;
  getViewScale: () => number;
  toImg: (wx: number, wy: number) => { x: number; y: number };
  getState: () => EditorHistory['current'];
  setSelectedId: (id: number | null) => void;
  commitAnnotation: (ann: Annotation, bumpCounter?: boolean) => void;
  pushState: (next: EditorHistory['current']) => void;
  redraw: () => void;
}

function attachCanvasDrag(
  canvas: any,
  ctx: CanvasDragContext,
): { getDraft: () => Annotation | null; getDraftCrop: () => Rect | null; getMovePreview: () => Annotation | null } {
  let nextId = 1;
  let dragOrigin = { x: 0, y: 0 };
  let moveBase: Annotation | null = null;
  let movePreview: Annotation | null = null;
  let draft: Annotation | null = null;
  let draftCrop: Rect | null = null;

  const drag = new Gtk.GestureDrag();
  drag.connect('drag-begin', (_g: any, sx: number, sy: number) => {
    dragOrigin = ctx.toImg(sx, sy);
    const tool = ctx.getTool();
    const color = ctx.getColor();
    const strokeWidth = ctx.getStrokeWidth();

    if (tool === 'select') {
      const hit = hitTestAnnotation(ctx.getState().annotations, dragOrigin.x, dragOrigin.y);
      ctx.setSelectedId(hit ? hit.id : null);
      moveBase = hit ? cloneData(hit) : null;
      movePreview = null;
      ctx.redraw();
      return;
    }

    if (tool === 'counter') {
      ctx.commitAnnotation(
        {
          id: nextId++,
          kind: 'counter',
          x: dragOrigin.x,
          y: dragOrigin.y,
          num: ctx.getState().nextCounter,
          color,
          radius: Math.max(14, strokeWidth * 3.5),
        },
        true,
      );
      return;
    }

    if (tool === 'text') {
      const pop = new Gtk.Popover();
      pop.set_parent(canvas);
      pop.set_pointing_to(new Gdk.Rectangle({ x: Math.round(sx), y: Math.round(sy), width: 1, height: 1 }));
      const entry = new Gtk.Entry({ placeholder_text: _('Text + Enter…'), width_chars: 22 });
      const pt = { ...dragOrigin };
      entry.connect('activate', () => {
        const text = entry.get_text().trim();
        if (text) {
          ctx.commitAnnotation({
            id: nextId++,
            kind: 'text',
            x: pt.x,
            y: pt.y,
            text,
            color,
            fontSize: Math.max(18, strokeWidth * 5),
          });
        }
        pop.popdown();
      });
      pop.set_child(entry);
      pop.connect('closed', () => pop.unparent());
      pop.popup();
      entry.grab_focus();
      return;
    }

    if (tool === 'crop') {
      draftCrop = normalizeRect(dragOrigin.x, dragOrigin.y, dragOrigin.x, dragOrigin.y, ctx.imgW, ctx.imgH);
      return;
    }

    if (tool === 'pen' || tool === 'highlighter') {
      draft = { id: nextId++, kind: tool, points: [dragOrigin], color, strokeWidth };
    } else if (tool === 'mosaic') {
      draft = {
        id: nextId++,
        kind: 'mosaic',
        x: dragOrigin.x,
        y: dragOrigin.y,
        width: 0,
        height: 0,
        blockSize: Math.max(8, strokeWidth * 3),
        blur: ctx.getMosaicBlur(),
      };
    } else if (tool === 'spotlight') {
      draft = { id: nextId++, kind: 'spotlight', x: dragOrigin.x, y: dragOrigin.y, width: 0, height: 0 };
    } else {
      draft = {
        id: nextId++,
        kind: tool,
        x1: dragOrigin.x,
        y1: dragOrigin.y,
        x2: dragOrigin.x,
        y2: dragOrigin.y,
        color,
        strokeWidth,
      };
    }
    ctx.redraw();
  });

  drag.connect('drag-update', (_g: any, ox: number, oy: number) => {
    const scale = ctx.getViewScale();
    const dx = ox / scale;
    const dy = oy / scale;
    const curX = Math.max(0, Math.min(ctx.imgW, dragOrigin.x + dx));
    const curY = Math.max(0, Math.min(ctx.imgH, dragOrigin.y + dy));
    const tool = ctx.getTool();

    if (tool === 'select' && moveBase) {
      movePreview = translateAnnotation(moveBase, dx, dy);
      ctx.redraw();
      return;
    }

    if (tool === 'crop' && draftCrop) {
      draftCrop = normalizeRect(dragOrigin.x, dragOrigin.y, curX, curY, ctx.imgW, ctx.imgH);
      ctx.redraw();
      return;
    }

    if (!draft)
      return;

    if (draft.kind === 'pen' || draft.kind === 'highlighter') {
      draft.points.push({ x: curX, y: curY });
    } else if (draft.kind === 'mosaic' || draft.kind === 'spotlight') {
      const r = normalizeRect(dragOrigin.x, dragOrigin.y, curX, curY, ctx.imgW, ctx.imgH);
      draft.x = r.x;
      draft.y = r.y;
      draft.width = r.width;
      draft.height = r.height;
    } else if (
      draft.kind === 'rect' ||
      draft.kind === 'filled-rect' ||
      draft.kind === 'ellipse' ||
      draft.kind === 'arrow' ||
      draft.kind === 'line'
    ) {
      draft.x2 = curX;
      draft.y2 = curY;
    }
    ctx.redraw();
  });

  drag.connect('drag-end', (_g: any, ox: number, oy: number) => {
    const tool = ctx.getTool();
    if (tool === 'select' && moveBase) {
      if (Math.hypot(ox, oy) > 2 && movePreview) {
        const next = cloneData(ctx.getState());
        const idx = next.annotations.findIndex(a => a.id === moveBase!.id);
        if (idx >= 0)
          next.annotations[idx] = movePreview;
        ctx.pushState(next);
      }
      moveBase = null;
      movePreview = null;
      ctx.redraw();
      return;
    }

    if (tool === 'crop' && draftCrop) {
      if (draftCrop.width >= 8 && draftCrop.height >= 8) {
        const next = cloneData(ctx.getState());
        next.crop = draftCrop;
        ctx.pushState(next);
      }
      draftCrop = null;
      ctx.redraw();
      return;
    }

    if (draft) {
      const finished: Annotation = draft;
      draft = null;
      let valid = false;
      switch (finished.kind) {
        case 'pen':
        case 'highlighter':
          valid = finished.points.length >= 2;
          break;
        case 'mosaic':
        case 'spotlight':
          valid = finished.width >= 4 && finished.height >= 4;
          break;
        case 'text':
        case 'counter':
          valid = true;
          break;
        case 'rect':
        case 'filled-rect':
        case 'ellipse':
        case 'arrow':
        case 'line':
          valid = Math.hypot(finished.x2 - finished.x1, finished.y2 - finished.y1) >= 4;
          break;
      }

      if (valid)
        ctx.commitAnnotation(finished);
      else
        ctx.redraw();
    }
  });
  canvas.add_controller(drag);

  return {
    getDraft: () => draft,
    getDraftCrop: () => draftCrop,
    getMovePreview: () => movePreview,
  };
}

export function runEditorApp(opts: EditorOptions): number {
  const app = new Adw.Application({
    application_id: 'org.soleralinux.Capture.Editor',
    flags: Gio.ApplicationFlags.NON_UNIQUE,
  });

  app.connect('activate', () => {
    installUiCss();

    const baseSurface = loadImageSurface(opts.imagePath);
    const imgW = baseSurface.getWidth();
    const imgH = baseSurface.getHeight();
    const history = new EditorHistory(createInitialEditorState());

    let activeTool: ToolId = 'arrow';
    let activeColor = '#EF4444';
    let strokeWidth = 4;
    let mosaicBlur = false;
    let selectedId: number | null = null;
    let wmSurface: any | null = null;

    // Coordinate mapping between widget space and image space
    let viewScale = 1;
    let viewOffX = 0;
    let viewOffY = 0;

    const toImg = (wx: number, wy: number) => ({
      x: Math.max(0, Math.min(imgW, (wx - viewOffX) / viewScale)),
      y: Math.max(0, Math.min(imgH, (wy - viewOffY) / viewScale)),
    });

    const win = new Adw.ApplicationWindow({
      application: app,
      title: `SoleraCapture — ${GLib.path_get_basename(opts.imagePath)}`,
      default_width: Math.min(1280, Math.max(820, imgW + 64)),
      default_height: Math.min(860, Math.max(580, imgH + 130)),
    });

    const toastOverlay = new Adw.ToastOverlay();
    const notifyToast = (msg: string) => toastOverlay.add_toast(new Adw.Toast({ title: msg, timeout: 2 }));

    const toolbarView = new Adw.ToolbarView();
    const header = new Adw.HeaderBar();

    // Left: Undo / Redo + Watermark menu
    const undoBtn = new Gtk.Button({ icon_name: 'edit-undo-symbolic', tooltip_text: _('Undo (Ctrl+Z)') });
    const redoBtn = new Gtk.Button({ icon_name: 'edit-redo-symbolic', tooltip_text: _('Redo (Ctrl+Shift+Z)') });
    header.pack_start(undoBtn);
    header.pack_start(redoBtn);

    const wmMenu = buildWatermarkMenu(win, (preset, imagePath = '') => {
      const next = cloneData(history.current);
      next.watermark = { ...next.watermark, preset, imagePath };
      history.push(next);
      syncWatermarkSurface();
      syncButtons();
      canvas.queue_draw();
    });
    const syncWatermarkSurface = () => {
      wmSurface = wmMenu.resolveSurface(history.current.watermark);
    };
    header.pack_start(wmMenu.button);

    // Right: OCR, Pin, Copy, SDR format selector, Save
    const EXPORT_MODES: ExportColorMode[] = hasHeifEncoder()
      ? ['sdr-png', 'sdr-heic', 'sdr-avif']
      : ['sdr-png'];
    const EXPORT_LABELS = hasHeifEncoder()
      ? ['PNG', 'HEIC', 'AVIF']
      : ['PNG'];
    let exportMode: ExportColorMode = 'sdr-png';

    const formatDrop = Gtk.DropDown.new_from_strings(EXPORT_LABELS);
    formatDrop.set_selected(0);
    formatDrop.set_tooltip_text(_('Export format (PNG / HEIC / AVIF)'));
    formatDrop.connect('notify::selected', () => {
      exportMode = EXPORT_MODES[formatDrop.get_selected()] ?? 'sdr-png';
    });

    const ocrBtn = new Gtk.Button({ icon_name: 'edit-find-symbolic', tooltip_text: _('Extract text (OCR)') });
    const copyBtn = new Gtk.Button({ icon_name: 'edit-copy-symbolic', tooltip_text: _('Copy (Ctrl+C)') });
    const pinBtn = new Gtk.Button({ icon_name: 'view-pin-symbolic', tooltip_text: _('Pin the edited image') });
    const saveBtn = new Gtk.Button({ label: _('Save'), tooltip_text: _('Save (Ctrl+S)') });
    saveBtn.add_css_class('suggested-action');
    header.pack_end(saveBtn);
    header.pack_end(formatDrop);
    header.pack_end(pinBtn);
    header.pack_end(copyBtn);
    header.pack_end(ocrBtn);
    toolbarView.add_top_bar(header);

    // Compact grouped tool strip (HyprCapture / Omarchy style)
    const { box: toolBar, toggles: toolToggleMap } = buildToolStrip({
      initialTool: activeTool,
      initialColor: activeColor,
      initialStrokeWidth: strokeWidth,
      onToolChange: id => {
        activeTool = id;
        if (activeTool !== 'select')
          selectedId = null;
        canvas.queue_draw();
      },
      onColorChange: hex => {
        activeColor = hex;
      },
      onStrokeWidthChange: width => {
        strokeWidth = width;
      },
      onBlurChange: blur => {
        mosaicBlur = blur;
      },
    });

    // Canvas
    const canvas = new Gtk.DrawingArea({ hexpand: true, vexpand: true });
    const syncButtons = () => {
      undoBtn.sensitive = history.canUndo();
      redoBtn.sensitive = history.canRedo();
    };
    syncButtons();

    const commitAnnotation = (ann: Annotation, bumpCounter = false) => {
      const next = cloneData(history.current);
      next.annotations.push(ann);
      if (bumpCounter)
        next.nextCounter++;
      history.push(next);
      syncButtons();
      canvas.queue_draw();
    };

    const dragState = attachCanvasDrag(canvas, {
      imgW,
      imgH,
      getTool: () => activeTool,
      getColor: () => activeColor,
      getStrokeWidth: () => strokeWidth,
      getMosaicBlur: () => mosaicBlur,
      getViewScale: () => viewScale,
      toImg,
      getState: () => history.current,
      setSelectedId: id => {
        selectedId = id;
      },
      commitAnnotation,
      pushState: next => {
        history.push(next);
        syncButtons();
      },
      redraw: () => canvas.queue_draw(),
    });

    canvas.set_draw_func((_area: any, cr: any, areaW: number, areaH: number) => {
      cr.setSourceRGBA(0.09, 0.1, 0.12, 1);
      cr.rectangle(0, 0, areaW, areaH);
      cr.fill();

      const pad = 16;
      viewScale = Math.min((areaW - pad * 2) / imgW, (areaH - pad * 2) / imgH, 1.5);
      viewOffX = Math.round((areaW - imgW * viewScale) / 2);
      viewOffY = Math.round((areaH - imgH * viewScale) / 2);

      cr.save();
      cr.translate(viewOffX, viewOffY);
      cr.scale(viewScale, viewScale);
      const movePreview = dragState.getMovePreview();
      const displayState = movePreview
        ? {
            ...history.current,
            annotations: history.current.annotations.map(a =>
              a.id === movePreview.id ? movePreview : a,
            ),
          }
        : history.current;
      renderEditorScene(cr, baseSurface, displayState, dragState.getDraft(), selectedId, wmSurface);

      // Show crop frame overlay if active or dragging crop
      const crop = dragState.getDraftCrop() ?? history.current.crop;
      if (crop) {
        cr.setSourceRGBA(0, 0, 0, 0.52);
        cr.setFillRule(1); // EVEN_ODD
        cr.rectangle(0, 0, imgW, imgH);
        cr.rectangle(crop.x, crop.y, crop.width, crop.height);
        cr.fill();

        cr.setSourceRGBA(0.96, 0.62, 0.04, 1);
        cr.setLineWidth(2 / viewScale);
        cr.rectangle(crop.x, crop.y, crop.width, crop.height);
        cr.stroke();
      }
      cr.restore();
    });

    // Export actions
    const renderToTempPng = (): string => {
      const tmp = createShmTempPath('soleracapture-edit');
      return exportAnnotatedPng(baseSurface, history.current, tmp, wmSurface);
    };

    const showError = (err: unknown) => notifyToast(`Error: ${errorMessage(err)}`);
    const withErrorToast = (action: () => void) => () => {
      try {
        action();
      } catch (err) {
        showError(err);
      }
    };

    // Last state the user saved or copied; closing with a different one asks first
    let keptState = history.current;

    const doCopy = withErrorToast(() => {
      const tmp = renderToTempPng();
      try {
        copyTextureToClipboard(Gdk.Texture.new_from_filename(tmp));
        keptState = history.current;
        notifyToast(_('Edited image copied to the clipboard'));
      } finally {
        deleteFileQuietly(tmp);
      }
    });

    // Chosen once for temporary captures, so that saving again updates the same file
    let saveTarget = opts.isTemp ? '' : opts.imagePath;
    const doSave = () => {
      saveTarget ||= defaultSavePath();
      try {
        let savedPath = saveTarget;
        if (exportMode === 'sdr-png') {
          exportAnnotatedPng(baseSurface, history.current, saveTarget, wmSurface);
        } else {
          const tmpPng = renderToTempPng();
          try {
            savedPath = convertExportColorMode(tmpPng, replaceExtension(saveTarget, exportMode), exportMode);
          } finally {
            deleteFileQuietly(tmpPng);
          }
        }
        keptState = history.current;
        const base = GLib.path_get_basename(savedPath);
        notifyToast(fmt(_('Saved: {file}'), { file: base }));
        notifySavedFile('SoleraCapture', fmt(_('Image saved: {file}'), { file: base }), savedPath);
      } catch (err) {
        showError(err);
      }
    };

    const doPin = withErrorToast(() => {
      const tmp = renderToTempPng();
      spawnUi(['--pin', tmp, '--temp']);
      notifyToast(_('Pinned to screen'));
    });

    const doOcr = withErrorToast(() => {
      const tmp = renderToTempPng();
      spawnUi(['--ocr', tmp, '--temp']);
    });

    undoBtn.connect('clicked', () => {
      history.undo();
      selectedId = null;
      syncWatermarkSurface();
      syncButtons();
      canvas.queue_draw();
    });
    redoBtn.connect('clicked', () => {
      history.redo();
      selectedId = null;
      syncWatermarkSurface();
      syncButtons();
      canvas.queue_draw();
    });
    copyBtn.connect('clicked', doCopy);
    saveBtn.connect('clicked', doSave);
    pinBtn.connect('clicked', doPin);
    ocrBtn.connect('clicked', doOcr);

    // Keyboard shortcuts matching HyprCapture
    const selectTool = (id: ToolId) => {
      const btn = toolToggleMap.get(id);
      if (btn)
        btn.set_active(true);
    };

    const keys = new Gtk.EventControllerKey();
    keys.connect('key-pressed', (_c: any, keyval: number, _code: number, state: number) => {
      const ctrl = Boolean(state & Gdk.ModifierType.CONTROL_MASK);
      const shift = Boolean(state & Gdk.ModifierType.SHIFT_MASK);

      if (ctrl && (keyval === Gdk.KEY_z || keyval === Gdk.KEY_Z)) {
        if (shift) history.redo();
        else history.undo();
        selectedId = null;
        syncWatermarkSurface();
        syncButtons();
        canvas.queue_draw();
        return true;
      }
      if (ctrl && (keyval === Gdk.KEY_c || keyval === Gdk.KEY_C)) {
        doCopy();
        return true;
      }
      if (ctrl && (keyval === Gdk.KEY_s || keyval === Gdk.KEY_S)) {
        doSave();
        return true;
      }
      if (keyval === Gdk.KEY_Escape) {
        win.close();
        return true;
      }
      if ((keyval === Gdk.KEY_Delete || keyval === Gdk.KEY_BackSpace) && selectedId !== null) {
        const next = cloneData(history.current);
        next.annotations = next.annotations.filter(a => a.id !== selectedId);
        selectedId = null;
        history.push(next);
        syncButtons();
        canvas.queue_draw();
        return true;
      }

      if (ctrl)
        return false;

      if (keyval === Gdk.KEY_v || keyval === Gdk.KEY_V) selectTool('select');
      else if (keyval === Gdk.KEY_r || keyval === Gdk.KEY_R) selectTool('rect');
      else if (shift && (keyval === Gdk.KEY_d || keyval === Gdk.KEY_D)) selectTool('filled-rect');
      else if (keyval === Gdk.KEY_e || keyval === Gdk.KEY_E) selectTool('ellipse');
      else if (keyval === Gdk.KEY_a || keyval === Gdk.KEY_A) selectTool('arrow');
      else if (keyval === Gdk.KEY_w || keyval === Gdk.KEY_W) selectTool('line');
      else if (keyval === Gdk.KEY_d || keyval === Gdk.KEY_D) selectTool('pen');
      else if (keyval === Gdk.KEY_h || keyval === Gdk.KEY_H) selectTool('highlighter');
      else if (keyval === Gdk.KEY_t || keyval === Gdk.KEY_T) selectTool('text');
      else if (shift && (keyval === Gdk.KEY_b || keyval === Gdk.KEY_B)) selectTool('spotlight');
      else if (keyval === Gdk.KEY_b || keyval === Gdk.KEY_B) selectTool('counter');
      else if (keyval === Gdk.KEY_g || keyval === Gdk.KEY_G) selectTool('mosaic');
      else if (keyval === Gdk.KEY_c || keyval === Gdk.KEY_C) selectTool('crop');
      else return false;

      return true;
    });
    win.add_controller(keys);

    const contentBox = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
    contentBox.append(toolBar);
    contentBox.append(canvas);

    toolbarView.set_content(contentBox);
    toastOverlay.set_child(toolbarView);
    win.set_content(toastOverlay);

    let discardChanges = false;
    const confirmDiscard = () => {
      const dialog = new Adw.AlertDialog({
        heading: _('Discard the changes?'),
        body: _('The annotations have not been saved or copied.'),
        close_response: 'cancel',
      });
      dialog.add_response('cancel', _('Cancel'));
      dialog.add_response('discard', _('Discard'));
      dialog.set_response_appearance('discard', Adw.ResponseAppearance.DESTRUCTIVE);
      dialog.connect('response::discard', () => {
        discardChanges = true;
        win.close();
      });
      dialog.present(win);
    };

    win.connect('close-request', () => {
      if (history.current !== keptState && !discardChanges) {
        confirmDiscard();
        return true;
      }
      if (opts.isTemp)
        deleteFileQuietly(opts.imagePath);
      return false;
    });

    win.present();
  });

  return app.run([]);
}
