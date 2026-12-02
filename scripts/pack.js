'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// 白名单包含扩展运行文件及可选的 Windows 额度助手安装文件。
const WHITELIST_FILES = [
  'manifest.json',
  'background.js',
  'content.js',
  'violet-pet.js',
  'ai-settings.html',
  'ai-settings.js',
  'voice-clone.js',
  'onboarding.html',
  'onboarding.js',
  'assets/violet-spritesheet.png',
  'quota-helper/BailianQuotaHost.cs',
  'quota-helper/Register-QuotaHelper.ps1',
  'quota-helper/README.md'
];

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

function calcCrc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date) {
  const d = date instanceof Date ? date : new Date();
  const year = Math.max(1980, d.getFullYear());
  const dosTime =
    ((d.getHours() & 0x1f) << 11) |
    ((d.getMinutes() & 0x3f) << 5) |
    ((Math.floor(d.getSeconds() / 2)) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((d.getMonth() + 1) & 0x0f) << 5) |
    (d.getDate() & 0x1f);
  return { dosTime, dosDate };
}

function normalizeZipEntryName(relPath) {
  const normalized = String(relPath || '').replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || normalized.includes('..')) {
    throw new Error('非法的 ZIP 条目路径: ' + relPath);
  }
  return normalized;
}

function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = entry.data;
    const compressedBuf = zlib.deflateRawSync(rawBuf, { level: 9 });
    const crc = calcCrc32(rawBuf);
    const { dosTime, dosDate } = toDosDateTime(entry.mtime);

    // Local File Header (30 bytes + filename)
    const lfh = Buffer.allocUnsafe(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed to extract (2.0)
    lfh.writeUInt16LE(0x0800, 6); // general purpose bit flag: UTF-8 filename
    lfh.writeUInt16LE(8, 8); // compression method: 8 (deflate)
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compressedBuf.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28); // extra field length

    localParts.push(lfh, nameBuf, compressedBuf);

    // Central Directory File Header (46 bytes + filename)
    const cdfh = Buffer.allocUnsafe(46);
    cdfh.writeUInt32LE(0x02014b50, 0);
    cdfh.writeUInt16LE(20, 4); // version made by
    cdfh.writeUInt16LE(20, 6); // version needed to extract
    cdfh.writeUInt16LE(0x0800, 8); // UTF-8 filename
    cdfh.writeUInt16LE(8, 10); // compression method: 8 (deflate)
    cdfh.writeUInt16LE(dosTime, 12);
    cdfh.writeUInt16LE(dosDate, 14);
    cdfh.writeUInt32LE(crc, 16);
    cdfh.writeUInt32LE(compressedBuf.length, 20);
    cdfh.writeUInt32LE(rawBuf.length, 24);
    cdfh.writeUInt16LE(nameBuf.length, 28);
    cdfh.writeUInt16LE(0, 30); // extra field length
    cdfh.writeUInt16LE(0, 32); // file comment length
    cdfh.writeUInt16LE(0, 34); // disk number start
    cdfh.writeUInt16LE(0, 36); // internal file attributes
    cdfh.writeUInt32LE(0, 38); // external file attributes
    cdfh.writeUInt32LE(offset, 42); // relative offset of local header

    centralParts.push(cdfh, nameBuf);
    offset += lfh.length + nameBuf.length + compressedBuf.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.allocUnsafe(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // number of this disk
  eocd.writeUInt16LE(0, 6); // disk where central directory starts
  eocd.writeUInt16LE(entries.length, 8); // entries on this disk
  eocd.writeUInt16LE(entries.length, 10); // total entries
  eocd.writeUInt32LE(centralDirBuf.length, 12); // size of central directory
  eocd.writeUInt32LE(offset, 16); // offset of start of central directory
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat(localParts.concat([centralDirBuf, eocd]));
}

function readZipEntryNames(zipBuf) {
  if (!Buffer.isBuffer(zipBuf) || zipBuf.length < 22) {
    throw new Error('ZIP 缓冲区无效');
  }
  const eocdOffset = zipBuf.length - 22;
  if (zipBuf.readUInt32LE(eocdOffset) !== 0x06054b50) {
    throw new Error('ZIP EOCD 签名校验失败');
  }
  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuf.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  if (cdOffset + cdSize !== eocdOffset) {
    throw new Error('ZIP 中央目录偏移校验失败');
  }
  const names = [];
  let cursor = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > eocdOffset || zipBuf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('ZIP 中央目录条目损坏');
    }
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > eocdOffset) {
      throw new Error('ZIP 条目文件名越界');
    }
    names.push(zipBuf.toString('utf8', nameStart, nameEnd));
    cursor = nameEnd + extraLen + commentLen;
  }
  if (cursor !== eocdOffset) {
    throw new Error('ZIP 中央目录总长度不匹配');
  }
  return names;
}

function main() {
  const rootDir = path.resolve(__dirname, '..');
  const whitelistSet = new Set(WHITELIST_FILES.map(normalizeZipEntryName));
  if (whitelistSet.size !== WHITELIST_FILES.length) {
    throw new Error('白名单存在重复路径');
  }

  const entries = [];
  for (let i = 0; i < WHITELIST_FILES.length; i++) {
    const entryName = normalizeZipEntryName(WHITELIST_FILES[i]);
    if (!whitelistSet.has(entryName)) {
      throw new Error('发现非白名单条目: ' + entryName);
    }
    const absPath = path.join(rootDir, entryName);
    if (!fs.existsSync(absPath)) {
      throw new Error('白名单必需文件缺失: ' + entryName);
    }
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) {
      throw new Error('白名单路径不是常规文件: ' + entryName);
    }
    entries.push({
      name: entryName,
      data: fs.readFileSync(absPath),
      mtime: stat.mtime
    });
  }

  const manifestRaw = entries[0].name === 'manifest.json'
    ? entries[0].data.toString('utf8')
    : fs.readFileSync(path.join(rootDir, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);
  const version = String((manifest && manifest.version) || '').trim();
  if (!/^[0-9A-Za-z._-]+$/.test(version)) {
    throw new Error('manifest.json 中的 version 字段非法: ' + version);
  }

  const zipBuf = buildZipBuffer(entries);
  const packedNames = readZipEntryNames(zipBuf);
  if (packedNames.length !== WHITELIST_FILES.length) {
    throw new Error('ZIP 条目数量与白名单不一致: ' + packedNames.length);
  }
  for (let i = 0; i < packedNames.length; i++) {
    if (!whitelistSet.has(packedNames[i])) {
      throw new Error('ZIP 内检测到非白名单文件: ' + packedNames[i]);
    }
  }

  const distDir = path.join(rootDir, 'dist');
  fs.mkdirSync(distDir, { recursive: true });
  const outName = 'unipus-score-helper-edge-v' + version + '.zip';
  const outPath = path.join(distDir, outName);
  fs.writeFileSync(outPath, zipBuf);
  console.log('Packed ' + packedNames.length + ' files -> dist/' + outName + ' (' + zipBuf.length + ' bytes)');
}

module.exports = { WHITELIST_FILES, calcCrc32, buildZipBuffer, readZipEntryNames, main };

if (require.main === module) {
  main();
}
