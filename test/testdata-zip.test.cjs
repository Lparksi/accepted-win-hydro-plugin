const test = require('node:test');
const assert = require('node:assert/strict');
const { deflateRawSync } = require('node:zlib');
const { parseTestdataZip, InvalidTestdataZip, maxTestdataZipBytes } = require('../dist/testdata-zip.js');

const pairs = Array.from({ length: 20 }, (_, i) => String(i + 1).padStart(2, '0'));
const names = ['config.yaml', ...pairs.flatMap(n => [n + '.in', n + '.out'])];
const config = 'cases:\n' + pairs.map(n => '  - input: ' + n + '.in\n    output: ' + n + '.out\n').join('');
const fixtures = Object.fromEntries(names.map(n => [n, Buffer.from(n === 'config.yaml' ? config : '1 2\n')]));
function crc32(bytes) {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit=0; bit<8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (~crc) >>> 0;
}
function archive(values = Object.entries(fixtures), stored = false, extraCompressedData = false) {
  const locals = [], centrals = [], positions = [];
  let offset = 0, centralSize = 0;
  for (const [name, bytes] of values) {
    const filename = Buffer.from(name);
    const stream = stored ? bytes : deflateRawSync(bytes);
    const compressed = !stored && name === '01.in' && extraCompressedData ? Buffer.concat([stream, Buffer.of(0)]) : stream;
    const sum = crc32(bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(filename.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(stored ? 0 : 8, 10);
    central.writeUInt32LE(sum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(0o100600 * 65536, 38);
    central.writeUInt32LE(offset, 42);
    positions.push({ offset, central: centralSize });
    locals.push(local, filename, compressed);
    centrals.push(central, filename);
    offset += local.length + filename.length + compressed.length;
    centralSize += central.length + filename.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(values.length, 8);
  end.writeUInt16LE(values.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return { bytes: Buffer.concat([...locals, ...centrals, end]),
    positions: positions.map(x => ({offset:x.offset, central:x.central+offset})) };
}
function reject(bytes) {
  assert.throws(() => parseTestdataZip(bytes), InvalidTestdataZip);
}
test('only a complete single-directory manifest is accepted, with immutable order and copied bytes', () => {
  for (const store of [false, true]) {
    const input = archive(Object.entries(fixtures).reverse(), store).bytes;
    const files = parseTestdataZip(input);
    assert.equal(maxTestdataZipBytes, 48 * 1024 * 1024);
    assert.deepEqual(files.map(f => f.name), names);
    assert.equal(Object.isFrozen(files), true);
    input.fill(0);
    for (const f of files) assert.deepEqual(f.bytes, fixtures[f.name]);
  }
});
test('rejects malformed archive shape, duplicate and non-canonical names, and alternate manifests', () => {
  reject(Buffer.alloc(21));
  reject(Buffer.alloc(maxTestdataZipBytes + 1));
  reject(Buffer.concat([archive().bytes, Buffer.from([0])]));
  reject(archive().bytes.subarray(1));
  for (const name of ['./01.in', 'x/01.in', '01.IN', '０１.in', '02.in']) {
    reject(archive(Object.entries(fixtures).map(([n,b]) => [n === '01.in' ? name : n, b])).bytes);
  }
  for (const variation of [config.replace('01.out','02.out'), config+'# extra\n', config.replaceAll('\n','\r\n')]) {
    reject(archive(Object.entries({...fixtures, 'config.yaml':Buffer.from(variation)})).bytes);
  }
});
test('rejects metadata inconsistent with regular bounded files and exact local records', () => {
  for (const edit of [
    (b,p) => b.writeUInt32LE(0o120777 * 65536, p.central + 38),
    (b,p) => b.writeUInt32LE(0o040755 * 65536, p.central + 38),
    (b,p) => b.writeUInt32LE(0x10, p.central + 38),
    (b,p) => b.writeUInt16LE(1, p.central + 30),
    (b,p) => b.writeUInt16LE(1, p.central + 32),
    (b,p) => b.writeUInt16LE(8, p.central + 8),
    (b,p) => b.writeUInt16LE(1, p.central + 34),
    (b,p) => b.writeUInt16LE(1, p.offset+28),
    (b,p) => b.writeUInt32LE(0, p.offset+14),
    (b,p) => b.writeUInt32LE(0, p.central+42),
    (b,p) => b.writeUInt16LE(1, p.offset+10),
    (b,p) => b.writeUInt32LE(1<<21,p.central+24),
    (b,p) => b.writeUInt16LE(1,b.length-2),
    (b,p) => b.writeUInt16LE(1,b.length-18),
    (b,p) => b.writeUInt8(b[p.offset+35] ^ 1,p.offset+35),
  ]) {
    const {bytes, positions} = archive();
    edit(bytes,positions[1]);
    reject(bytes);
  }
});
test('rejects bad checksums, declared output bounds that disagree with data, and incomplete manifests', () => {
  for (const [local,central,changed] of [[14,16,0],[22,24,1],[22,24,64],[18,20,1]]) {
    const {bytes,positions} = archive();
    const p = positions[1];
    bytes.writeUInt32LE(changed,p.offset+local);
    bytes.writeUInt32LE(changed,p.central+central);
    reject(bytes);
  }
  reject(archive(Object.entries(fixtures), false, true).bytes);
  reject(archive(Object.entries(fixtures).slice(1)).bytes);
  reject(archive(Object.entries({...fixtures,'01.in':Buffer.alloc(0)})).bytes);
  assert.equal(parseTestdataZip(archive(Object.entries({...fixtures,'01.out':Buffer.alloc(0)})).bytes)[2].bytes.length,0);
});
