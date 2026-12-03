// AES-256-GCM encryption for provider credentials at rest. Server-only.
// TELEMATICS_ENC_KEY = base64 of 32 random bytes (e.g. `openssl rand -base64 32`).
// Fails closed: with no key configured, credentials are never stored.

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

async function key(): Promise<CryptoKey> {
  const raw = process.env["TELEMATICS_ENC_KEY"];
  if (!raw) throw new Error("TELEMATICS_ENC_KEY is not configured on the server.");
  // Accept base64 of 32 bytes; otherwise derive a 32-byte key from the secret with SHA-256.
  let bytes: Uint8Array | null = null;
  try {
    const b = b64ToBytes(raw);
    if (b.length === 32) bytes = b;
  } catch {
    bytes = null;
  }
  if (!bytes) {
    if (raw.length < 32) throw new Error("TELEMATICS_ENC_KEY is too short.");
    bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw)));
  }
  return crypto.subtle.importKey("raw", bytes as BufferSource, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function encryptSecret(plain: Record<string, string>): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(plain));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(), data),
  );
  return `v1.${bytesToB64(iv)}.${bytesToB64(ct)}`;
}

export async function decryptSecret(blob: string): Promise<Record<string, string>> {
  const [v, iv, ct] = blob.split(".");
  if (v !== "v1" || !iv || !ct) throw new Error("Unrecognised credential format.");
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64ToBytes(iv) as BufferSource },
    await key(),
    b64ToBytes(ct) as BufferSource,
  );
  return JSON.parse(new TextDecoder().decode(pt)) as Record<string, string>;
}
