import GLib from 'gi://GLib';

export type Lang = 'es' | 'en';

const STRINGS: Record<string, { es: string; en: string }> = {
  'capture.region': { es: 'Capturar región (Print)', en: 'Capture region (Print)' },
  'capture.window': { es: 'Capturar ventana / ocluidas (Alt+Print)', en: 'Capture window / occluded (Alt+Print)' },
  'capture.screen': { es: 'Capturar pantalla completa (Shift+Print)', en: 'Capture full screen (Shift+Print)' },
  'capture.scroll': { es: 'Captura con scroll (Ctrl+Shift+Print)', en: 'Scrolling capture (Ctrl+Shift+Print)' },
  'capture.record': { es: 'Grabar pantalla / vídeo (Ctrl+Shift+Alt+R)', en: 'Record screen / video (Ctrl+Shift+Alt+R)' },
  'capture.ocr': { es: 'Extraer texto OCR (Super+Shift+O)', en: 'Extract text OCR (Super+Shift+O)' },
  'capture.color': { es: 'Selector de color (Super+Shift+C)', en: 'Color picker (Super+Shift+C)' },
  'menu.openDir': { es: 'Abrir carpeta de capturas', en: 'Open screenshots folder' },
  'menu.prefs': { es: 'Preferencias…', en: 'Preferences…' },
  'action.open': { es: 'Abrir', en: 'Open' },
  'record.stop': { es: 'Detener y guardar grabación (Ctrl+Shift+Alt+R)', en: 'Stop and save recording (Ctrl+Shift+Alt+R)' },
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

export function t(key: keyof typeof STRINGS, lang: Lang = detectLang()): string {
  const entry = STRINGS[key];
  return entry ? entry[lang] : String(key);
}
