import crypto from "node:crypto";

/** The one way text is hashed: SHA-256 of its UTF-8 bytes, as lower-case hex. */
export function sha256(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}
