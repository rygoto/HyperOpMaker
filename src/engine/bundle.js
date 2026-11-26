/**
 * 素材ごと1つにまとめたプロジェクトファイル(.opm)。PiyopiyoToonz の .piyo と同じ作りで、
 * 中身はただの無圧縮 ZIP:
 *   project.json     … プロジェクト(カット・レイヤー・3D・モーション)
 *   assets/<id>/名前  … 曲・画像・動画・ペイント(PNG)の実物
 * 拡張子を .zip に変えれば普通に展開して素材を取り出せる。
 * iPad でも「ファイル」アプリに保存 / から開くだけで、そのまま続きができる。
 */
import { readZip, writeZip } from './zip.js'
import { pruneAssets, parseProject } from './project.js'

export const BUNDLE_EXT = 'opm'
const PROJECT_ENTRY = 'project.json'

export const isBundleFile = (file) => /\.(opm|zip)$/i.test(file?.name ?? '')

function safeName(name) {
  return String(name ?? 'file').replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '').trim() || 'file'
}

/** プロジェクトと素材の置き場から .opm の Blob を作る */
export async function packProject(project, store, { onProgress } = {}) {
  const p = pruneAssets(project)
  const entries = []
  const missing = []
  const assets = {}
  for (const [id, meta] of Object.entries(p.assets)) {
    const item = store.get(id)
    if (!item) {
      missing.push(meta.name)
      continue
    }
    const entry = `assets/${id}/${safeName(meta.name)}`
    assets[id] = { ...meta, entry }
    entries.push({ name: entry, blob: item.file })
  }
  const doc = { ...p, assets, savedAt: new Date().toISOString() }
  entries.unshift({ name: PROJECT_ENTRY, blob: new Blob([JSON.stringify(doc, null, 1)], { type: 'application/json' }) })
  try {
    const blob = await writeZip(entries, { onProgress })
    return { blob, missing }
  } catch (e) {
    if (e?.name === 'NotReadableError' || e?.name === 'NotFoundError') {
      throw new Error('読み込んだ素材の一部が元の場所から動いたか消えたため、まとめられませんでした')
    }
    throw e
  }
}

/** .opm を開いて { project, files: Map(id → File) } を返す */
export async function unpackProject(blob) {
  const entries = await readZip(blob)
  const pj = entries.get(PROJECT_ENTRY)
  if (!pj) throw new Error('OP Maker のプロジェクトファイルではありません')
  const project = parseProject(await pj.text())
  const files = new Map()
  for (const [id, meta] of Object.entries(project.assets)) {
    const part = meta.entry && entries.get(meta.entry)
    if (!part) continue
    files.set(id, new File([part], meta.name, { type: part.type || guessMime(meta) }))
  }
  return { project, files }
}

function guessMime(meta) {
  const ext = String(meta.name).split('.').pop().toLowerCase()
  const table = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
    mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4',
    mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', ogg: 'audio/ogg',
  }
  return table[ext] ?? ''
}
