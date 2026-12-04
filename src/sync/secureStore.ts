import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { SecureStorage } from '@aparajita/capacitor-secure-storage';

// Ablage für Zugangsdaten und Sitzungen. Nativ in der sicheren Ablage des
// Systems (iOS Keychain, Android verschlüsselte SharedPreferences). Im Browser
// gibt es keine geschützte Ablage: Capacitor Preferences schreibt Klartext in
// den localStorage, den jedes Skript der Seite lesen kann. Token und Sitzungen
// bleiben dort deshalb nur im Speicher der Seite; nach einem Neuladen sind sie
// neu einzugeben. Wird von der GitHub-Konfiguration und der Sitzung des
// Dienstes gemeinsam benutzt.

const useSecureStore = Capacitor.isNativePlatform();

// Fallback im Browser: nur Speicher, nichts liegt persistent im Gerät.
const memory = new Map<string, string>();

export async function readStored(key: string): Promise<string | null> {
  if (useSecureStore) {
    // Keine iCloud-Schlüsselbund-Synchronisierung: Der Wert bleibt auf dem Gerät.
    await SecureStorage.setSynchronize(false).catch(() => undefined);
    const value = await SecureStorage.get(key).catch(() => null);
    return typeof value === 'string' ? value : null;
  }
  return memory.get(key) ?? null;
}

export async function writeStored(key: string, value: string): Promise<void> {
  if (useSecureStore) await SecureStorage.set(key, value);
  else memory.set(key, value);
}

export async function removeStored(key: string): Promise<void> {
  if (useSecureStore) await SecureStorage.remove(key);
  else memory.delete(key);
}

// Bis 1.7.0 lag der Browser-Fallback im Klartext in Capacitor Preferences, also
// im localStorage. Entfernt einen dort verbliebenen Wert, ohne ihn zu
// übernehmen. Nativ gab es diese Ablage nie, dort passiert nichts.
export async function dropLegacyBrowserCopy(key: string): Promise<void> {
  if (!useSecureStore) await Preferences.remove({ key });
}
