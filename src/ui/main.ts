import * as system from 'system';
import { runEditorApp } from './editor/editorWindow';
import { runPinApp } from './pin';
import { runThumbnailApp } from './thumbnail';

const USAGE = `Uso: soleracapture-ui <modo> <imagen.png> [opciones]
  --thumbnail <ruta>    Muestra la miniatura flotante post-captura
  --editor <ruta>       Abre el editor de anotaciones y marcas de agua
  --pin <ruta>          Fija la imagen como ventana flotante siempre encima
  --timeout <seg>       Segundos antes de ocultar la miniatura (defecto: 6)
  --temp                Elimina la imagen temporal al cerrar`;

function main(): number {
  let mode: 'thumbnail' | 'editor' | 'pin' | 'help' = 'help';
  let imagePath = '';
  let timeoutSec = 6;
  let isTemp = false;

  for (let i = 0; i < ARGV.length; i++) {
    const arg = ARGV[i];
    if (arg === '--thumbnail') {
      mode = 'thumbnail';
      imagePath = ARGV[++i] || '';
    } else if (arg === '--editor') {
      mode = 'editor';
      imagePath = ARGV[++i] || '';
    } else if (arg === '--pin') {
      mode = 'pin';
      imagePath = ARGV[++i] || '';
    } else if (arg === '--timeout') {
      timeoutSec = Math.max(0, Number(ARGV[++i] || 6));
    } else if (arg === '--temp') {
      isTemp = true;
    } else if (arg === '-h' || arg === '--help') {
      mode = 'help';
    }
  }

  if (mode === 'help' || !imagePath) {
    print(USAGE);
    return mode === 'help' ? 0 : 1;
  }

  if (mode === 'thumbnail')
    return runThumbnailApp({ imagePath, timeoutSec, isTemp });
  if (mode === 'editor')
    return runEditorApp({ imagePath, isTemp });

  return runPinApp({ imagePath, isTemp });
}

try {
  system.exit(main());
} catch (err) {
  printerr(`soleracapture-ui: ${err instanceof Error ? err.message : String(err)}`);
  system.exit(1);
}
