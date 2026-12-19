// Drives the real encoder/muxer/ffmpeg path with a synthetic video source instead of PipeWire
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gst from 'gi://Gst?version=1.0';
import { RecordFormat, ScreenRecorder } from '../src/ui/recorder/engine';
import {
  getAnimationStagingName,
  getFileSize,
  getStagingMkvPath,
  parseStagingMkvPath,
  recoverInterruptedAnimations,
  recoverInterruptedRecordings,
  remuxMkvToMp4,
} from '../src/ui/recorder/finalize';

Gst.init(null);
const dir = GLib.dir_make_tmp('sc-recorder-XXXXXX');
GLib.setenv('XDG_CACHE_HOME', `${dir}/cache`, true);

function assertEq(actual: unknown, expected: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b)
    throw new Error(`FAIL [${label}]: got ${a}, expected ${b}`);
}

const sleep = (ms: number) =>
  new Promise<void>(resolve => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve();
      return GLib.SOURCE_REMOVE;
    });
  });

function listDir(path: string): string[] {
  const names: string[] = [];
  const en = Gio.File.new_for_path(path).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
  let info: any;
  while ((info = en.next_file(null)) !== null)
    names.push(info.get_name());
  return names.sort();
}

const realParseLaunch = Gst.parse_launch;
let sourceCaps = '';
(Gst as any).parse_launch = (desc: string) => {
  const fake = `videotestsrc name=videosrc is-live=true ! capsfilter name=testcaps caps=${sourceCaps}`;
  const replaced = desc
    .replace(/pipewiresrc.*?resend-last=true/, fake)
    .replace(/pulsesrc name=desktopsrc device="@DEFAULT_MONITOR@"/, 'audiotestsrc name=desktopsrc is-live=true');
  return realParseLaunch(replaced);
};

interface Session {
  recorder: any;
  pipeline: any;
  externalStop: Promise<void>;
}

function record(
  fileName: string,
  format: RecordFormat,
  caps = 'video/x-raw,width=640,height=480',
  desktopAudio = false,
): Session {
  sourceCaps = caps;
  let notifyStop = () => {};
  const externalStop = new Promise<void>(resolve => (notifyStop = resolve));
  const recorder: any = new ScreenRecorder({
    target: { kind: 'window', windowId: 1 },
    format,
    fps: 30,
    includeCursor: true,
    desktopAudio,
    micAudio: false,
    outputPath: `${dir}/${fileName}`,
    onExternalStop: notifyStop,
  });
  recorder.launchPipeline(1);
  return { recorder, pipeline: recorder.pipeline, externalStop };
}

function probe(path: string): { format: string; width: number; height: number; seconds: number } {
  const proc = Gio.Subprocess.new(
    ['ffprobe', '-v', 'error', '-show_entries', 'format=format_name,duration:stream=width,height', '-of', 'json', path],
    Gio.SubprocessFlags.STDOUT_PIPE,
  );
  const info = JSON.parse(proc.communicate_utf8(null, null)[1]);
  return {
    format: info.format.format_name,
    width: info.streams[0].width,
    height: info.streams[0].height,
    seconds: Number(info.format.duration),
  };
}

function postError(pipeline: any, elementName: string): void {
  const element = pipeline.get_by_name(elementName);
  const error = new GLib.Error(Gst.ResourceError as any, Gst.ResourceError.FAILED, `${elementName} broke`);
  element.post_message(Gst.Message.new_error(element, error, 'test'));
}

async function rejection(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error('FAIL: expected a rejection');
}

async function testOddSizeMp4KeepsMainLoopRunning(): Promise<void> {
  const { recorder } = record('odd.mp4', 'mp4', 'video/x-raw,width=641,height=481');
  await sleep(1200);
  let ticks = 0;
  const ticker = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5, () => {
    ticks++;
    return GLib.SOURCE_CONTINUE;
  });
  const path = await recorder.stop(false);
  GLib.source_remove(ticker);
  const info = probe(path);
  assertEq([info.width % 2, info.height % 2], [0, 0], 'odd source is encoded with even size');
  assertEq(info.seconds > 0.5, true, 'mp4 has content');
  assertEq(ticks > 0, true, 'stop() does not block the main loop');
}

