// Upload gate invariants: real type from bytes (never name/MIME),
// size limits, fresh re-encode with extras stripped, random keys.
// Run: bun test tests/unit
import { describe, expect, test } from "bun:test";
import {
  bytesToBase64, cleanUpload, randomUploadKey, UPLOAD_LIMITS,
} from "../../server/src/uploads";

const b64 = (bytes: Uint8Array) => bytesToBase64(bytes);
const text = (value: string) => new TextEncoder().encode(value);
// 1x1 transparent PNG.
const PNG_1X1 = Uint8Array.from(atob(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
), (char) => char.charCodeAt(0));
const PDF = text("%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");

const attachment = { maxBytes: UPLOAD_LIMITS.attachment, allowPdf: true, label: "Attachment" };
const avatar = { maxBytes: UPLOAD_LIMITS.avatar, allowPdf: false, label: "Profile image" };

describe("cleanUpload type verification", () => {
  test("a web shell named photo.jpg is rejected", async () => {
    const shell = text("<?php system($_GET['c']); ?>");
    await expect(cleanUpload(
      { name: "photo.jpg", mimeType: "image/jpeg", dataBase64: b64(shell) },
      attachment,
    )).rejects.toThrow("must be a real image");
  });

  test("HTML claiming to be a PNG avatar is rejected", async () => {
    await expect(cleanUpload(
      { name: "me.png", mimeType: "image/png", dataBase64: b64(text("<script>alert(1)</script>")) },
      avatar,
    )).rejects.toThrow("must be a real image");
  });

  test("client MIME is ignored: PNG bytes labelled text/html clean as PNG", async () => {
    const cleaned = await cleanUpload(
      { name: "evil.html", mimeType: "text/html", dataBase64: b64(PNG_1X1) },
      attachment,
    );
    expect(cleaned.mimeType).toBe("image/png");
    expect(cleaned.extension).toBe("png");
  });

  test("PDF is accepted where allowed, rejected for avatars", async () => {
    const cleaned = await cleanUpload(
      { name: "receipt.pdf", mimeType: "application/pdf", dataBase64: b64(PDF) },
      attachment,
    );
    expect(cleaned.mimeType).toBe("application/pdf");
    await expect(cleanUpload(
      { name: "me.pdf", mimeType: "application/pdf", dataBase64: b64(PDF) },
      avatar,
    )).rejects.toThrow("must be a real image");
  });

  test("a fake PDF without EOF is rejected", async () => {
    await expect(cleanUpload(
      { name: "x.pdf", mimeType: "application/pdf", dataBase64: b64(text("%PDF-1.7 hello")) },
      attachment,
    )).rejects.toThrow("must be a real image");
  });
});

describe("cleanUpload re-encode", () => {
  test("payload appended after the image is stripped", async () => {
    const payload = text("<?php system($_GET['c']); ?>");
    const polyglot = new Uint8Array(PNG_1X1.length + payload.length);
    polyglot.set(PNG_1X1);
    polyglot.set(payload, PNG_1X1.length);
    const cleaned = await cleanUpload(
      { name: "photo.png", mimeType: "image/png", dataBase64: b64(polyglot) },
      attachment,
    );
    expect(new TextDecoder("latin1").decode(cleaned.bytes)).not.toContain("<?php");
    // Still a real PNG after cleaning.
    expect([...cleaned.bytes.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });
});

describe("cleanUpload size limits", () => {
  test("oversize file is rejected with the limit named", async () => {
    const big = new Uint8Array(UPLOAD_LIMITS.avatar + 1);
    big.set(PNG_1X1.subarray(0, 8));
    await expect(cleanUpload(
      { name: "big.png", mimeType: "image/png", dataBase64: b64(big) },
      avatar,
    )).rejects.toThrow("too large — the limit is 5 MB");
  });

  test("empty and non-base64 uploads are rejected", async () => {
    await expect(cleanUpload(
      { name: "x.png", mimeType: "image/png", dataBase64: "" }, avatar,
    )).rejects.toThrow("empty");
    await expect(cleanUpload(
      { name: "x.png", mimeType: "image/png", dataBase64: "not!base64" }, avatar,
    )).rejects.toThrow("could not be read");
  });
});

describe("randomUploadKey", () => {
  test("keys are random, unguessable and name-free", () => {
    const a = randomUploadKey("attachments", "jpg");
    const b = randomUploadKey("attachments", "jpg");
    expect(a).not.toBe(b);
    expect(a).toMatch(/^attachments\/[0-9a-f]{32}\.jpg$/);
  });
});
