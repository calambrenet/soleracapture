import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gst from 'gi://Gst?version=1.0';
import { createShmTempPath, Rect } from '../../shared/core';

export type RecordFormat = 'mp4' | 'webm' | 'mkv' | 'gif' | 'webp' | 'apng';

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
  durationSec: number;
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

export function hasFfmpeg(): boolean {
  return Boolean(GLib.find_program_in_path('ffmpeg'));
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

function runSubprocessAsync(args: string[]): Promise<{ ok: boolean; stderr: string }> {
  return new Promise((resolve, reject) => {
    try {
      const proc = Gio.Subprocess.new(args, Gio.SubprocessFlags.STDERR_PIPE);
      proc.communicate_utf8_async(null, null, (_p: any, res: any) => {
        try {
          const [, , stderr] = proc.communicate_utf8_finish(res);
          resolve({ ok: proc.get_successful(), stderr: stderr || '' });
        } catch (err) {
          reject(err);
        }
      });
    } catch (err) {
      reject(err);
    }
  });
}

async function remuxMkvToMp4Async(inputMkv: string, outputPath: string): Promise<void> {
  const ffmpeg = GLib.find_program_in_path('ffmpeg');
  if (!ffmpeg)
    throw new Error('Se requiere ffmpeg para finalizar el archivo MP4');

  const { ok, stderr } = await runSubprocessAsync([
    ffmpeg,
    '-y',
    '-i',
    inputMkv,
    '-c',
    'copy',
    '-movflags',
    '+faststart',
    outputPath,
  ]);
  if (!ok)
    throw new Error(`ffmpeg falló al remuxear MP4 (original conservado en ${inputMkv}): ${stderr.slice(-200)}`);
}

async function transcodeAnimationAsync(
  inputMkv: string,
  outputPath: string,
  format: RecordFormat,
  fps: number,
): Promise<void> {
  const ffmpeg = GLib.find_program_in_path('ffmpeg');
  if (!ffmpeg)
    throw new Error('Se requiere ffmpeg para exportar GIF / WebP / APNG');

  const safeFps = Math.max(5, Math.min(30, fps));
  let args: string[];
  if (format === 'gif') {
    args = [
      ffmpeg,
      '-y',
      '-i',
      inputMkv,
      '-vf',
      `fps=${safeFps},split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse=dither=bayer`,
      outputPath,
    ];
  } else if (format === 'webp') {
    args = [
      ffmpeg,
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
      outputPath,
    ];
  } else {
    args = [
      ffmpeg,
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
    throw new Error(`ffmpeg falló al exportar ${format} (original conservado en ${inputMkv}): ${stderr.slice(-200)}`);
}

function getFileSize(path: string | null): number {
  if (!path)
    return 0;
  try {
    const file = Gio.File.new_for_path(path);
    if (!file.query_exists(null))
      return 0;
    const info = file.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null);
    return info.get_size();
  } catch {
    return 0;
  }
}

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

  constructor(private opts: RecordOptions) {
    Gst.init(null);
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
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
    this.removeBusWatch();

    const ignoreBusError =
      this.sessionClosedByMutter && this.busErrorSource !== 'mux' && this.busErrorSource !== 'sink';
    let gstError = ignoreBusError ? '' : this.busError;
    let eosReached = this.busGotEos;

    if (this.pipeline) {
      if (!discard && !eosReached && !gstError) {
        if (this.paused) {
          this.paused = false;
          this.pipeline.set_state(Gst.State.PLAYING);
        }

        if (this.sessionClosedByMutter) {
          // When Mutter kills the ScreenCast session externally, pipewiresrc errors out with
          // EPIPE and stops forwarding EOS downstream. Detach videosrc and inject EOS directly
          // into videorate + active audio sources so the muxer flushes cleanly.
          const vsrc = this.pipeline.get_by_name('videosrc');
          if (vsrc) {
            vsrc.set_locked_state(true);
            vsrc.set_state(Gst.State.NULL);
          }
          const vrateSink = this.pipeline.get_by_name('vrate')?.get_static_pad('sink');
          if (vrateSink)
            vrateSink.send_event(Gst.Event.new_eos());
          else
            this.pipeline.send_event(Gst.Event.new_eos());
          this.pipeline.get_by_name('desktopsrc')?.send_event(Gst.Event.new_eos());
          this.pipeline.get_by_name('micsrc')?.send_event(Gst.Event.new_eos());
        } else {
          this.pipeline.send_event(Gst.Event.new_eos());
        }

        const bus = this.pipeline.get_bus();
        const deadlineUs = GLib.get_monotonic_time() + 10_000_000;
        while (bus && GLib.get_monotonic_time() < deadlineUs) {
          const remNs = Math.max(1, (deadlineUs - GLib.get_monotonic_time()) * 1000);
          const msg = bus.timed_pop_filtered(remNs, Gst.MessageType.EOS | Gst.MessageType.ERROR);
          if (!msg)
            break;
          if (msg.type === Gst.MessageType.EOS) {
            eosReached = true;
            break;
          }
          if (msg.type === Gst.MessageType.ERROR) {
            const srcName = msg.src?.get_name?.() || '';
            if (this.sessionClosedByMutter && srcName !== 'mux' && srcName !== 'sink')
              continue;
            const [err] = msg.parse_error();
            gstError = err?.message || 'Error en pipeline GStreamer';
            break;
          }
        }
      }
      this.pipeline.set_state(Gst.State.NULL);
      this.pipeline = null;
    }

    this.closeSession();

    const writtenPath = this.stagingMkvPath || this.opts.outputPath;
    if (discard) {
      this.deleteQuietly(writtenPath);
      this.stagingMkvPath = null;
      return '';
    }

    const writtenSize = getFileSize(writtenPath);
    if (gstError) {
      // Never delete a non-empty recording on error; only remove empty 0-byte stubs
      if (writtenSize === 0)
        this.deleteQuietly(writtenPath);
      throw new Error(
        writtenSize > 0
          ? `${gstError} (archivo parcial conservado en ${writtenPath})`
          : gstError,
      );
    }

    if (writtenSize === 0) {
      this.deleteQuietly(writtenPath);
      throw new Error(
        eosReached
          ? 'La grabación generó un archivo vacío'
          : 'Tiempo de espera agotado al finalizar la grabación (sin datos escritos)',
      );
    }

    if (this.stagingMkvPath && this.stagingKind === 'mp4-remux') {
      this.opts.onStatus?.('Finalizando MP4…');
      await remuxMkvToMp4Async(this.stagingMkvPath, this.opts.outputPath);
      if (getFileSize(this.opts.outputPath) > 0) {
        this.deleteQuietly(this.stagingMkvPath);
        this.stagingMkvPath = null;
      } else {
        throw new Error(`El MP4 resultante quedó vacío (MKV conservado en ${this.stagingMkvPath})`);
      }
    } else if (this.stagingMkvPath && this.stagingKind === 'anim') {
      this.opts.onStatus?.(`Convirtiendo a ${this.opts.format.toUpperCase()}…`);
      await transcodeAnimationAsync(
        this.stagingMkvPath,
        this.opts.outputPath,
        this.opts.format,
        this.opts.fps,
      );
      if (getFileSize(this.opts.outputPath) > 0) {
        this.deleteQuietly(this.stagingMkvPath);
        this.stagingMkvPath = null;
      } else {
        throw new Error(`La exportación quedó vacía (original conservado en ${this.stagingMkvPath})`);
      }
    }

    return this.opts.outputPath;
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
      gstTarget = this.stagingMkvPath = createShmTempPath('soleracapture-rec').replace(/\.png$/, '.mkv');
    } else if (this.opts.format === 'mp4' && ffmpegAvailable) {
      // Stage crash-safe MKV right next to the destination MP4 on disk (never in /tmp RAM)
      this.stagingKind = 'mp4-remux';
      gstTarget = this.stagingMkvPath = `${this.opts.outputPath}.part.mkv`;
    } else {
      this.stagingKind = null;
      this.stagingMkvPath = null;
    }

    const desc = buildGstPipeline(nodeId, this.opts, undefined, ffmpegAvailable);
    this.pipeline = Gst.parse_launch(desc);
    this.pipeline.get_by_name('sink')?.set_property('location', gstTarget);
    const micSrc = this.pipeline.get_by_name('micsrc');
    if (micSrc)
      micSrc.set_property('device', this.opts.micDevice || '@DEFAULT_SOURCE@');

    const bus = this.pipeline.get_bus();
    if (bus) {
      this.busWatchId = bus.add_watch(GLib.PRIORITY_DEFAULT, (_b: any, msg: any) => {
        if (msg.type === Gst.MessageType.EOS) {
          this.busGotEos = true;
          this.busWatchId = 0;
          this.scheduleExternalStop();
          return GLib.SOURCE_REMOVE;
        }
        if (msg.type === Gst.MessageType.ERROR) {
          const srcName = msg.src?.get_name?.() || '';
          const [err] = msg.parse_error();
          this.busError = err?.message || 'Error en pipeline GStreamer';
          this.busErrorSource = srcName;
          this.busWatchId = 0;
          this.scheduleExternalStop();
          return GLib.SOURCE_REMOVE;
        }
        return GLib.SOURCE_CONTINUE;
      });
    }

    this.pipeline.set_state(Gst.State.PLAYING);
  }

  private closeSession(): void {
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
