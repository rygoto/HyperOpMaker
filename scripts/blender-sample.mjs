// Blender 書き出しの確認用: node scripts/blender-sample.mjs <出力フォルダ>
// 試しのプロジェクト(曲・ペイント・3D・カメラワーク)で op_scene.json / build_op_scene.py / assets を書き出す
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { newProject, addCutAt, newLayer, newThree, newObject3D, updateCut } from '../src/engine/project.js'
import { blenderData } from '../src/engine/blender.js'
import { BLENDER_SCRIPT } from '../src/engine/blenderScript.js'

const out = process.argv[2]
if (!out) throw new Error('出力フォルダを指定してください')

function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) Buffer.from(rgba(x, y)).copy(raw, y * (w * 4 + 1) + 1 + x * 4)
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (b) => { let c = 0xffffffff; for (const v of b) c = crcT[(c ^ v) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
function wav(sec, sr = 22050) {
  const n = sec * sr
  const b = Buffer.alloc(44 + n * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / sr * 2 * Math.PI * 440) * 8000 * (i % sr < sr / 8 ? 1 : 0.2)), 44 + i * 2)
  return b
}

const files = {
  music: { name: 'song.wav', data: wav(8), kind: 'audio' },
  paint: { name: 'ペイント1.png', data: png(320, 180, (x, y) => (Math.hypot(x - 160, y - 90) < 40 ? [230, 60, 60, 255] : [0, 0, 0, 0])), kind: 'image', width: 320, height: 180 },
  chara: { name: 'chara.png', data: png(64, 128, (x, y) => [60, 120, 230, y < 40 ? 255 : 180]), kind: 'image', width: 64, height: 128 },
}

let p = { ...newProject(), width: 320, height: 180, title: 'sample' }
p.assets = Object.fromEntries(Object.entries(files).map(([id, f]) => [id, { id, name: f.name, kind: f.kind, width: f.width ?? 0, height: f.height ?? 0 }]))
p.music = { assetId: 'music', name: 'song.wav', volume: 0.8 }
p = addCutAt(p, 2).project
p = addCutAt(p, 5).project
const [c1, c2, c3] = p.cuts
// C01: ペイントがフェードイン、キャラが左から入る
const paint = newLayer('paint', { name: 'paint', assetId: 'paint', width: 320, height: 180 })
paint.keys = [{ id: 'k1', t: 0, x: 0, y: 0, scale: 1, rot: 0, opacity: 0, ease: 'linear' }, { id: 'k2', t: 1, x: 0, y: 0, scale: 1, rot: 0, opacity: 1, ease: 'inout' }]
const chara = newLayer('image', { name: 'chara', assetId: 'chara', width: 64, height: 128 })
chara.keys = [{ id: 'k3', t: 0, x: -200, y: 0, scale: 1, rot: -10, opacity: 1, ease: 'out' }, { id: 'k4', t: 1.5, x: 40, y: 10, scale: 1.2, rot: 0, opacity: 1, ease: 'inout' }]
p = updateCut(p, c1.id, { label: 'イントロ', layers: [paint, chara] })
// C02: 3D(地形・立方体・球・看板)+ ドリーイン
const t3 = newThree()
t3.objects = [newObject3D('landscape'), newObject3D('cube', { pos: [1, 0.5, 0], rot: [0, 30, 0] }), newObject3D('sphere', { pos: [-1, 1, -1], color: '#e85d75' }), newObject3D('cylinder', { pos: [0, 0.5, -2] }), newObject3D('cone', { pos: [2, 0.5, -2] }), newObject3D('billboard', { assetId: 'chara', scale: [1, 2, 1], pos: [0, 1, 1] })]
t3.camera.keys = [
  { id: 'c1', t: 0, pos: [0, 1.6, 8], target: [0, 1, 0], fov: 40, roll: 0, ease: 'inout' },
  { id: 'c2', t: 3, pos: [0, 1.4, 3], target: [0, 1, 0], fov: 30, roll: 0, ease: 'inout' },
]
p = updateCut(p, c2.id, { label: '3D', three: t3 })
// C03: 空(仮表示)
p = updateCut(p, c3.id, { label: 'サビ' })

const store = { get: (id) => (files[id] ? { file: true } : null) }
const data = blenderData(p, store, 8)
fs.mkdirSync(out, { recursive: true })
fs.writeFileSync(path.join(out, 'op_scene.json'), JSON.stringify(data, null, 1))
fs.writeFileSync(path.join(out, 'build_op_scene.py'), BLENDER_SCRIPT)
for (const [id, rel] of Object.entries(data.files)) {
  const f = path.join(out, ...rel.split('/'))
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, files[id].data)
}
console.log('wrote', out)
