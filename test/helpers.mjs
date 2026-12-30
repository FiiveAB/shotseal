import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const made = [];
process.on("exit", () => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// A temporary directory that is removed when the test process ends.
export function tmp(kind = "test") {
  const dir = mkdtempSync(join(tmpdir(), `shotproof-${kind}-`));
  made.push(dir);
  return dir;
}

const bin = fileURLToPath(new URL("../bin/shotproof.mjs", import.meta.url));
export const cli = (...args) => spawnSync(process.execPath, [bin, ...args], { encoding: "utf8" });

const table = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const byte of buf) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (kind, data) => {
  const body = Buffer.concat([Buffer.from(kind, "ascii"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc(body), body.length + 4);
  return out;
};

// A synthetic screenshot: a flat colour with a band whose position depends on `seed`.
export function png(width, height, { seed = 0, colorType = 2 } = {}) {
  const channels = colorType === 6 ? 4 : 3;
  const row = Buffer.alloc(1 + width * channels);
  const rows = [];
  for (let y = 0; y < height; y++) {
    const band = Math.floor((y / height) * 10) === seed % 10;
    for (let x = 0; x < width; x++) {
      const at = 1 + x * channels;
      row[at] = band ? 255 : 240;
      row[at + 1] = band ? 189 : 240;
      row[at + 2] = band ? 70 : 245;
      if (channels === 4) row[at + 3] = 255;
    }
    rows.push(Buffer.from(row));
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = colorType;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// A minimal Expo app directory with a shotproof configuration and store text.
export function app(overrides = {}) {
  const dir = tmp();
  writeFileSync(
    join(dir, "app.json"),
    JSON.stringify({
      expo: { name: "Example", version: "1.2.0", ios: { bundleIdentifier: "com.example.app", ...overrides.ios } },
    }),
  );
  writeFileSync(
    join(dir, "shotproof.config.json"),
    JSON.stringify({
      screens: [{ id: "home", expect: { sv: "Hem", "en-US": "Home" }, caption: { sv: "Hej", "en-US": "Hello" } }],
      ...overrides.config,
    }),
  );
  if (overrides.store !== false)
    writeFileSync(
      join(dir, "store.config.json"),
      JSON.stringify({
        configVersion: 0,
        apple: {
          info: {
            sv: { title: "Exempel", description: "En app.", ...overrides.sv },
            "en-US": { title: "Example", description: "An app." },
          },
        },
      }),
    );
  return dir;
}
