import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gst from 'gi://Gst?version=1.0';
import { getStagingDir, RecordFormat, Rect } from '../../shared/core';
import { _, fmt } from '../../shared/i18n';
import {
  getAnimationStagingName,
  getFileSize,
  getStagingMkvPath,
  hasFfmpeg,
  remuxMkvToMp4,
  runSubprocessAsync,
} from './finalize';

export type { RecordFormat };

export interface MicDevice {
  name: string;
  label: string;
}

export interface RecordOptions {
  target: { kind: 'area'; rect: Rect } | { kind: 'window'; windowId: number };
  format: RecordFormat;
  fps: number;
  includeCursor: boolean;
  desktopAudio: boolean;
  micAudio: boolean;
  micDevice?: string;
  outputPath: string;
  onExternalStop?: () => void;
  onStatus?: (message: string) => void;
}

export function listMicrophones(): MicDevice[] {
  const pactl = GLib.find_program_in_path('pactl');
  if (!pactl)
    return [];
  try {
    const proc = Gio.Subprocess.new(
      [pactl, '-f', 'json', 'list', 'sources'],
      Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
    );
    const [, stdout] = proc.communicate_utf8(null, null);
    if (!proc.get_successful() || !stdout)
      return [];
    const raw = JSON.parse(stdout) as Array<{ name?: string; description?: string }>;
    return raw
      .filter(s => s.name && !s.name.endsWith('.monitor'))
      .map(s => ({
        name: s.name!,
        label: (s.description || s.name!).trim(),
      }));
  } catch {
    return [];
  }
}

const ANIMATED_FORMATS = new Set<RecordFormat>(['gif', 'webp', 'apng']);

export function isAnimatedFormat(fmt: RecordFormat): boolean {
  return ANIMATED_FORMATS.has(fmt);
}

export function buildGstPipeline(
  nodeId: number,
  opts: Pick<RecordOptions, 'format' | 'fps' | 'desktopAudio' | 'micAudio'>,
  hasElement: (name: string) => boolean = name => Boolean(Gst.ElementFactory.find(name)),
  ffmpegAvailable: boolean = hasFfmpeg(),
): string {
  const isAnim = isAnimatedFormat(opts.format);
  const fps = Math.max(5, Math.min(60, Math.round(opts.fps || 30)));
  const safeNodeId = Math.max(0, Math.floor(Number(nodeId) || 0));
  const useWebm = opts.format === 'webm';

  let vEnc = '';
  let pixelFmt = 'I420';
  let mux = '';
  let aEnc = '';

  if (useWebm) {
    vEnc = hasElement('vp9enc')
      ? 'vp9enc deadline=1 cpu-used=6 target-bitrate=4000000'
      : 'vp8enc deadline=1 target-bitrate=4000000';
    pixelFmt = 'I420';
    mux = 'webmmux name=mux';
    aEnc = 'opusenc ! opusparse';
  } else {
    if (hasElement('vah264enc')) {
      vEnc = 'vah264enc bitrate=6000 ! h264parse';
      pixelFmt = 'NV12';
    } else if (hasElement('nvh264enc')) {
      vEnc = 'nvh264enc bitrate=6000 ! h264parse';
      pixelFmt = 'NV12';
    } else if (hasElement('x264enc')) {
      vEnc = 'x264enc tune=zerolatency speed-preset=veryfast bitrate=6000 ! video/x-h264,profile=high ! h264parse';
      pixelFmt = 'I420';
    } else {
      vEnc = 'openh264enc bitrate=6000000 ! h264parse';
      pixelFmt = 'I420';
    }
    // Record MP4 via crash-safe MKV on disk + fast ffmpeg remux when ffmpeg is available;
    // otherwise use fragmented MP4 so recording never relies on /tmp RAM faststart buffers.
    const useMkvStaging = opts.format === 'mkv' || isAnim || (opts.format === 'mp4' && ffmpegAvailable);
    mux = useMkvStaging
      ? 'matroskamux name=mux'
      : 'mp4mux name=mux fragment-duration=1000';
    aEnc = hasElement('avenc_aac') ? 'avenc_aac ! aacparse' : 'opusenc ! opusparse';
  }

  // User-supplied file paths and mic device names are set via GObject properties, never interpolated into parse_launch.
  // Stepped even width/height caps prevent x264enc/NV12 crashes on odd RecordWindow/fractional-scale dimensions.
  // Bounded leaky video queue prevents unbounded RAM growth if the encoder falls behind.
  const parts: string[] = [
    `pipewiresrc path=${safeNodeId} name=videosrc do-timestamp=true keepalive-time=1000 resend-last=true`,
    '! videorate name=vrate ! videoscale ! videoconvert',
    `! video/x-raw,format=${pixelFmt},width=[16,16384,2],height=[16,16384,2],framerate=${fps}/1`,
    '! queue max-size-buffers=30 max-size-time=0 max-size-bytes=0 leaky=downstream',
    `! ${vEnc} ! mux.`,
    `${mux} ! filesink name=sink`,
  ];

  // Animated image formats (GIF/WebP/APNG) don't carry audio
  if (!isAnim && (opts.desktopAudio || opts.micAudio)) {
    const audioSources: string[] = [];
    if (opts.desktopAudio)
      audioSources.push('pulsesrc name=desktopsrc device="@DEFAULT_MONITOR@" ! audioconvert ! audioresample ! queue max-size-buffers=200 max-size-time=0 max-size-bytes=0');
    if (opts.micAudio)
      audioSources.push('pulsesrc name=micsrc ! audioconvert ! audioresample ! queue max-size-buffers=200 max-size-time=0 max-size-bytes=0');

    if (audioSources.length === 1) {
      parts.push(`${audioSources[0]} ! ${aEnc} ! mux.`);
    } else {
      parts.push(`audiomixer name=amix ! audioconvert ! ${aEnc} ! mux.`);
      for (const src of audioSources)
        parts.push(`${src} ! amix.`);
    }
  }

  return parts.join(' ');
}

