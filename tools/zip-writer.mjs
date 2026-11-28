// tools/zip-writer.mjs — a small, dependency-free ZIP writer.
//
// Node ships zlib but no zip; this writes the archive format directly (deflate for text,
// store for formats that are already compressed) so the static bundle can be handed over as
// one file without adding a build dependency. Paths are stored with forward slashes, so an
// archive built on Linux extracts correctly on macOS and Windows.
//
// Usage:
//   const zip = new ZipWriter();
//   zip.add('index.html', buffer);
//   fs.writeFileSync('agent-radio.zip', zip.finish());

import zlib from 'node:zlib';

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

// Formats that are already compressed: deflating them again costs time and gains nothing.
const STORE_EXT = /\.(jpe?g|png|webp|gif|ico|mp3|aac|ogg|woff2?|zip)$/i;

let CRC_TABLE = null;
function crcTable() {
  if (CRC_TABLE) return CRC_TABLE;
  CRC_TABLE = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    CRC_TABLE[n] = c;
  }
  return CRC_TABLE;
}

function crc32(buf) {
  const table = crcTable();
  let c = 0 ^ -1;
  for (let i = 0; i < buf.length; i += 1) c = (c >>> 8) ^ table[(c ^ buf[i]) & 0xff];
  return (c ^ -1) >>> 0;
}

// DOS date/time, fixed to the build's own timestamp so two runs of the same tree are identical.
function dosStamp(d = new Date()) {
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  return { date, time };
}

export class ZipWriter {
  constructor() {
    this.entries = [];
    this.offset = 0;
    this.stamp = dosStamp();
  }

  add(name, data) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const rel = String(name).replace(/\\/g, '/').replace(/^\/+/, '');
    if (rel.endsWith('/')) throw new Error(`directory entries are implicit: ${rel}`);
    const method = STORE_EXT.test(rel) ? 0 : 8;
    const body = method === 8 ? zlib.deflateRawSync(buf, { level: 9 }) : buf;
    const crc = crc32(buf);

    const nameBuf = Buffer.from(rel, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(SIG_LOCAL, 0);
    local.writeUInt16LE(20, 4);                  // version needed
    local.writeUInt16LE(0x0800, 6);              // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(this.stamp.time, 10);
    local.writeUInt16LE(this.stamp.date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(buf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    this.entries.push({ name: rel, nameBuf, method, crc, compSize: body.length, size: buf.length, offset: this.offset });
    this.chunks = this.chunks || [];
    this.chunks.push(local, nameBuf, body);
    this.offset += local.length + nameBuf.length + body.length;
    return this;
  }

  finish() {
    const central = [];
    for (const e of this.entries) {
      const head = Buffer.alloc(46);
      head.writeUInt32LE(SIG_CENTRAL, 0);
      head.writeUInt16LE(20, 4);                 // version made by
      head.writeUInt16LE(20, 6);                 // version needed
      head.writeUInt16LE(0x0800, 8);             // UTF-8 names
      head.writeUInt16LE(e.method, 10);
      head.writeUInt16LE(this.stamp.time, 12);
      head.writeUInt16LE(this.stamp.date, 14);
      head.writeUInt32LE(e.crc, 16);
      head.writeUInt32LE(e.compSize, 20);
      head.writeUInt32LE(e.size, 24);
      head.writeUInt16LE(e.nameBuf.length, 28);
      head.writeUInt16LE(0, 30);                 // extra
      head.writeUInt16LE(0, 32);                 // comment
      head.writeUInt16LE(0, 34);                 // disk
      head.writeUInt16LE(0, 36);                 // internal attrs
      head.writeUInt32LE(0, 38);                 // external attrs
      head.writeUInt32LE(e.offset, 42);
      central.push(head, e.nameBuf);
    }
    const centralBuf = Buffer.concat(central);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(SIG_EOCD, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(this.entries.length, 8);
    eocd.writeUInt16LE(this.entries.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(this.offset, 16);
    eocd.writeUInt16LE(0, 20);
    return Buffer.concat([...(this.chunks || []), centralBuf, eocd]);
  }
}
