/**
 * 無圧縮 ZIP の読み書き(PiyopiyoToonz の .piyo と同じ作り)。
 * 素材は Blob の部品として並べるだけなので、大きな動画でもメモリに写さない。
 */
export const ZIP_MIME = 'application/zip'
const LIMIT = 0xffffffff

/* ---------------- CRC-32 ---------------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crcUpdate(crc, bytes) {
  let c = crc
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return c
}

/** Blob を少しずつ読みながら CRC-32 を出す(丸ごとメモリに載せない) */
export async function crc32(blob, onBytes) {
  let crc = 0xffffffff
  const reader = blob.stream().getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    crc = crcUpdate(crc, value)
    onBytes?.(value.length)
  }
  return (crc ^ 0xffffffff) >>> 0
}

/* ---------------- ZIP を書く ---------------- */

const utf8 = new TextEncoder()

function dosTime(date) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1)
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  return { time, day }
}

function localHeader(name, crc, size, stamp) {
  const h = new DataView(new ArrayBuffer(30))
  h.setUint32(0, 0x04034b50, true)
  h.setUint16(4, 20, true) // 展開に要る版
  h.setUint16(6, 0x0800, true) // 名前は UTF-8
  h.setUint16(8, 0, true) // 無圧縮
  h.setUint16(10, stamp.time, true)
  h.setUint16(12, stamp.day, true)
  h.setUint32(14, crc, true)
  h.setUint32(18, size, true)
  h.setUint32(22, size, true)
  h.setUint16(26, name.length, true)
  h.setUint16(28, 0, true)
  return new Uint8Array(h.buffer)
}

function centralHeader(name, crc, size, offset, stamp) {
  const h = new DataView(new ArrayBuffer(46))
  h.setUint32(0, 0x02014b50, true)
  h.setUint16(4, 20, true)
  h.setUint16(6, 20, true)
  h.setUint16(8, 0x0800, true)
  h.setUint16(10, 0, true)
  h.setUint16(12, stamp.time, true)
  h.setUint16(14, stamp.day, true)
  h.setUint32(16, crc, true)
  h.setUint32(20, size, true)
  h.setUint32(24, size, true)
  h.setUint16(28, name.length, true)
  // 30〜45: 追加欄・コメントの長さ、ディスク番号、属性は 0
  h.setUint32(42, offset, true)
  return new Uint8Array(h.buffer)
}

function endRecord(count, size, offset) {
  const h = new DataView(new ArrayBuffer(22))
  h.setUint32(0, 0x06054b50, true)
  h.setUint16(8, count, true)
  h.setUint16(10, count, true)
  h.setUint32(12, size, true)
  h.setUint32(16, offset, true)
  return new Uint8Array(h.buffer)
}

/**
 * [{ name, blob }] を無圧縮の ZIP にする。blob は部品として並べるだけで写さない。
 * onProgress(読んだバイト数, 全体のバイト数) は CRC を数えている間に呼ばれる。
 */
export async function writeZip(entries, { onProgress, date = new Date() } = {}) {
  if (entries.length > 0xffff) throw new Error('入れるファイルが多すぎます')
  const total = entries.reduce((n, e) => n + e.blob.size, 0)
  const stamp = dosTime(date)
  const parts = []
  const central = []
  let offset = 0
  let read = 0

  for (const e of entries) {
    const name = utf8.encode(e.name)
    const size = e.blob.size
    const crc = await crc32(e.blob, (n) => {
      read += n
      onProgress?.(read, total)
    })
    if (offset + 30 + name.length + size > LIMIT) {
      throw new Error('素材が大きすぎて1つのファイルにまとめられません(合計 4GB まで)')
    }
    parts.push(localHeader(name, crc, size, stamp), name, e.blob)
    central.push(centralHeader(name, crc, size, offset, stamp), name)
    offset += 30 + name.length + size
  }

  const centralSize = central.reduce((n, p) => n + p.length, 0)
  if (offset + centralSize > LIMIT) {
    throw new Error('素材が大きすぎて1つのファイルにまとめられません(合計 4GB まで)')
  }
  return new Blob([...parts, ...central, endRecord(entries.length, centralSize, offset)], {
    type: ZIP_MIME,
  })
}

/* ---------------- ZIP を読む ---------------- */

const utf8Decode = new TextDecoder()

async function view(blob, start, end) {
  return new DataView(await blob.slice(start, end).arrayBuffer())
}

/**
 * 無圧縮の ZIP を開いて { name: Blob } の Map にする。中身は slice するだけ。
 * 圧縮されたものが混じっていたら投げる(このアプリが書いたものは全部無圧縮)。
 */
export async function readZip(blob) {
  const tailSize = Math.min(blob.size, 22 + 0xffff)
  const tail = await view(blob, blob.size - tailSize, blob.size)
  let eocd = -1
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('OP Maker のファイルではありません')

  const count = tail.getUint16(eocd + 10, true)
  const cdSize = tail.getUint32(eocd + 12, true)
  const cdOffset = tail.getUint32(eocd + 16, true)
  const cd = await view(blob, cdOffset, cdOffset + cdSize)

  const out = new Map()
  let p = 0
  for (let i = 0; i < count; i++) {
    if (cd.getUint32(p, true) !== 0x02014b50) throw new Error('ファイルが壊れています')
    const method = cd.getUint16(p + 10, true)
    const size = cd.getUint32(p + 20, true)
    const nameLen = cd.getUint16(p + 28, true)
    const extraLen = cd.getUint16(p + 30, true)
    const commentLen = cd.getUint16(p + 32, true)
    const local = cd.getUint32(p + 42, true)
    const name = utf8Decode.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen))
    p += 46 + nameLen + extraLen + commentLen

    if (name.endsWith('/')) continue // フォルダの印
    if (method !== 0) throw new Error(`圧縮されたファイルは読めません: ${name}`)

    // ローカルヘッダの追加欄は中央ディレクトリと長さが違うことがあるので読み直す
    const lh = await view(blob, local, local + 30)
    if (lh.getUint32(0, true) !== 0x04034b50) throw new Error('ファイルが壊れています')
    const start = local + 30 + lh.getUint16(26, true) + lh.getUint16(28, true)
    out.set(name, blob.slice(start, start + size))
  }
  return out
}