async function transcodeAnimationAsync(
  inputMkv: string,
  outputPath: string,
  format: RecordFormat,
  fps: number,
): Promise<void> {
  const ffmpeg = GLib.find_program_in_path('ffmpeg');
  if (!ffmpeg)
    throw new Error(_('ffmpeg is required to export GIF / WebP / APNG'));

  const safeFps = Math.max(5, Math.min(30, Math.round(Number.isFinite(fps) && fps > 0 ? fps : 30)));
  let args: string[];
  if (format === 'gif') {
    args = [
      ffmpeg,
      '-nostdin',
      '-y',
      '-i',
      inputMkv,
      '-vf',
      `fps=${safeFps},split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse=dither=bayer`,
      '-f',
      'gif',
      outputPath,
    ];
  } else if (format === 'webp') {
    args = [
      ffmpeg,
      '-nostdin',
      '-y',
      '-i',
      inputMkv,
      '-vf',
      `fps=${safeFps}`,
      '-vcodec',
      'libwebp',
      '-lossless',
      '0',
      '-compression_level',
      '4',
      '-q:v',
      '75',
      '-loop',
      '0',
      '-f',
      'webp',
      outputPath,
    ];
  } else {
    args = [
      ffmpeg,
      '-nostdin',
      '-y',
      '-i',
      inputMkv,
      '-vf',
      `fps=${safeFps}`,
      '-f',
      'apng',
      '-plays',
      '0',
      outputPath,
    ];
  }

  const { ok, stderr } = await runSubprocessAsync(args);
  if (!ok)
    throw new Error(
      fmt(_('ffmpeg could not export {format} (original kept at {path}): {details}'), {
        format: format.toUpperCase(),
        path: inputMkv,
        details: stderr.slice(-200),
      }),
    );
}

const START_TIMEOUT_MS = 10_000;
const EOS_TIMEOUT_MS = 15_000;

// Losing an input ends the recording, but whatever was muxed so far is still good
const INPUT_ELEMENTS = new Set(['videosrc', 'desktopsrc', 'micsrc']);

type EosOutcome = 'eos' | 'error' | 'timeout';

