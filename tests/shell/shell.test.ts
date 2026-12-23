// End-to-end checks against a real GNOME Shell and PipeWire. Launched by run.sh.
import Cairo from 'cairo';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { DBUS_NAME, DBUS_PATH, selectRecordableWindows, WindowInfo } from '../../src/shared/core';

const work = ARGV[0];
const bin = `${GLib.get_home_dir()}/.local/bin`;
const image = `${work}/image.png`;

function assert(condition: boolean, label: string): void {
  if (!condition)
    throw new Error(`FAIL: ${label}`);
}

const sleep = (ms: number) =>
  new Promise<void>(resolve => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve();
      return GLib.SOURCE_REMOVE;
    });
  });

async function waitFor<T>(what: string, check: () => T | null | undefined | false, timeoutMs = 10000): Promise<T> {
  for (let waited = 0; waited < timeoutMs; waited += 100) {
    const value = check();
    if (value)
      return value;
    await sleep(100);
  }
  throw new Error(`FAIL: timed out waiting for ${what}`);
}

function callDBus(name: string, path: string, method: string, params: any, reply: string): any {
  const res = Gio.DBus.session.call_sync(
    name,
    path,
    name,
    method,
    params,
    new GLib.VariantType(reply),
    Gio.DBusCallFlags.NONE,
    15000,
    null,
  );
  return res.deepUnpack()[0];
}

/** Runs code inside gnome-shell; see helper-extension for the names in scope. */
function inShell(code: string): any {
  return JSON.parse(
    callDBus('org.soleralinux.CaptureTest', '/org/soleralinux/CaptureTest', 'Eval', new GLib.Variant('(s)', [code]), '(s)'),
  );
}

const listWindows = (): WindowInfo[] => JSON.parse(callDBus(DBUS_NAME, DBUS_PATH, 'ListWindows', null, '(s)'));
const notifications = (): string[] => inShell('return helper.notifications');
const exists = (path: string) => GLib.file_test(path, GLib.FileTest.EXISTS);
const listDir = (path: string): string[] => {
  const names: string[] = [];
  const en = Gio.File.new_for_path(path).enumerate_children('standard::name', 0 as any, null);
  let info: any;
  while ((info = en.next_file(null)) !== null)
    names.push(info.get_name());
  return names;
};
const spawn = (...args: string[]) => Gio.Subprocess.new(args, Gio.SubprocessFlags.NONE);
const exited = (proc: any) => new Promise<void>(resolve => proc.wait_async(null, () => resolve()));

async function run(...args: string[]): Promise<string> {
  const proc = Gio.Subprocess.new(args, Gio.SubprocessFlags.STDOUT_PIPE);
  return new Promise(resolve =>
    proc.communicate_utf8_async(null, null, (_p: any, res: any) => resolve(proc.communicate_utf8_finish(res)[1])),
  );
}

