const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";

/** Random id with a readable prefix, e.g. prd_k3m9x2... */
export function newId(prefix: string, length = 16): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let out = "";
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return `${prefix}_${out}`;
}

/** QR tokens are short (fit a small QR) and unguessable enough to stop casual enumeration. */
export const newQrToken = () => newId("q", 10).slice(2);

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
