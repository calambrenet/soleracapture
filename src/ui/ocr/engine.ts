import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import { atomicWriteBytes } from '../../shared/core';
import { loadOcrApiKeySecret, storeOcrApiKeySecret } from '../../shared/secrets';

export type OcrBackend = 'tesseract' | 'http';

export interface OcrConfig {
  backend: OcrBackend;
  langs: string;
  apiUrl: string;
  apiKey: string;
  apiModel: string;
  useCache: boolean;
}

export interface OcrWord {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  conf: number;
}

export interface OcrResult {
  text: string;
  words: OcrWord[];
  engine: OcrBackend;
  latencyMs: number;
  cached: boolean;
}

export function getOcrCacheDir(): string {
  return GLib.build_filenamev([GLib.get_user_cache_dir(), 'soleracapture', 'ocr']);
}

export function loadOcrConfig(): OcrConfig {
  const defaults: OcrConfig = {
    backend: 'tesseract',
    langs: 'spa+eng',
    apiUrl: '',
    apiKey: '',
    apiModel: 'gpt-4o-mini',
    useCache: true,
  };

  try {
    const schemaDir = GLib.build_filenamev([
      GLib.get_home_dir(),
      '.local',
      'share',
      'gnome-shell',
      'extensions',
      'soleracapture@soleralinux.org',
      'schemas',
    ]);
    const src = GLib.file_test(schemaDir, GLib.FileTest.IS_DIR)
      ? Gio.SettingsSchemaSource.new_from_directory(schemaDir, Gio.SettingsSchemaSource.get_default(), false)
      : Gio.SettingsSchemaSource.get_default();
    const schema = src?.lookup('org.gnome.shell.extensions.soleracapture', true);
    if (!schema)
      return defaults;

    const settings = new Gio.Settings({ settings_schema: schema });
    const backend = settings.get_string('ocr-backend') === 'http' ? 'http' : 'tesseract';
    let apiKey = loadOcrApiKeySecret() ?? '';
    const legacyKey = (settings.get_string('ocr-api-key') || '').trim();
    if (!apiKey && legacyKey) {
      apiKey = legacyKey;
      // Migrate legacy plaintext dconf key into libsecret keyring
      if (storeOcrApiKeySecret(legacyKey))
        settings.set_string('ocr-api-key', '');
    }
    let useCache = true;
    try {
      useCache = settings.get_boolean('ocr-cache-enabled');
    } catch {}
    return {
      backend,
      langs: settings.get_string('ocr-langs') || defaults.langs,
      apiUrl: settings.get_string('ocr-api-url') || '',
      apiKey,
      apiModel: settings.get_string('ocr-api-model') || defaults.apiModel,
      useCache,
    };
  } catch {
    return defaults;
  }
}

export function parseTesseractTsv(tsv: string): { text: string; words: OcrWord[] } {
  const lines = tsv.split(/\r?\n/);
  const words: OcrWord[] = [];
  const lineGroups = new Map<string, string[]>();

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split('\t');
    if (cols.length < 12)
      continue;
    const text = cols.slice(11).join('\t').trim();
    const conf = Number(cols[10]);
    if (!text || Number.isNaN(conf) || conf < 0)
      continue;

    words.push({
      text,
      x: Number(cols[6]) || 0,
      y: Number(cols[7]) || 0,
      width: Number(cols[8]) || 0,
      height: Number(cols[9]) || 0,
      conf,
    });

    const key = `${cols[1]}:${cols[2]}:${cols[3]}:${cols[4]}`;
    const arr = lineGroups.get(key) ?? [];
    arr.push(text);
    lineGroups.set(key, arr);
  }

  const joined = Array.from(lineGroups.values())
    .map(parts => parts.join(' '))
    .join('\n')
    .trim();

  return { text: joined, words };
}

function findTesseract(): string | null {
  const inPath = GLib.find_program_in_path('tesseract');
  if (inPath)
    return inPath;
  const brewPath = '/home/linuxbrew/.linuxbrew/bin/tesseract';
  if (GLib.file_test(brewPath, GLib.FileTest.IS_EXECUTABLE))
    return brewPath;
  return null;
}

