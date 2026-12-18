// Upload security — the one gate every uploaded file passes through
// (avatar, transaction attachment, receipt photo, statement file).
// Rules, in order:
//   1. Size limit enforced before decoding, again after.
//   2. Real type sniffed from the file's own bytes (magic numbers) —
//      the filename, extension and client-sent MIME type are never
//      trusted and never decide anything.
//   3. Images are decoded and re-saved as fresh images at the same
//      dimensions (JPEG/WebP quality 92, PNG lossless), so EXIF,
//      embedded extras and anything appended after the image are
//      gone. A file that sniffs as an image but cannot be decoded
//      is rejected, not stored.
//   4. Storage keys are random and unguessable; the original name
//      is display text only and never touches a path.
//   5. Only the sniffed type is stored/served, so an upload can
//      never be served as HTML or code. Blobs also live outside
//      the app code and are served sandboxed by the platform.
// PDFs cannot be re-encoded here, so they are verified as real
// PDFs (header + EOF marker) and stored only as application/pdf.
// There is no malware scanner in this runtime (no ClamAV), so none
// is pretended: the checks above are the guard, not a scanner.

export interface UploadIn {
  name: string;
  mimeType: string;
  dataBase64: string;
}

export interface CleanUpload {
  bytes: Uint8Array;
  /** Canonical type from the bytes themselves, never the client. */
  mimeType: string;
  /** File extension matching mimeType, for the random storage key. */
  extension: string;
}

/** Per-path size limits (bytes of the decoded file). */
export const UPLOAD_LIMITS = {
  attachment: 10 * 1024 * 1024,
  avatar: 5 * 1024 * 1024,
  intakeImage: 10 * 1024 * 1024,
  statement: 15 * 1024 * 1024,
} as const;

/** Base64 length cap that covers maxBytes — for request schemas. */
export const base64Cap = (maxBytes: number): number =>
  Math.ceil(maxBytes / 3) * 4 + 4;

const MB = 1024 * 1024;
const sizeLabel = (maxBytes: number) => `${Math.round(maxBytes / MB)} MB`;

// Decompression-bomb guard (12000px / 60MP) lives with the decoder
// in privileged.ts sanitizeImage.

type Sniffed = "jpeg" | "png" | "webp" | "gif" | "pdf";

const MIME: Record<Sniffed, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  pdf: "application/pdf",
};
const EXTENSION: Record<Sniffed, string> = {
  jpeg: "jpg", png: "png", webp: "webp", gif: "gif", pdf: "pdf",
};

const startsWith = (bytes: Uint8Array, magic: number[], at = 0) =>
  magic.every((byte, i) => bytes[at + i] === byte);
const asciiAt = (bytes: Uint8Array, at: number, text: string) =>
  [...text].every((char, i) => bytes[at + i] === char.charCodeAt(0));

/** Real type from magic bytes; null = not an allowed file at all. */
function sniff(bytes: Uint8Array): Sniffed | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "png";
  }
  if (asciiAt(bytes, 0, "RIFF") && asciiAt(bytes, 8, "WEBP")) return "webp";
  if (asciiAt(bytes, 0, "GIF87a") || asciiAt(bytes, 0, "GIF89a")) return "gif";
  // PDF header may sit after a short junk prefix per the spec, but
  // a real PDF also ends with %%EOF — both must be present.
  const head = bytes.subarray(0, 1024);
  const tail = bytes.subarray(Math.max(0, bytes.length - 2048));
  const has = (part: Uint8Array, text: string) =>
    new TextDecoder("latin1").decode(part).includes(text);
  if (has(head, "%PDF-") && has(tail, "%%EOF")) return "pdf";
  return null;
}

