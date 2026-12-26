const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** Hex SHA-256 of the UTF-8 text. */
export async function sha256Hex(text: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

export type NewKey = {
  /** Give this to its holder once. Never store it. */
  secret: string;
  /** The marker and eight characters, safe to show in a list. */
  prefix: string;
  /** What to store. */
  hash: string;
};

/** A new private key that starts with the app's marker, such as "shf_". Go: session.Generate. */
export async function generateKey(marker = ""): Promise<NewKey> {
  const secret = marker + hex(crypto.getRandomValues(new Uint8Array(32)));
  return { secret, prefix: secret.slice(0, marker.length + 8), hash: await sha256Hex(secret) };
}

/** Whether a secret is the one behind a stored hash, in constant time. Go: session.EqualHash. */
export async function matchesKey(storedHash: string, secret: string): Promise<boolean> {
  const got = await sha256Hex(secret);
  if (storedHash.length !== got.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ storedHash.charCodeAt(i);
  return diff === 0;
}