function runTesseract(
  imagePath: string,
  langs: string,
): { text: string; words: OcrWord[]; usedLangs: string } {
  const bin = findTesseract();
  if (!bin)
    throw new Error('Tesseract no está instalado (instala "tesseract" con brew o configura una API OCR en Preferencias)');

  const proc = Gio.Subprocess.new(
    [bin, imagePath, 'stdout', '-l', langs, '--psm', '3', 'tsv'],
    Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
  );
  const [, stdout, stderr] = proc.communicate_utf8(null, null);
  if (!proc.get_successful()) {
    // Fallback to English if requested language pack (e.g. spa) is missing
    if (langs !== 'eng')
      return runTesseract(imagePath, 'eng');
    throw new Error(`Tesseract falló: ${(stderr || '').trim()}`);
  }
  return { ...parseTesseractTsv(stdout || ''), usedLangs: langs };
}

const MAX_OCR_CACHE_ENTRIES = 200;

function buildHttpOcrRequest(imagePath: string, cfg: OcrConfig): { session: any; msg: any } {
  if (!cfg.apiUrl.trim())
    throw new Error('Configura "ocr-api-url" en Preferencias de SoleraCapture para usar OCR por API');

  const [ok, rawBytes] = Gio.File.new_for_path(imagePath).load_contents(null);
  if (!ok)
    throw new Error(`No se pudo leer la imagen: ${imagePath}`);

  const b64 = GLib.base64_encode(rawBytes);
  const session = new Soup.Session({ timeout: 30 });
  const msg = Soup.Message.new('POST', cfg.apiUrl.trim());
  if (cfg.apiKey.trim())
    msg.get_request_headers().append('Authorization', `Bearer ${cfg.apiKey.trim()}`);

  const payload = JSON.stringify({
    model: cfg.apiModel || 'gpt-4o-mini',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Extract all visible text verbatim from this image. Return only the extracted text.' },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${b64}` } },
        ],
      },
    ],
  });

  const enc = new TextEncoder().encode(payload);
  msg.set_request_body_from_bytes('application/json', GLib.Bytes.new(enc));
  return { session, msg };
}

function parseHttpOcrResponse(status: number, body: string): { text: string; words: OcrWord[] } {
  if (status < 200 || status >= 300)
    throw new Error(`API OCR devolvió HTTP ${status}: ${body.slice(0, 180)}`);

  const data = JSON.parse(body);
  // Support both OpenAI-compatible Vision responses and custom { text, words } OCR services
  const text: string =
    typeof data.text === 'string'
      ? data.text
      : String(data.choices?.[0]?.message?.content ?? '').trim();
  const words: OcrWord[] = Array.isArray(data.words) ? data.words : [];
  return { text, words };
}

function runHttpOcr(imagePath: string, cfg: OcrConfig): { text: string; words: OcrWord[] } {
  const { session, msg } = buildHttpOcrRequest(imagePath, cfg);
  const resBytes = session.send_and_read(msg, null);
  return parseHttpOcrResponse(msg.get_status(), new TextDecoder().decode(resBytes.toArray()));
}

function runHttpOcrAsync(imagePath: string, cfg: OcrConfig): Promise<{ text: string; words: OcrWord[] }> {
  return new Promise((resolve, reject) => {
    try {
      const { session, msg } = buildHttpOcrRequest(imagePath, cfg);
      session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null, (_s: any, res: any) => {
        try {
          const resBytes = session.send_and_read_finish(res);
          resolve(parseHttpOcrResponse(msg.get_status(), new TextDecoder().decode(resBytes.toArray())));
        } catch (err) {
          reject(err);
        }
      });
    } catch (err) {
      reject(err);
    }
  });
}

function computeCacheKey(imagePath: string, cfg: OcrConfig): string {
  const [ok, rawBytes] = Gio.File.new_for_path(imagePath).load_contents(null);
  if (!ok)
    throw new Error(`No se pudo leer la imagen: ${imagePath}`);
  const imgHash = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, GLib.Bytes.new(rawBytes));
  const tag = `${cfg.backend}:${cfg.langs}:${cfg.apiUrl}:${cfg.apiModel}:${imgHash}`;
  return GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, tag, -1);
}