async function videoSeconds(path: string): Promise<number> {
  return Number(await run('ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path));
}

// A window that repaints all the time, like a video player
const CLIENT = `
import Gtk from 'gi://Gtk?version=4.0';
import GLib from 'gi://GLib';
const app = new Gtk.Application({ application_id: 'org.example.Client' });
app.connect('activate', () => {
  const win = new Gtk.ApplicationWindow({ application: app, title: 'client', default_width: 400, default_height: 300 });
  const label = new Gtk.Label();
  let n = 0;
  GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => { label.label = String(n++); return true; });
  win.set_child(label);
  win.present();
});
app.run([]);
`;

async function withClient(test: (win: WindowInfo) => Promise<void>): Promise<void> {
  GLib.file_set_contents(`${work}/client.js`, CLIENT);
  const proc = spawn('gjs', '-m', `${work}/client.js`);
  try {
    await test(await waitFor('the client window', () => listWindows().find(w => w.title === 'client')));
  } finally {
    proc.force_exit();
    await exited(proc);
  }
}

async function testPinAndThumbnailStayAbove(): Promise<void> {
  const procs = [spawn(`${bin}/soleracapture-ui`, '--pin', image), spawn(`${bin}/soleracapture-ui`, '--thumbnail', image, '--timeout', '0')];
  try {
    await waitFor('pin and thumbnail to be kept above', () => {
      const above = inShell(`return global.get_window_actors().map(a => a.meta_window)
        .filter(w => w.get_title()?.startsWith('SoleraCapture')).map(w => w.is_above())`);
      return above.length === 2 && above.every(Boolean);
    });
    await waitFor('the thumbnail to move to its corner', () =>
      inShell(`const w = global.get_window_actors().map(a => a.meta_window)
        .find(w => w.get_title()?.startsWith('SoleraCaptureThumb:'));
        const r = w.get_frame_rect(); return r.y + r.height > 600`),
    ).catch(err => {
      print(inShell(`return global.get_window_actors().map(a => { const w = a.meta_window, r = w.get_frame_rect();
        return [w.get_title(), r.x, r.y, r.width, r.height]; })`).join(' | '));
      throw err;
    });
  } finally {
    procs.forEach(p => p.force_exit());
    await Promise.all(procs.map(exited));
  }
}

async function testRecorderBarIsNotRecordable(): Promise<void> {
  const proc = spawn(`${bin}/soleracapture-ui`, '--record');
  try {
    const windows = await waitFor('the recorder bar', () => {
      const list = listWindows();
      return list.length > 0 && list;
    });
    assert(selectRecordableWindows(windows).length === 0, 'the recorder bar is not offered as a target');
  } finally {
    proc.send_signal(15);
    await exited(proc);
  }
}

async function testWindowOnAnotherWorkspace(): Promise<void> {
  await withClient(async win => {
    inShell(`const w = global.get_window_actors().map(a => a.meta_window).find(w => w.get_id() === ${win.id});
      w.change_workspace_by_index(1, true); return true`);
    const listed = listWindows().find(w => w.id === win.id);
    assert(listed?.isOnActiveWorkspace === false, '--list-windows includes other workspaces');
    const out = `${work}/other-workspace.png`;
    await run(`${bin}/soleracapture-shot`, '--window', String(win.id), '-o', out);
    assert(exists(out), '--window <id> captures a window on another workspace');
  });
}

async function testForeignCaptureNotice(): Promise<void> {
  const before = notifications().length;
  await run(`${bin}/soleracapture-shot`, '--screen', '-o', `${work}/own.png`);
  assert(exists(`${work}/own.png`), 'soleracapture-shot --screen writes the file');
  await sleep(300);
  assert(notifications().length === before, 'our own CLI shows no notice');
  // This test process is gjs too, but it is not one of the installed scripts
  callDBus(DBUS_NAME, DBUS_PATH, 'CaptureScreen', new GLib.Variant('(bb)', [false, true]), '(s)');
  await waitFor('the notice about a foreign capture', () =>
    notifications().some(n => n.includes('Another program took a screenshot')),
  );
}

async function testSaveErrorIsNotified(): Promise<void> {
  GLib.file_set_contents(`${work}/not-a-folder`, 'x');
  inShell(`capture().settings.set_string('save-dir', '${work}/not-a-folder'); return true`);
  await run(`${bin}/soleracapture-shot`, '--screen');
  inShell(`capture().settings.reset('save-dir'); return true`);
  await waitFor('the save error', () => notifications().some(n => n.includes('Could not save the capture')));
}

async function testRecordings(): Promise<void> {
  const record = (out: string, ...args: string[]) =>
    spawn(`${bin}/soleracapture-ui`, '--record', '--autostart', '--output', out, ...args);
  const area = ['--area', '0,0,640,480'];
  const staged = (out: string) => {
    const names: string[] = [];
    const en = Gio.File.new_for_path(GLib.path_get_dirname(out)).enumerate_children('standard::name,standard::size', 0 as any, null);
    let info: any;
    while ((info = en.next_file(null)) !== null) {
      if (info.get_name().startsWith(`${GLib.path_get_basename(out)}.`) && info.get_size() > 0)
        names.push(info.get_name());
    }
    return names;
  };

  await withClient(async win => {
    const timed = `${work}/timed.mp4`;
    await exited(record(timed, ...area, '--duration', '2'));
    assert((await videoSeconds(timed)) > 1, 'area recording with --duration');

    const windowed = `${work}/window.mp4`;
    await exited(record(windowed, '--window-id', String(win.id), '--duration', '2'));
    assert((await videoSeconds(windowed)) > 1, 'window recording');

    const external = `${work}/external.mp4`;
    const stopped = record(external, ...area);
    await waitFor('the recording to start', () => staged(external).length > 0);
    await sleep(2500);
    inShell('helper.castHandles.at(-1).stop(); return true');
    await exited(stopped);
    assert((await videoSeconds(external)) > 1, "recording stopped from GNOME's own indicator");

    const terminated = `${work}/sigterm.mp4`;
    const sigterm = record(terminated, ...area);
    await waitFor('the recording to start', () => staged(terminated).length > 0);
    await sleep(2500);
    sigterm.send_signal(15);
    await exited(sigterm);
    assert((await videoSeconds(terminated)) > 1, 'SIGTERM saves the recording');

    const crashed = `${work}/crashed.mp4`;
    const killed = record(crashed, ...area);
    await waitFor('the recording to start', () => staged(crashed).length > 0);
    await sleep(4000);
    killed.force_exit();
    await exited(killed);
    assert(!exists(crashed) && staged(crashed).length === 1, 'a killed recorder leaves its staging file');
    await exited(record(`${work}/after-crash.mp4`, ...area, '--duration', '1'));
    assert((await videoSeconds(crashed)) > 1, 'the next recorder recovers the interrupted recording');
    assert(staged(crashed).length === 0, 'recovery removes the staging file');
  });
}

async function testFullScreenScrollNeverCapturesItsControls(): Promise<void> {
  const frames = inShell(`
    const ext = capture();
    const open = ext.captureScrollInteractive.bind(ext);
    open().catch(logError);
    return true`);
  assert(frames, 'scroll capture opens the selector');
  await waitFor('the selector', () => inShell('return Boolean(capture().activeOverlay?.root)'));
  inShell(`capture().activeOverlay.finish({ kind: 'region', rect: { x: 0, y: 0, width: 1280, height: 720 } }); return true`);
  await waitFor('the first frame', () => inShell('return (capture().activeScroll?.frameCount ?? 0) >= 1'));
  await waitFor('the intro hint', () => inShell('return capture().activeScroll.hud.visible'));
  await waitFor('the controls to hide', () => inShell('return !capture().activeScroll.hud.visible'));

  // Change the screen so that a second frame is taken once the controls are hidden
  await withClient(async () => {
    await waitFor('more frames', () => inShell('return capture().activeScroll.frameCount >= 3'));
  });
  const sessionDir: string = inShell('return capture().activeScroll.sessionDir');
  assert(sessionDir.startsWith(`${GLib.get_user_cache_dir()}/soleracapture/staging/`), 'frames are staged on disk');
  await sleep(500);
  for (const name of ['frame-0001.png', 'frame-0002.png', 'frame-0003.png']) {
    const pix = GdkPixbuf.Pixbuf.new_from_file(`${sessionDir}/${name}`);
    const pixels = pix.get_pixels();
    let orange = 0;
    for (let y = 0; y < pix.get_height(); y++) {
      for (let x = 0; x < pix.get_width(); x++) {
        const i = y * pix.get_rowstride() + x * pix.get_n_channels();
        if (pixels[i] === 0xf5 && pixels[i + 1] === 0x9e && pixels[i + 2] === 0x0b)
          orange++;
      }
    }
    assert(orange === 0, `${name} has no trace of the controls (${orange} px)`);
  }
  inShell('capture().activeScroll.cancel(); return true');
  await waitFor('the session folder to be removed', () => !exists(sessionDir));
}

async function pressKeys(...names: string[]): Promise<void> {
  for (const pressed of [true, false]) {
    for (const name of pressed ? names : [...names].reverse()) {
      inShell(`helper.keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_${name},
        Clutter.KeyState.${pressed ? 'PRESSED' : 'RELEASED'}); return true`);
      await sleep(60);
    }
  }
}

async function testWindowPickedWhileSelectingARegion(): Promise<void> {
  await withClient(async win => {
    inShell(`helper.region = null; capture().selectRegionInteractive().then(r => (helper.region = r)); return true`);
    await waitFor('the selector', () => inShell('return Boolean(capture().activeOverlay?.root)'));
    await pressKeys('Tab');
    inShell(`const o = capture().activeOverlay;
      o.selectedWindowIdx = o.windows.findIndex(w => w.id === ${win.id}); return true`);
    await pressKeys('Return');
    const region = await waitFor('the region', () => inShell('return helper.region'));
    const got = JSON.stringify(region);
    assert(got === JSON.stringify(win.rect), `the window is used as region: ${got}`);
  });
}

async function testScrollNeedsTheUiProgram(): Promise<void> {
  const before = notifications().length;
  inShell(`const ext = capture();
    ext.hasUiHelper = () => false;
    ext.captureScrollInteractive();
    ext.captureOcrInteractive();
    const opening = ext.openingOverlay;
    delete ext.hasUiHelper;
    helper.opening = opening;
    return true`);
  assert(inShell('return helper.opening') === false, 'no selector opens without soleracapture-ui');
  assert(notifications().length === before, 'the stub notifies nothing');
}

async function testStitchFailureKeepsTheFrames(): Promise<void> {
  const frames = `${work}/frames`;
  GLib.mkdir_with_parents(frames, 0o700);
  surface.writeToPNG(`${frames}/frame-0001.png`);
  GLib.file_set_contents(`${work}/a-file`, 'x');
  const failed = spawn(`${bin}/soleracapture-ui`, '--stitch', frames, '--output', `${work}/a-file/out.png`);
  await exited(failed);
  assert(failed.get_exit_status() === 1, 'a failed stitch is an error');
  assert(exists(`${frames}/frame-0001.png`), 'a failed stitch keeps the frames');
  await waitFor('the stitch error', () =>
    notifications().some(n => n.includes('Could not save the scrolling capture') && n.includes(frames)),
  );

  const saveDir = `${work}/chosen`;
  inShell(`capture().settings.set_string('save-dir', '${saveDir}'); return true`);
  await exited(spawn(`${bin}/soleracapture-ui`, '--stitch', frames, '--timeout', '1'));
  inShell(`capture().settings.reset('save-dir'); return true`);
  assert(listDir(saveDir).length === 1, 'the scrolling capture goes to the chosen folder');
  assert(!exists(frames), 'the frames are removed once saved');
}

async function testEditorAsksBeforeDiscarding(): Promise<void> {
  // A headless session starts in the overview, which would take the keys
  inShell('Main.overview.hide(); return true');
  await waitFor('the overview to hide', () => inShell('return !Main.overview.visible'));
  const saveDir = `${work}/edited`;
  inShell(`capture().settings.set_string('save-dir', '${saveDir}'); return true`);
  const isOpen = () => inShell(`return global.get_window_actors()
    .some(a => a.meta_window.get_title()?.startsWith('SoleraCapture —'))`);
  const open = async () => {
    const temp = `${work}/temp.png`;
    surface.writeToPNG(temp);
    spawn(`${bin}/soleracapture-ui`, '--editor', temp, '--temp');
    await waitFor('the editor', isOpen);
    await sleep(1000);
  };
  const annotate = async () => {
    await pressKeys('b');
    inShell(`const r = global.get_window_actors().map(a => a.meta_window)
        .find(w => w.get_title()?.startsWith('SoleraCapture —')).get_frame_rect();
      helper.pointer.notify_absolute_motion(GLib.get_monotonic_time(), r.x + r.width / 2, r.y + r.height / 2);
      return true`);
    for (const state of ['PRESSED', 'RELEASED']) {
      // The pointer has to arrive first, or the click lands wherever it was
      await sleep(150);
      inShell(`helper.pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY,
        Clutter.ButtonState.${state}); return true`);
    }
    await sleep(150);
  };

  await open();
  await pressKeys('Escape');
  await waitFor('an untouched editor to close', () => !isOpen());

  await open();
  await annotate();
  await pressKeys('Escape');
  await sleep(800);
  assert(isOpen() && exists(`${work}/temp.png`), 'unsaved annotations keep the editor open');
  await pressKeys('Escape');
  await sleep(800);
  assert(isOpen(), 'cancelling goes back to the editor');

  await pressKeys('Control_L', 's');
  await waitFor('the first save', () => exists(saveDir) && listDir(saveDir).length === 1);
  await sleep(1100);
  await annotate();
  await pressKeys('Control_L', 's');
  await sleep(800);
  assert(listDir(saveDir).length === 1, 'saving again updates the same file');
  // Escape dismisses the toast first; let it expire
  await sleep(2500);
  await pressKeys('Escape');
  await waitFor('a saved editor to close', () => !isOpen());

  await open();
  await annotate();
  await pressKeys('Escape');
  await sleep(800);
  await pressKeys('Tab');
  await pressKeys('Return');
  await waitFor('the discarded editor to close', () => !isOpen());
  assert(listDir(saveDir).length === 1 && !exists(`${work}/temp.png`), 'discarding saves nothing');
  inShell(`capture().settings.reset('save-dir'); return true`);
}

async function testShortcutSwitchInPreferences(): Promise<void> {
  const setSwitch = (on: boolean) =>
    inShell(`capture().settings.set_boolean('replace-gnome-keybindings', ${on}); return true`);
  const gnomeShortcut = () =>
    inShell(`return capture().keybindings.gnomeKeybindings.get_strv('show-screenshot-ui').join()`);
  const ownShortcuts = () =>
    inShell(`return ['shortcut-region', 'shortcut-ocr'].map(k => capture().settings.get_strv(k).join()).join('|')`);

  assert(gnomeShortcut() === 'Print' && ownShortcuts() === '|', 'no shortcuts out of the box');
  setSwitch(true);
  assert(gnomeShortcut() === '', "the switch takes over GNOME's shortcuts");
  setSwitch(false);
  assert(gnomeShortcut() === 'Print', "the switch gives GNOME's shortcuts back");

  inShell(`capture().settings.set_strv('shortcut-ocr', ['F9']); capture().openPreferences(); return true`);
  await waitFor('the preferences window', () =>
    inShell(`return global.get_window_actors().some(a => a.meta_window.get_wm_class() === 'org.gnome.Shell.Extensions')`),
  );
  await sleep(1000);
  setSwitch(true);
  await waitFor('the suggested shortcuts', () => ownShortcuts() === 'Print|F9');
  setSwitch(false);
  await waitFor('the suggested shortcuts to go', () => ownShortcuts() === '|F9');
  inShell('global.get_window_actors().forEach(a => a.meta_window.delete(global.get_current_time())); return true');
}

async function testMenuIsHiddenBeforeCapturing(): Promise<void> {
  inShell('capture().indicator.button.menu.open(); return true');
  await sleep(500);
  const visible = inShell(`const { button, boundItems } = capture().indicator;
    const wasVisible = button.menu.actor.visible;
    boundItems.find(b => b.settingKey === 'shortcut-region').item.activate(null);
    return [wasVisible, button.menu.actor.visible]`);
  await waitFor('the region selector', () => inShell('return Boolean(capture().activeOverlay?.root)'));
  inShell('capture().activeOverlay.close(); return true');
  await waitFor('the region selector to close', () => inShell('return capture().activeOverlay === null'));
  assert(visible.join() === 'true,false', `the menu is hidden before the screen is captured: ${visible}`);
}

async function testDisableDropsPendingMenuAction(): Promise<void> {
  inShell(`const ext = capture();
    ext.indicator.boundItems.find(b => b.settingKey === 'shortcut-region').item.activate(null);
    ext.clickHighlighter.spawnRipple(100, 100, 1);
    ext.disable();
    ext.enable();
    return true`);
  await sleep(1000);
  assert(inShell('return capture().activeOverlay === null'), 'a menu action does not outlive disable()');
}

async function testColorPickDuringHover(): Promise<void> {
  // Start on the black panel, so that the first color differs from the wallpaper
  inShell('helper.pointer.notify_absolute_motion(GLib.get_monotonic_time(), 0, 0); return true');
  await sleep(200);
  inShell(`const ext = capture();
    helper.picked = null;
    ext.pickColorInteractive().then(hex => (helper.picked = hex));
    return true`);
  await waitFor('the color picker', () => inShell('return Boolean(capture().activeOverlay?.root)'));
  const initial: string = inShell(`const overlay = capture().activeOverlay;
    const initial = overlay.lastHex;
    overlay.sampleColor(100, 100);
    overlay.commitColorAt(300, 300);
    return initial`);
  const picked = await waitFor('the picked color', () => inShell('return helper.picked'));
  assert(/^#[0-9a-f]{6}$/i.test(picked) && picked !== initial, `a click during a hover read is picked: ${picked}`);
}

async function testDisableAndEnable(): Promise<void> {
  inShell(`Main.extensionManager.disableExtension('soleracapture@soleralinux.org'); return true`);
  await sleep(500);
  inShell(`Main.extensionManager.enableExtension('soleracapture@soleralinux.org'); return true`);
  await waitFor('the service to come back', () => {
    try {
      return Array.isArray(listWindows());
    } catch {
      return false;
    }
  });
}

function testShellLogIsClean(): void {
  const [, bytes] = GLib.file_get_contents(`${work}/shell.log`);
  // One entry per log message, stack trace included
  const errors = new TextDecoder()
    .decode(bytes)
    .split(/\n(?=\S+ ?\(|\(|\*\*|\w[\w ]*-Message)/)
    .filter(entry => entry.includes('CRITICAL') && /soleracapture@|libmutter/.test(entry));
  const provoked = (entry: string) => entry.includes('could not save the capture');
  assert(errors.some(provoked), 'the save error provoked earlier reaches the log');
  const unexpected = errors.filter(entry => !provoked(entry));
  assert(unexpected.length === 0, `unexpected errors in the shell log:\n${unexpected.join('\n')}`);
}

const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 320, 200);
const cr = new Cairo.Context(surface);
cr.setSourceRGBA(0.2, 0.4, 0.6, 1);
cr.paint();
cr.$dispose();
surface.writeToPNG(image);

const loop = new GLib.MainLoop(null, false);
let failure: unknown = null;
(async () => {
  try {
    for (const test of [
      testPinAndThumbnailStayAbove,
      testRecorderBarIsNotRecordable,
      testWindowOnAnotherWorkspace,
      testForeignCaptureNotice,
      testSaveErrorIsNotified,
      testRecordings,
      testFullScreenScrollNeverCapturesItsControls,
      testWindowPickedWhileSelectingARegion,
      testScrollNeedsTheUiProgram,
      testStitchFailureKeepsTheFrames,
      testEditorAsksBeforeDiscarding,
      testShortcutSwitchInPreferences,
      testMenuIsHiddenBeforeCapturing,
      testDisableDropsPendingMenuAction,
      testColorPickDuringHover,
      testDisableAndEnable,
      testShellLogIsClean,
    ]) {
      await test();
      print(`ok ${test.name}`);
    }
  } catch (err) {
    failure = err;
  }
  loop.quit();
})();
loop.run();
if (failure)
  throw failure;
print('ALL SHELL CHECKS PASSED');
