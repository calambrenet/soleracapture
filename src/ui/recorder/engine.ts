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
  hdrTonemap?: boolean;
  outputPath: string;
  durationSec: number;
  onExternalStop?: () => void;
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
  opts: Pick<RecordOptions, 'format' | 'fps' | 'desktopAudio' | 'micAudio' | 'hdrTonemap'>,
  hasElement: (name: string) => boolean = name => Boolean(Gst.ElementFactory.find(name)),
): string {
  const isAnim = isAnimatedFormat(opts.format);
  const fps = Math.max(5, Math.min(60, Math.round(opts.fps || 30)));
  const safeNodeId = Math.max(0, Math.floor(Number(nodeId) || 0));
  const useWebm = opts.format === 'webm';

  let vEnc = '';
  let mux = '';
  let aEnc = '';

  if (useWebm) {
    vEnc = hasElement('vp9enc')
      ? 'vp9enc deadline=1 cpu-used=6 target-bitrate=4000000'
      : 'vp8enc deadline=1 target-bitrate=4000000';
    mux = 'webmmux name=mux';
    aEnc = 'opusenc ! opusparse';
  } else {
    if (hasElement('vah264enc'))
      vEnc = 'vah264enc bitrate=6000 ! h264parse';
    else if (hasElement('nvh264enc'))
      vEnc = 'nvh264enc bitrate=6000 ! h264parse';
    else if (hasElement('x264enc'))
      vEnc = 'x264enc tune=zerolatency speed-preset=veryfast bitrate=6000 ! video/x-h264,profile=high ! h264parse';
    else
      vEnc = 'openh264enc bitrate=6000000 ! h264parse';
    mux = opts.format === 'mkv' || isAnim ? 'matroskamux name=mux' : 'mp4mux name=mux faststart=true';
    aEnc = hasElement('avenc_aac') ? 'avenc_aac ! aacparse' : 'opusenc ! opusparse';
  }

  const colorCaps = opts.hdrTonemap ? ',colorimetry=bt709' : '';
  // User-supplied file paths and mic device names are set via GObject properties, never interpolated into parse_launch
  const parts: string[] = [
    `pipewiresrc path=${safeNodeId} name=videosrc do-timestamp=true keepalive-time=1000 resend-last=true`,
    '! videorate name=vrate ! videoconvert',
    `! video/x-raw,format=I420${colorCaps},framerate=${fps}/1 ! queue max-size-buffers=0 max-size-time=0 max-size-bytes=0`,
    `! ${vEnc} ! mux.`,
    `${mux} ! filesink name=sink`,
  ];

  // Animated image formats (GIF/WebP/APNG) don't carry audio
  if (!isAnim && (opts.desktopAudio || opts.micAudio)) {
    const audioSources: string[] = [];
    if (opts.desktopAudio)
      audioSources.push('pulsesrc name=desktopsrc device="@DEFAULT_MONITOR@" ! audioconvert ! audioresample ! queue max-size-buffers=0 max-size-time=0 max-size-bytes=0');
    if (opts.micAudio)
      audioSources.push('pulsesrc name=micsrc ! audioconvert ! audioresample ! queue max-size-buffers=0 max-size-time=0 max-size-bytes=0');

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

function transcodeAnimation(inputMkv: string, outputPath: string, format: RecordFormat, fps: number): void {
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

  const proc = Gio.Subprocess.new(args, Gio.SubprocessFlags.STDERR_PIPE);
  const [, , stderr] = proc.communicate_utf8(null, null);
  if (!proc.get_successful())
    throw new Error(`ffmpeg falló al exportar ${format}: ${(stderr || '').slice(-200)}`);
}

export class ScreenRecorder {
  private sessionPath: string | null = null;
  private streamSubId = 0;
  private closedSubId = 0;
  private busWatchId = 0;
  private pipeline: any = null;
  private tempMkvPath: string | null = null;
  private paused = false;
  private stopped = false;
  private busGotEos = false;
  private externallyClosed = false;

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
          // H.264/I420 encoders require even width and height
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
            this.handleExternalStop();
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

  stop(discard = false): Promise<string> {
    if (this.stopped)
      return Promise.resolve('');
    this.stopped = true;
    this.removeBusWatch();

    return new Promise((resolve, reject) => {
      let gstError = '';
      if (this.pipeline) {
        if (!discard && !this.busGotEos) {
          if (this.paused) {
            this.paused = false;
            this.pipeline.set_state(Gst.State.PLAYING);
          }

          if (this.externallyClosed) {
            // When Mutter kills the ScreenCast session externally, pipewiresrc errors out with
            // EPIPE and stops forwarding EOS downstream, leaving mp4mux faststart at 0 bytes.
            // Detach the dead video source and inject EOS directly into videorate + live audio sources.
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
          // Wait for muxer to finish EOS and flush MP4 faststart / MKV headers cleanly
          const deadlineUs = GLib.get_monotonic_time() + 6_000_000;
          while (bus && GLib.get_monotonic_time() < deadlineUs) {
            const remNs = Math.max(1, (deadlineUs - GLib.get_monotonic_time()) * 1000);
            const msg = bus.timed_pop_filtered(remNs, Gst.MessageType.EOS | Gst.MessageType.ERROR);
            if (!msg)
              break;
            if (msg.type === Gst.MessageType.EOS)
              break;
            if (msg.type === Gst.MessageType.ERROR) {
              const srcName = msg.src?.get_name?.() || '';
              // Ignore expected PipeWire disconnect errors while flushing EOS on external stop
              if (this.externallyClosed && srcName !== 'mux' && srcName !== 'sink')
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

      if (discard) {
        this.deleteQuietly(this.tempMkvPath || this.opts.outputPath);
        resolve('');
        return;
      }

      if (gstError) {
        this.deleteQuietly(this.tempMkvPath || this.opts.outputPath);
        reject(new Error(gstError));
        return;
      }

      try {
        if (this.tempMkvPath) {
          transcodeAnimation(
            this.tempMkvPath,
            this.opts.outputPath,
            this.opts.format,
            this.opts.fps,
          );
          this.deleteQuietly(this.tempMkvPath);
          this.tempMkvPath = null;
        }
        resolve(this.opts.outputPath);
      } catch (err) {
        this.deleteQuietly(this.tempMkvPath);
        reject(err);
      }
    });
  }

  private handleExternalStop(): void {
    if (this.stopped || this.externallyClosed)
      return;
    this.externallyClosed = true;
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
    const gstTarget = isAnim
      ? (this.tempMkvPath = createShmTempPath('soleracapture-rec').replace(/\.png$/, '.mkv'))
      : this.opts.outputPath;

    const desc = buildGstPipeline(nodeId, this.opts);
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
          this.handleExternalStop();
          return GLib.SOURCE_REMOVE;
        }
        if (msg.type === Gst.MessageType.ERROR) {
          this.busWatchId = 0;
          this.handleExternalStop();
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
