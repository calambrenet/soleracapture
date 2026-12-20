import Secret from 'gi://Secret?version=1';

const OCR_KEY_SCHEMA = new Secret.Schema(
  'org.soleralinux.Capture.OcrApiKey',
  Secret.SchemaFlags.NONE,
  {
    service: Secret.SchemaAttributeType.STRING,
  },
);

const OCR_KEY_ATTRS = { service: 'ocr-api-key' };

function loadOcrApiKeySecret(): string | null {
  try {
    const val = Secret.password_lookup_sync(OCR_KEY_SCHEMA, OCR_KEY_ATTRS, null);
    return typeof val === 'string' ? val : null;
  } catch {
    return null;
  }
}

export function storeOcrApiKeySecret(apiKey: string): boolean {
  try {
    const clean = apiKey.trim();
    if (!clean) {
      Secret.password_clear_sync(OCR_KEY_SCHEMA, OCR_KEY_ATTRS, null);
      return true;
    }
    return Boolean(
      Secret.password_store_sync(
        OCR_KEY_SCHEMA,
        OCR_KEY_ATTRS,
        Secret.COLLECTION_DEFAULT,
        'SoleraCapture OCR API Key',
        clean,
        null,
      ),
    );
  } catch {
    return false;
  }
}

/** Reads the key from the keyring, migrating the plaintext one older versions kept in dconf. */
export function loadOcrApiKey(
  settings: Pick<GioSettingsLike, 'get_string' | 'set_string'>,
  loadSecret: () => string | null = loadOcrApiKeySecret,
  storeSecret: (apiKey: string) => boolean = storeOcrApiKeySecret,
): string {
  const stored = loadSecret();
  if (stored)
    return stored;
  const legacyKey = settings.get_string('ocr-api-key').trim();
  if (legacyKey && storeSecret(legacyKey))
    settings.set_string('ocr-api-key', '');
  return legacyKey;
}