export class ScreenRecorder {
  private sessionPath: string | null = null;
  private streamSubId = 0;
  private closedSubId = 0;
  private busWatchId = 0;
  private pipeline: any = null;
  private stagingMkvPath: string | null = null;
  private stagingKind: 'anim' | 'mp4-remux' | null = null;
  private paused = false;
  private stopped = false;
  private busGotEos = false;
  private busError = '';
  private busErrorSource = '';
  private sessionClosedByMutter = false;
  private externalStopScheduled = false;
  private startTimeoutId = 0;
  private eosWaiter: ((outcome: EosOutcome) => void) | null = null;

  constructor(private opts: RecordOptions) {
    Gst.init(null);
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      // Without this, a PipeWire that never answers would leave the UI waiting forever
      this.startTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, START_TIMEOUT_MS, () => {
        this.startTimeoutId = 0;
        this.closeSession();
        reject(new Error(_('PipeWire did not start the screen stream in time')));
        return GLib.SOURCE_REMOVE;
      });
      try {
        const bus = Gio.DBus.session;
        const sessRes = bus.call_sync(
          'org.gnome.Mutter.ScreenCast',
          '/org/gnome/Mutter/ScreenCast',
          'org.gnome.Mutter.ScreenCast',
          'CreateSession',
          new GLib.Variant('(a{sv})', [{}]),
          new GLib.VariantType('(o)'),
          Gio.DBusCallFlags.NONE,
          5000,
          null,
        );
        this.sessionPath = sessRes.deepUnpack()[0] as string;

        const cursorMode = new GLib.Variant('u', this.opts.includeCursor ? 1 : 0);
        let streamRes: any;
        if (this.opts.target.kind === 'window') {
          streamRes = bus.call_sync(
            'org.gnome.Mutter.ScreenCast',
            this.sessionPath,
            'org.gnome.Mutter.ScreenCast.Session',
            'RecordWindow',
            new GLib.Variant('(a{sv})', [{
              'window-id': new GLib.Variant('t', this.opts.target.windowId),
              'cursor-mode': cursorMode,
            }]),
            new GLib.VariantType('(o)'),
            Gio.DBusCallFlags.NONE,
            5000,
            null,
          );
        } else {
          const r = this.opts.target.rect;
          const evenW = Math.max(16, Math.round(r.width) & ~1);
          const evenH = Math.max(16, Math.round(r.height) & ~1);
          streamRes = bus.call_sync(
            'org.gnome.Mutter.ScreenCast',
            this.sessionPath,
            'org.gnome.Mutter.ScreenCast.Session',
            'RecordArea',
            new GLib.Variant('(iiiia{sv})', [
              Math.round(r.x),
              Math.round(r.y),
              evenW,
              evenH,
              { 'cursor-mode': cursorMode },
            ]),
            new GLib.VariantType('(o)'),
            Gio.DBusCallFlags.NONE,
            5000,
            null,
          );
        }

        const streamPath = streamRes.deepUnpack()[0] as string;
        const outFile = Gio.File.new_for_path(this.opts.outputPath);
        const parent = outFile.get_parent();
        if (parent && !parent.query_exists(null))
          parent.make_directory_with_parents(null);

        this.streamSubId = bus.signal_subscribe(
          'org.gnome.Mutter.ScreenCast',
          'org.gnome.Mutter.ScreenCast.Stream',
          'PipeWireStreamAdded',
          streamPath,
          null,
          Gio.DBusSignalFlags.NONE,
          (_conn: any, _sender: any, _obj: any, _iface: any, _sig: any, params: any) => {
            const nodeId = params.deepUnpack()[0] as number;
            if (this.streamSubId) {
              bus.signal_unsubscribe(this.streamSubId);
              this.streamSubId = 0;
            }
            this.clearStartTimeout();
            try {
              this.launchPipeline(nodeId);
              resolve();
            } catch (err) {
              this.closeSession();
              reject(err);
            }
          },
        );

        this.closedSubId = bus.signal_subscribe(
          'org.gnome.Mutter.ScreenCast',
          'org.gnome.Mutter.ScreenCast.Session',
          'Closed',
          this.sessionPath,
          null,
          Gio.DBusSignalFlags.NONE,
          () => {
            this.sessionPath = null;
            this.sessionClosedByMutter = true;
            this.scheduleExternalStop();
          },
        );

        bus.call_sync(
          'org.gnome.Mutter.ScreenCast',
          this.sessionPath,
          'org.gnome.Mutter.ScreenCast.Session',
          'Start',
          null,
          null,
          Gio.DBusCallFlags.NONE,
          5000,
          null,
        );
      } catch (err) {
        this.closeSession();
        reject(err);
      }
    });
  }

  togglePause(): boolean {
    if (!this.pipeline || this.stopped)
      return this.paused;
    this.paused = !this.paused;
    this.pipeline.set_state(this.paused ? Gst.State.PAUSED : Gst.State.PLAYING);
    return this.paused;
  }

  async stop(discard = false): Promise<string> {
    if (this.stopped)
      return '';
    this.stopped = true;
    this.clearStartTimeout();

    // Stopped before the first frame: there is nothing to save
    if (!this.pipeline) {
      this.closeSession();
      return '';
    }

    let outcome: EosOutcome = this.busGotEos ? 'eos' : 'error';
    if (!discard && !this.busGotEos && !this.isFatalError())
      outcome = await this.flushPipeline();

    this.removeBusWatch();
    this.pipeline.set_state(Gst.State.NULL);
    this.pipeline = null;
    this.closeSession();

    const writtenPath = this.stagingMkvPath || this.opts.outputPath;
    if (discard) {
      this.deleteQuietly(writtenPath);
      return '';
    }

    const writtenSize = getFileSize(writtenPath);
    if (writtenSize === 0) {
      this.deleteQuietly(writtenPath);
      throw new Error(
        this.busError ||
          (outcome === 'timeout'
            ? _('Timed out while finishing the recording (no data written)')
            : _('The recording produced an empty file')),
      );
    }
    if (this.isFatalError()) {
      throw new Error(
        fmt(_('{error} (partial file kept at {path})'), { error: this.busError, path: writtenPath }),
      );
    }

    if (this.stagingKind === 'mp4-remux') {
      this.opts.onStatus?.(_('Finishing MP4…'));
      await remuxMkvToMp4(writtenPath, this.opts.outputPath);
    } else if (this.stagingKind === 'anim') {
      this.opts.onStatus?.(fmt(_('Converting to {format}…'), { format: this.opts.format.toUpperCase() }));
      await transcodeAnimationAsync(writtenPath, this.opts.outputPath, this.opts.format, this.opts.fps);
      if (getFileSize(this.opts.outputPath) === 0)
        throw new Error(fmt(_('The exported file is empty (original kept at {path})'), { path: writtenPath }));
      this.deleteQuietly(writtenPath);
    }

    return this.opts.outputPath;
  }

  /**
   * GNOME's own stop button makes pipewiresrc fail, and that error can arrive before or
   * after the ScreenCast "Closed" signal. Either way only encoder, muxer and disk errors
   * mean the file cannot be finished.
   */
  private isFatalError(): boolean {
    if (!this.busError || INPUT_ELEMENTS.has(this.busErrorSource))
      return false;
    return !this.sessionClosedByMutter || this.busErrorSource === 'mux' || this.busErrorSource === 'sink';
  }

  /** Sends EOS and waits for the muxer to flush without blocking the main loop. */
  private flushPipeline(): Promise<EosOutcome> {
    return new Promise(resolve => {
      let timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, EOS_TIMEOUT_MS, () => {
        timeoutId = 0;
        this.eosWaiter = null;
        resolve('timeout');
        return GLib.SOURCE_REMOVE;
      });
      this.eosWaiter = outcome => {
        if (timeoutId)
          GLib.source_remove(timeoutId);
        this.eosWaiter = null;
        resolve(outcome);
      };

      if (this.paused) {
        this.paused = false;
        this.pipeline.set_state(Gst.State.PLAYING);
      }

      const dead = new Set<string>();
      if (this.sessionClosedByMutter)
        dead.add('videosrc');
      if (INPUT_ELEMENTS.has(this.busErrorSource))
        dead.add(this.busErrorSource);

      if (dead.size > 0) {
        // Dead sources stop forwarding EOS. Detach them and inject EOS downstream plus into live inputs.
        for (const name of INPUT_ELEMENTS) {
          const el = this.pipeline.get_by_name(name);
          if (!el)
            continue;
          if (dead.has(name)) {
            const peer = el.get_static_pad('src').get_peer();
            el.set_locked_state(true);
            el.set_state(Gst.State.NULL);
            peer?.send_event(Gst.Event.new_eos());
          } else {
            el.send_event(Gst.Event.new_eos());
          }
        }
      } else {
        this.pipeline.send_event(Gst.Event.new_eos());
      }
    });
  }

  private scheduleExternalStop(): void {
    if (this.stopped || this.externalStopScheduled)
      return;
    this.externalStopScheduled = true;
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
      if (!this.stopped)
        this.opts.onExternalStop?.();
      return GLib.SOURCE_REMOVE;
    });
  }

  private removeBusWatch(): void {
    if (this.busWatchId) {
      GLib.source_remove(this.busWatchId);
      this.busWatchId = 0;
    }
  }

  private launchPipeline(nodeId: number): void {
    const isAnim = isAnimatedFormat(this.opts.format);
    const ffmpegAvailable = hasFfmpeg();
    let gstTarget = this.opts.outputPath;
    if (isAnim) {
      this.stagingKind = 'anim';
      gstTarget = this.stagingMkvPath = GLib.build_filenamev([getStagingDir(), getAnimationStagingName()]);
    } else if (this.opts.format === 'mp4' && ffmpegAvailable) {
      // Stage crash-safe MKV right next to the destination MP4 on disk (never in /tmp RAM)
      this.stagingKind = 'mp4-remux';
      gstTarget = this.stagingMkvPath = getStagingMkvPath(this.opts.outputPath);
    } else {
      this.stagingKind = null;
      this.stagingMkvPath = null;
    }

    const desc = buildGstPipeline(nodeId, this.opts, undefined, ffmpegAvailable);
    this.pipeline = Gst.parse_launch(desc);
    this.pipeline.get_by_name('sink').set_property('location', gstTarget);
    const micSrc = this.pipeline.get_by_name('micsrc');
    if (micSrc)
      micSrc.set_property('device', this.opts.micDevice || '@DEFAULT_SOURCE@');

    this.busWatchId = this.pipeline.get_bus().add_watch(GLib.PRIORITY_DEFAULT, (_bus: any, msg: any) => {
      this.handleBusMessage(msg);
      return GLib.SOURCE_CONTINUE;
    });

    this.pipeline.set_state(Gst.State.PLAYING);
  }

  private handleBusMessage(msg: any): void {
    if (msg.type === Gst.MessageType.EOS) {
      this.busGotEos = true;
      if (this.eosWaiter)
        this.eosWaiter('eos');
      else
        this.scheduleExternalStop();
      return;
    }
    if (msg.type !== Gst.MessageType.ERROR)
      return;

    const [err] = msg.parse_error();
    const source = msg.src?.get_name() || '';
    // Keep the first error, since the ones that follow are fallout, unless a worse one shows up
    if (!this.busError || (!this.isFatalError() && !INPUT_ELEMENTS.has(source))) {
      this.busError = err.message || _('GStreamer pipeline error');
      this.busErrorSource = source;
    }
    if (this.eosWaiter) {
      if (this.isFatalError())
        this.eosWaiter('error');
    } else {
      this.scheduleExternalStop();
    }
  }

  private clearStartTimeout(): void {
    if (this.startTimeoutId) {
      GLib.source_remove(this.startTimeoutId);
      this.startTimeoutId = 0;
    }
  }

  private closeSession(): void {
    this.clearStartTimeout();
    if (this.streamSubId) {
      Gio.DBus.session.signal_unsubscribe(this.streamSubId);
      this.streamSubId = 0;
    }
    if (this.closedSubId) {
      Gio.DBus.session.signal_unsubscribe(this.closedSubId);
      this.closedSubId = 0;
    }
    if (this.sessionPath) {
      try {
        Gio.DBus.session.call_sync(
          'org.gnome.Mutter.ScreenCast',
          this.sessionPath,
          'org.gnome.Mutter.ScreenCast.Session',
          'Stop',
          null,
          null,
          Gio.DBusCallFlags.NONE,
          2000,
          null,
        );
      } catch {}
      this.sessionPath = null;
    }
  }

  private deleteQuietly(path: string | null): void {
    if (!path)
      return;
    try {
      Gio.File.new_for_path(path).delete(null);
    } catch {}
  }
}
