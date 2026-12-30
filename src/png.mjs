import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, readFileSync, readSync, readdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");

// For images. Refuses links and anything too large to be a screenshot.
export function fileDigest(file) {
  const entry = lstatSync(file, { throwIfNoEntry: false });
  if (!entry?.isFile()) throw Error("Not a regular file: " + file);
  if (entry.size > 50_000_000) throw Error("File is larger than 50 MB: " + file);
  return sha256(readFileSync(file));
}

// For files of any size, such as an app binary.
export function hashFile(file) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(1 << 20);
  const fd = openSync(file, "r");
  try {
    for (let read; (read = readSync(fd, buffer, 0, buffer.length, null)) > 0; ) hash.update(buffer.subarray(0, read));
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

// One hash for a whole directory: every path, file content and link target.
export function treeDigest(dir) {
  const hash = createHash("sha256");
  const visit = (at, name) => {
    for (const entry of readdirSync(at, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = join(at, entry.name);
      const label = name + "/" + entry.name;
      if (entry.isSymbolicLink()) hash.update(`link ${label} ${readlinkSync(path)}\n`);
      else if (entry.isDirectory()) visit(path, label);
      else hash.update(`file ${label} ${hashFile(path)}\n`);
    }
  };
  visit(dir, "");
  return hash.digest("hex");
}

export function dimensions(buf) {
  if (
    buf.length < 33 ||
    buf.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
    buf.toString("ascii", 12, 16) !== "IHDR"
  )
    throw Error("Not a PNG image");
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

// App Store Connect rejects images with an alpha channel. Colour type 2 is
// plain RGB; anything else, or a tRNS chunk, can carry transparency.
export function assertStoreImage(buf, [width, height]) {
  const [w, h] = dimensions(buf);
  if (w !== width || h !== height)
    throw Error(`Image is ${w}x${h}, expected ${width}x${height}`);
  if (buf[24] !== 8 || buf[25] !== 2)
    throw Error("Image must be 8-bit RGB without an alpha channel");
  let offset = 8;
  let hasData = false;
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const kind = buf.toString("ascii", offset + 4, offset + 8);
    if (kind === "tRNS") throw Error("Image carries transparency");
    if (kind === "IDAT" && length > 0) hasData = true;
    offset += length + 12;
    if (kind === "IEND" && hasData && offset === buf.length) return;
  }
  throw Error("Image file is incomplete");
}

// A plain grey image, used to try the captions on before anything is built.
export function blank(width, height) {
  const chunk = (kind, data) => {
    const body = Buffer.concat([Buffer.from(kind, "ascii"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const stride = 1 + width * 3;
  const pixels = Buffer.alloc(stride * height, 0xee);
  for (let row = 0; row < height; row++) pixels[row * stride] = 0;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
