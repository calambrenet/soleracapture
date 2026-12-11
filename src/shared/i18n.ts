import * as Gettext from 'gettext';
import GLib from 'gi://GLib';

export type Lang = 'es' | 'en';

const GETTEXT_DOMAIN = 'soleracapture';

const STRINGS: Record<string, { es: string; en: string }> = {
  'capture.region': { es: 'Capturar región', en: 'Capture region' },
  'capture.window': { es: 'Capturar ventana / ocluidas', en: 'Capture window / occluded' },
  'capture.screen': { es: 'Capturar pantalla completa', en: 'Capture full screen' },
  'capture.scroll': { es: 'Captura con scroll', en: 'Scrolling capture' },
  'capture.record': { es: 'Grabar pantalla / vídeo', en: 'Record screen / video' },
  'capture.ocr': { es: 'Extraer texto OCR', en: 'Extract text OCR' },
  'capture.color': { es: 'Selector de color', en: 'Color picker' },
  'menu.openDir': { es: 'Abrir carpeta de capturas', en: 'Open screenshots folder' },
  'menu.prefs': { es: 'Preferencias…', en: 'Preferences…' },
  'action.open': { es: 'Abrir', en: 'Open' },
  'record.stop': { es: 'Detener y guardar grabación', en: 'Stop and save recording' },
  'record.pause': { es: 'Pausar grabación', en: 'Pause recording' },
  'record.resume': { es: 'Reanudar grabación', en: 'Resume recording' },
  'record.cancel': { es: 'Cancelar y descartar grabación', en: 'Cancel and discard recording' },
};

export function detectLang(): Lang {
  try {
    const langs: string[] = GLib.get_language_names();
    for (const l of langs) {
      if (l.startsWith('es'))
        return 'es';
      if (l.startsWith('en'))
        return 'en';
    }
  } catch {}
  return 'es';
}

export function t(key: keyof typeof STRINGS, lang?: Lang): string {
  const entry = STRINGS[key];
  if (!entry)
    return String(key);

  // Use gettext catalog when installed and no explicit test language override is passed
  if (!lang) {
    try {
      const translated = Gettext.dgettext(GETTEXT_DOMAIN, entry.en);
      if (translated && translated !== entry.en)
        return translated;
    } catch {}
  }

  return entry[lang ?? detectLang()];
}

export function formatMenuLabel(base: string, accelLabel: string): string {
  return accelLabel ? `${base} (${accelLabel})` : base;
}