function readOcrCache(cachePath: string, startUs: number): OcrResult | null {
  if (!GLib.file_test(cachePath, GLib.FileTest.IS_REGULAR))
    return null;
  try {
    const [ok, cachedBytes] = Gio.File.new_for_path(cachePath).load_contents(null);
    if (!ok)
      return null;
    const parsed = JSON.parse(new TextDecoder().decode(cachedBytes)) as OcrResult;
    return {
      ...parsed,
      cached: true,
      latencyMs: Math.round((GLib.get_monotonic_time() - startUs) / 1000),
    };
  } catch {
    return null;
  }
}

function pruneOcrCache(cacheDir: string): void {
  try {
    const folder = Gio.File.new_for_path(cacheDir);
    if (!folder.query_exists(null))
      return;
    const entries: Array<{ name: string; mtime: number }> = [];
    const en = folder.enumerate_children('standard::name,time::modified', Gio.FileQueryInfoFlags.NONE, null);
    let info: any;
    while ((info = en.next_file(null)) !== null) {
      if (info.get_name().endsWith('.json')) {
        entries.push({
          name: info.get_name(),
          mtime: info.get_modification_date_time?.()?.to_unix() ?? 0,
        });
      }
    }
    en.close(null);
    if (entries.length <= MAX_OCR_CACHE_ENTRIES)
      return;
    entries.sort((a, b) => a.mtime - b.mtime);
    for (let i = 0; i < entries.length - MAX_OCR_CACHE_ENTRIES; i++) {
      try {
        folder.get_child(entries[i].name).delete(null);
      } catch {}
    }
  } catch {}
}

function writeOcrCache(cachePath: string, result: OcrResult): void {
  try {
    atomicWriteBytes(cachePath, new TextEncoder().encode(JSON.stringify(result)));
    pruneOcrCache(getOcrCacheDir());
  } catch {}
}

export function runOcr(imagePath: string, config?: Partial<OcrConfig>): OcrResult {
  const cfg: OcrConfig = { ...loadOcrConfig(), ...config };
  const startUs = GLib.get_monotonic_time();
  const cachePath = GLib.build_filenamev([getOcrCacheDir(), `${computeCacheKey(imagePath, cfg)}.json`]);

  if (cfg.useCache) {
    const cached = readOcrCache(cachePath, startUs);
    if (cached)
      return cached;
  }

  const out =
    cfg.backend === 'http'
      ? { ...runHttpOcr(imagePath, cfg), usedLangs: cfg.langs }
      : runTesseract(imagePath, cfg.langs);
  const result: OcrResult = {
    text: out.text,
    words: out.words,
    engine: cfg.backend,
    latencyMs: Math.round((GLib.get_monotonic_time() - startUs) / 1000),
    cached: false,
  };

  // Never cache a fallback language (e.g. eng) under the originally requested language key (e.g. spa+eng)
  if (cfg.useCache) {
    const actualCachePath =
      out.usedLangs === cfg.langs
        ? cachePath
        : GLib.build_filenamev([
            getOcrCacheDir(),
            `${computeCacheKey(imagePath, { ...cfg, langs: out.usedLangs })}.json`,
          ]);
    writeOcrCache(actualCachePath, result);
  }

  return result;
}

export function selectWordsInRect(
  words: OcrWord[],
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): OcrWord[] {
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  const top = Math.min(y1, y2);
  const bottom = Math.max(y1, y2);

  return words.filter(w => {
    const wx2 = w.x + w.width;
    const wy2 = w.y + w.height;
    return w.x <= right && wx2 >= left && w.y <= bottom && wy2 >= top;
  });
}