async function testOutputWithoutExtension(): Promise<void> {
  const { recorder } = record('noext', 'mp4');
  await sleep(800);
  const path = await recorder.stop(false);
  assertEq(path, `${dir}/noext`, 'path without extension is respected');
  assertEq(probe(path).format.includes('mp4'), true, 'output without extension is still an mp4');

  const gif = record('noextgif', 'gif');
  await sleep(800);
  assertEq(probe(await gif.recorder.stop(false)).format, 'gif', 'gif output without extension');
}

async function testSourceErrorBeforeClosedIsSaved(): Promise<void> {
  const { recorder, pipeline, externalStop } = record('lost.mp4', 'mp4');
  await sleep(1000);
  postError(pipeline, 'videosrc');
  await externalStop;
  const info = probe(await recorder.stop(false));
  assertEq(info.seconds > 0.4, true, 'recording is kept when the video source fails');
}

async function testAudioErrorFlushesWithoutTimeout(): Promise<void> {
  const { recorder, pipeline, externalStop } = record('lost-audio.mp4', 'mp4', undefined, true);
  await sleep(1000);
  const audio = pipeline.get_by_name('desktopsrc');
  // Simulate a dead audio device that stops pushing buffers and will not forward EOS
  audio.set_locked_state(true);
  audio.set_state(Gst.State.READY);
  postError(pipeline, 'desktopsrc');
  await externalStop;
  const t0 = GLib.get_monotonic_time();
  const info = probe(await recorder.stop(false));
  const elapsedMs = (GLib.get_monotonic_time() - t0) / 1000;
  assertEq(info.seconds > 0.4, true, 'recording is kept when an audio source fails');
  assertEq(elapsedMs < 5000, true, `audio error flushes promptly instead of timing out (${Math.round(elapsedMs)}ms)`);
}

async function testMuxErrorIsReportedAndKept(): Promise<void> {
  const { recorder, pipeline, externalStop } = record('disk.mp4', 'mp4');
  await sleep(800);
  // The source failing first must not hide the error that does damage the file
  postError(pipeline, 'videosrc');
  postError(pipeline, 'sink');
  await externalStop;
  await sleep(50);
  const message = await rejection(recorder.stop(false));
  const partial = getStagingMkvPath(`${dir}/disk.mp4`);
  assertEq(message.includes('sink broke') && message.includes(partial), true, `mux error is reported: ${message}`);
  assertEq(getFileSize(partial) > 0, true, 'partial file survives a fatal error');
  Gio.File.new_for_path(partial).delete(null);
}

async function testPausedAndDiscard(): Promise<void> {
  const paused = record('paused.mp4', 'mp4');
  await sleep(800);
  paused.recorder.togglePause();
  await sleep(200);
  assertEq(probe(await paused.recorder.stop(false)).seconds > 0.3, true, 'stopping while paused saves the file');

  const discarded = record('discarded.mp4', 'mp4');
  await sleep(500);
  assertEq(await discarded.recorder.stop(true), '', 'discard returns no path');
  assertEq(listDir(dir).filter(n => n.startsWith('discarded')), [], 'discard leaves nothing behind');
}