/** Strict base64 → bytes, with the size limit checked first. */
function decode(upload: UploadIn, maxBytes: number, label: string): Uint8Array {
  const tooBig = new Error(
    `${label} is too large — the limit is ${sizeLabel(maxBytes)}.`,
  );
  if (upload.dataBase64.length > base64Cap(maxBytes)) throw tooBig;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(upload.dataBase64)) {
    throw new Error(`${label} could not be read — try uploading it again.`);
  }
  let binary: string;
  try {
    binary = atob(upload.dataBase64);
  } catch {
    throw new Error(`${label} could not be read — try uploading it again.`);
  }
  if (binary.length > maxBytes) throw tooBig;
  if (binary.length === 0) {
    throw new Error(`${label} is empty — pick a different file.`);
  }
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Random, unguessable storage key — never derived from the name. */
export function randomUploadKey(prefix: string, extension: string): string {
  const random = Array.from(crypto.getRandomValues(new Uint8Array(16)))
    .map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${prefix}/${random}.${extension}`;
}

/* ------------------------------------------------------------------ */
/* Image re-encode (fix 4). Decoding needs the host (Bun.Image in     */
/* privileged.ts sanitizeImage), so actions inject it as a            */
/* ReEncoder. Without one (unit tests), fall back to stripping        */
/* metadata and appended payloads rather than storing raw.            */
/* ------------------------------------------------------------------ */

export type ImageKind = Exclude<Sniffed, "pdf">;
export type ReEncoder = (
  bytes: Uint8Array, kind: ImageKind, label: string,
) => Promise<CleanUpload>;

/** Base64 → bytes for already-validated payloads (host replies). */
export function decodeBase64(dataBase64: string): Uint8Array {
  return Uint8Array.from(atob(dataBase64), (char) => char.charCodeAt(0));
}

/** Fallback when no decoder exists: drop metadata segments/chunks
 *  and anything appended after the image's own end marker. */
function stripExtras(
  bytes: Uint8Array, kind: Exclude<Sniffed, "pdf">,
): CleanUpload {
  if (kind === "jpeg") {
    // Keep SOI + JFIF header + image data; drop every other APPn/COM
    // segment (EXIF, XMP, comments) and stop at EOI.
    const out: number[] = [0xff, 0xd8];
    let i = 2;
    while (i + 4 <= bytes.length && bytes[i] === 0xff) {
      const marker = bytes[i + 1] ?? 0;
      if (marker === 0xd9) { out.push(0xff, 0xd9); i += 2; break; }
      if (marker === 0xda) { // SOS: scan data runs to EOI
        const eoi = bytes.lastIndexOf(0xd9);
        const end = eoi > i && bytes[eoi - 1] === 0xff ? eoi + 1 : bytes.length;
        out.push(...bytes.subarray(i, end));
        i = end;
        break;
      }
      const length = ((bytes[i + 2] ?? 0) << 8) + (bytes[i + 3] ?? 0);
      if (length < 2 || i + 2 + length > bytes.length) break;
      if (marker === 0xe0) out.push(...bytes.subarray(i, i + 2 + length));
      else if (marker < 0xe0 || marker > 0xef) {
        if (marker !== 0xfe) out.push(...bytes.subarray(i, i + 2 + length));
      }
      i += 2 + length;
    }
    return { bytes: Uint8Array.from(out), mimeType: MIME.jpeg, extension: EXTENSION.jpeg };
  }
  if (kind === "png") {
    // Keep only image chunks; drop text/EXIF/etc. and stop at IEND.
    const keep = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND", "gAMA", "cHRM", "sRGB", "iCCP"]);
    const parts: Uint8Array[] = [bytes.subarray(0, 8)];
    let i = 8;
    while (i + 12 <= bytes.length) {
      const length = ((bytes[i] ?? 0) << 24) + ((bytes[i + 1] ?? 0) << 16)
        + ((bytes[i + 2] ?? 0) << 8) + (bytes[i + 3] ?? 0);
      const type = String.fromCharCode(...bytes.subarray(i + 4, i + 8));
      if (length < 0 || i + 12 + length > bytes.length) break;
      if (keep.has(type)) parts.push(bytes.subarray(i, i + 12 + length));
      i += 12 + length;
      if (type === "IEND") break;
    }
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const out = new Uint8Array(total);
    let at = 0;
    for (const part of parts) { out.set(part, at); at += part.length; }
    return { bytes: out, mimeType: MIME.png, extension: EXTENSION.png };
  }
  if (kind === "webp") {
    // Keep image chunks only (drop EXIF/XMP), fix the RIFF size.
    const keep = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF"]);
    const parts: Uint8Array[] = [];
    let i = 12;
    while (i + 8 <= bytes.length) {
      const type = String.fromCharCode(...bytes.subarray(i, i + 4));
      const length = (bytes[i + 4] ?? 0) + ((bytes[i + 5] ?? 0) << 8)
        + ((bytes[i + 6] ?? 0) << 16) + ((bytes[i + 7] ?? 0) << 24);
      const padded = length + (length % 2);
      if (i + 8 + padded > bytes.length) break;
      if (keep.has(type)) parts.push(bytes.subarray(i, i + 8 + padded));
      i += 8 + padded;
    }
    const body = parts.reduce((sum, part) => sum + part.length, 0);
    const out = new Uint8Array(12 + body);
    out.set(bytes.subarray(0, 12));
    const riffSize = 4 + body;
    out[4] = riffSize & 0xff;
    out[5] = (riffSize >> 8) & 0xff;
    out[6] = (riffSize >> 16) & 0xff;
    out[7] = (riffSize >> 24) & 0xff;
    let at = 12;
    for (const part of parts) { out.set(part, at); at += part.length; }
    return { bytes: out, mimeType: MIME.webp, extension: EXTENSION.webp };
  }
  // GIF: keep through the trailer byte, drop anything appended.
  const trailer = bytes.lastIndexOf(0x3b);
  return {
    bytes: trailer > 0 ? bytes.subarray(0, trailer + 1) : bytes,
    mimeType: MIME.gif, extension: EXTENSION.gif,
  };
}

/**
 * The gate. Verifies size + real type from contents and returns
 * bytes safe to store or hand to extraction. Throws an Error whose
 * message is shown to the user as-is.
 */
export async function cleanUpload(
  upload: UploadIn,
  options: { maxBytes: number; allowPdf: boolean; label: string },
  reEncode: ReEncoder = async (bytes, kind) => stripExtras(bytes, kind),
): Promise<CleanUpload> {
  const { maxBytes, allowPdf, label } = options;
  const bytes = decode(upload, maxBytes, label);
  const kind = sniff(bytes);
  if (kind === null || (kind === "pdf" && !allowPdf)) {
    throw new Error(allowPdf
      ? `${label} must be a real image (JPEG, PNG, WebP or GIF) or PDF — that file isn't one, whatever its name says.`
      : `${label} must be a real image (JPEG, PNG, WebP or GIF) — that file isn't one, whatever its name says.`);
  }
  if (kind === "pdf") {
    return { bytes, mimeType: MIME.pdf, extension: EXTENSION.pdf };
  }
  return reEncode(bytes, kind, label);
}