export function formatSelectedWords(words: OcrWord[]): string {
  if (words.length === 0)
    return '';
  const sorted = [...words].sort((a, b) =>
    Math.abs(a.y - b.y) > Math.max(a.height, b.height) * 0.5 ? a.y - b.y : a.x - b.x,
  );
  const lines: string[][] = [];
  let curLine: OcrWord[] = [];
  for (const w of sorted) {
    const prev = curLine[curLine.length - 1];
    if (prev && Math.abs(w.y - prev.y) > Math.max(w.height, prev.height) * 0.6) {
      lines.push(curLine.map(item => item.text));
      curLine = [w];
    } else {
      curLine.push(w);
    }
  }
  if (curLine.length > 0)
    lines.push(curLine.map(item => item.text));
  return lines.map(l => l.join(' ')).join('\n');
}

export function runOcrAsync(imagePath: string, config?: Partial<OcrConfig>): Promise<OcrResult> {
  const cfg: OcrConfig = { ...loadOcrConfig(), ...config };
  const startUs = GLib.get_monotonic_time();
  const cachePath = GLib.build_filenamev([getOcrCacheDir(), `${computeCacheKey(imagePath, cfg)}.json`]);

  if (cfg.useCache) {
    const cached = readOcrCache(cachePath, startUs);
    if (cached)
      return Promise.resolve(cached);
  }

  const finish = (out: { text: string; words: OcrWord[] }, usedLangs: string): OcrResult => {
    const result: OcrResult = {
      text: out.text,
      words: out.words,
      engine: cfg.backend,
      latencyMs: Math.round((GLib.get_monotonic_time() - startUs) / 1000),
      cached: false,
    };
    if (cfg.useCache) {
      const actualCachePath =
        usedLangs === cfg.langs
          ? cachePath
          : GLib.build_filenamev([
              getOcrCacheDir(),
              `${computeCacheKey(imagePath, { ...cfg, langs: usedLangs })}.json`,
            ]);
      writeOcrCache(actualCachePath, result);
    }
    return result;
  };

  if (cfg.backend === 'http')
    return runHttpOcrAsync(imagePath, cfg).then(out => finish(out, cfg.langs));

  const execTesseractAsync = (langs: string): Promise<OcrResult> =>
    new Promise((resolve, reject) => {
      const bin = findTesseract();
      if (!bin) {
        reject(new Error('Tesseract no está instalado (instala "tesseract" o configura API HTTP)'));
        return;
      }
      const proc = Gio.Subprocess.new(
        [bin, imagePath, 'stdout', '-l', langs, '--psm', '3', 'tsv'],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
      );
      proc.communicate_utf8_async(null, null, (_p: any, res: any) => {
        try {
          const [, stdout, stderr] = proc.communicate_utf8_finish(res);
          if (!proc.get_successful()) {
            if (langs !== 'eng') {
              execTesseractAsync('eng').then(resolve, reject);
              return;
            }
            reject(new Error(`Tesseract falló: ${(stderr || '').trim()}`));
            return;
          }
          resolve(finish(parseTesseractTsv(stdout || ''), langs));
        } catch (err) {
          reject(err);
        }
      });
    });

  return execTesseractAsync(cfg.langs);
}

export function getOcrCacheStats(): { dir: string; count: number; totalBytes: number } {
  const dir = getOcrCacheDir();
  const folder = Gio.File.new_for_path(dir);
  if (!folder.query_exists(null))
    return { dir, count: 0, totalBytes: 0 };

  let count = 0;
  let totalBytes = 0;
  const enumerator = folder.enumerate_children('standard::name,standard::size', Gio.FileQueryInfoFlags.NONE, null);
  let info: any;
  while ((info = enumerator.next_file(null)) !== null) {
    if (info.get_name().endsWith('.json')) {
      count++;
      totalBytes += info.get_size();
    }
  }
  enumerator.close(null);
  return { dir, count, totalBytes };
}

export function clearOcrCache(): number {
  const dir = getOcrCacheDir();
  const folder = Gio.File.new_for_path(dir);
  if (!folder.query_exists(null))
    return 0;

  let removed = 0;
  const enumerator = folder.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
  let info: any;
  while ((info = enumerator.next_file(null)) !== null) {
    if (info.get_name().endsWith('.json')) {
      folder.get_child(info.get_name()).delete(null);
      removed++;
    }
  }
  enumerator.close(null);
  return removed;
}