async function testRecovery(): Promise<void> {
  const recDir = `${dir}/recover`;
  GLib.mkdir_with_parents(recDir, 0o700);

  // A killed process never finalizes its MKV: copy the file while it is still being written
  const live = record('recover/live.mp4', 'mp4');
  await sleep(2500);
  Gio.File.new_for_path(getStagingMkvPath(`${recDir}/live.mp4`)).copy(
    Gio.File.new_for_path(getStagingMkvPath(`${recDir}/crashed.mp4`, 111)),
    Gio.FileCopyFlags.NONE,
    null,
    null,
  );
  await live.recorder.stop(true);

  const ownPid = new Gio.Credentials().get_unix_pid();
  const sameTargetLive = getStagingMkvPath(`${recDir}/crashed.mp4`, ownPid);
  GLib.file_set_contents(sameTargetLive, 'live recording in same process');
  GLib.file_set_contents(getStagingMkvPath(`${recDir}/garbage.mp4`, 222), 'not a video');
  GLib.file_set_contents(getStagingMkvPath(`${recDir}/empty.mp4`, 333), '');
  GLib.file_set_contents(getStagingMkvPath(`${recDir}/running.mp4`, 444), 'still recording');
  GLib.file_set_contents(`${recDir}/crashed.mp4.111.part.mp4`, 'half a remux');

  const recovered = await recoverInterruptedRecordings(recDir, pid => pid === 444 || pid === ownPid);
  assertEq(
    recovered.sort((a, b) => a.path.localeCompare(b.path)),
    [
      { path: `${recDir}/crashed.mp4`, remuxed: true },
      { path: `${recDir}/garbage.mkv`, remuxed: false },
    ],
    'recovery result',
  );
  assertEq(probe(`${recDir}/crashed.mp4`).seconds > 0.3, true, 'recovered mp4 is playable');
  assertEq(
    new TextDecoder().decode(GLib.file_get_contents(sameTargetLive)[1]),
    'live recording in same process',
    'recovery does not collide with a live recording to the same output path',
  );
  assertEq(
    listDir(recDir),
    ['crashed.mp4', GLib.path_get_basename(sameTargetLive), 'garbage.mkv', 'running.mp4.444.part.mkv'].sort(),
    'recovery leaves only results and live recordings',
  );
  assertEq(await recoverInterruptedRecordings(`${dir}/missing`), [], 'recovery ignores a missing folder');
}

async function testFailedRemuxKeepsExistingOutput(): Promise<void> {
  GLib.file_set_contents(`${dir}/old.mp4`, 'previous');
  const staged = getStagingMkvPath(`${dir}/old.mp4`);
  GLib.file_set_contents(staged, 'not a video');
  await rejection(remuxMkvToMp4(staged, `${dir}/old.mp4`));
  assertEq(getFileSize(`${dir}/old.mp4`), 8, 'a failed remux does not touch the destination');
  assertEq(getFileSize(staged) > 0, true, 'a failed remux keeps the source');
}

async function testInterruptedAnimations(): Promise<void> {
  const staging = `${dir}/staging`;
  const target = `${dir}/videos`;
  GLib.mkdir_with_parents(staging, 0o700);
  const startMs = new Date(2026, 0, 2, 3, 4, 5).getTime();
  GLib.file_set_contents(`${staging}/${getAnimationStagingName(startMs, 111)}`, 'footage');
  GLib.file_set_contents(`${staging}/recording-${startMs}.mkv`, 'older version');
  GLib.file_set_contents(`${staging}/${getAnimationStagingName(startMs, 333)}`, '');
  GLib.file_set_contents(`${staging}/${getAnimationStagingName(startMs, 444)}`, 'still recording');

  const recovered = recoverInterruptedAnimations(staging, target, pid => pid === 444);
  assertEq(recovered.length, 2, 'two animations are recovered');
  assertEq(
    listDir(target),
    ['SoleraRecord_2026-01-02_03-04-05.mkv', 'SoleraRecord_2026-01-02_03-04-05_1.mkv'],
    'interrupted animations end up where the user can see them',
  );
  assertEq(listDir(staging), [getAnimationStagingName(startMs, 444)], 'the live one stays');
}

assertEq(parseStagingMkvPath('/v/a.1.mp4.77.part.mkv'), { outputPath: '/v/a.1.mp4', pid: 77 }, 'staging name round trip');
assertEq(
  parseStagingMkvPath('/v/a.1.mp4.77.recover.part.mkv'),
  { outputPath: '/v/a.1.mp4', pid: 77 },
  'recovery staging name round trip',
);
assertEq(parseStagingMkvPath('/v/a.mkv'), null, 'ordinary MKV files are not staging files');

const loop = new GLib.MainLoop(null, false);
let failure: unknown = null;
(async () => {
  try {
    for (const test of [
      testOddSizeMp4KeepsMainLoopRunning,
      testOutputWithoutExtension,
      testSourceErrorBeforeClosedIsSaved,
      testAudioErrorFlushesWithoutTimeout,
      testMuxErrorIsReportedAndKept,
      testPausedAndDiscard,
      testRecovery,
      testFailedRemuxKeepsExistingOutput,
      testInterruptedAnimations,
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
Gio.Subprocess.new(['rm', '-r', '--', dir], Gio.SubprocessFlags.NONE).wait(null);
if (failure)
  throw failure;
print('ALL RECORDER CHECKS PASSED');
