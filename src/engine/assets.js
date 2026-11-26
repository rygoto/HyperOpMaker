/**
 * 素材の実物(File)と、描くための要素(img / video)・音声のデコード結果を持つ置き場。
 * プロジェクトの JSON には id と名前だけを書き、実物はここに置く。
 */
import { uid } from './ids.js'

const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif']
const VIDEO_EXT = ['mp4', 'webm', 'mov', 'm4v', 'ogv']
const AUDIO_EXT = ['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'oga']

export const IMAGE_ACCEPT = IMAGE_EXT.map((e) => '.' + e).join(',')
export const VIDEO_ACCEPT = VIDEO_EXT.map((e) => '.' + e).join(',')
export const AUDIO_ACCEPT = AUDIO_EXT.map((e) => '.' + e).join(',') + ',audio/*'
export const VISUAL_ACCEPT = IMAGE_ACCEPT + ',' + VIDEO_ACCEPT

export function extOf(name) {
  const i = name.lastIndexOf('.')
  return i < 0 ? '' : name.slice(i + 1).toLowerCase()
}

export function kindOf(file) {
  const type = file.type || ''
  if (type.startsWith('image/')) return 'image'
  if (type.startsWith('video/')) return 'video'
  if (type.startsWith('audio/')) return 'audio'
  const ext = extOf(file.name)
  if (IMAGE_EXT.includes(ext)) return 'image'
  if (VIDEO_EXT.includes(ext)) return 'video'
  if (AUDIO_EXT.includes(ext)) return 'audio'
  return 'unknown'
}

let audioCtx = null
export function getAudioContext() {
  if (!audioCtx) {
    const Ctor = window.AudioContext || window.webkitAudioContext
    audioCtx = new Ctor()
  }
  return audioCtx
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('画像を読めませんでした'))
    img.src = url
  })
}

function loadVideo(url) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video')
    v.muted = true // 差し替え動画の音は使わない
    v.playsInline = true
    v.setAttribute('playsinline', '')
    v.preload = 'auto'
    v.crossOrigin = 'anonymous'
    v.onloadeddata = () => resolve(v)
    v.onerror = () => reject(new Error('動画を読めませんでした'))
    v.src = url
    v.load()
  })
}

/** 音声を全部デコードして、波形の山(peaks)も作る */
async function loadAudio(file) {
  const ctx = getAudioContext()
  const data = await file.arrayBuffer()
  const buffer = await new Promise((resolve, reject) => {
    // Safari の古い版は Promise 版が無い
    const p = ctx.decodeAudioData(data, resolve, reject)
    if (p?.then) p.then(resolve, reject)
  })
  return { buffer, peaks: makePeaks(buffer, 100) }
}

/** 1 秒あたり perSec 個の、絶対値の最大(0〜1)。波形を描くのに使う */
export function makePeaks(buffer, perSec = 100) {
  const n = Math.max(1, Math.ceil(buffer.duration * perSec))
  const out = new Float32Array(n)
  const step = buffer.sampleRate / perSec
  for (let ch = 0; ch < Math.min(2, buffer.numberOfChannels); ch++) {
    const d = buffer.getChannelData(ch)
    for (let i = 0; i < n; i++) {
      const s = Math.floor(i * step)
      const e = Math.min(d.length, Math.floor((i + 1) * step))
      let m = out[i]
      for (let j = s; j < e; j += 4) {
        const v = d[j] < 0 ? -d[j] : d[j]
        if (v > m) m = v
      }
      out[i] = m
    }
  }
  return out
}

export class AssetStore {
  constructor() {
    this.items = new Map() // id → { id, file, url, kind, el, width, height, duration, buffer, peaks }
    this.listeners = new Set()
  }

  get(id) {
    return id ? this.items.get(id) ?? null : null
  }

  has(id) {
    return this.items.has(id)
  }

  subscribe(fn) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  emit() {
    for (const fn of this.listeners) fn()
  }

  /**
   * File を取り込んで { meta, item } を返す。meta はプロジェクトの assets に書く分。
   * id を渡すと、その id で登録する(開き直したとき)
   */
  async add(file, { id = uid('as'), path } = {}) {
    const kind = kindOf(file)
    if (kind === 'unknown') throw new Error(`扱えない形式です: ${file.name}`)
    const url = URL.createObjectURL(file)
    const item = { id, file, url, kind, el: null, width: 0, height: 0, duration: 0, buffer: null, peaks: null }
    try {
      if (kind === 'image') {
        item.el = await loadImage(url)
        item.width = item.el.naturalWidth
        item.height = item.el.naturalHeight
      } else if (kind === 'video') {
        item.el = await loadVideo(url)
        item.width = item.el.videoWidth
        item.height = item.el.videoHeight
        item.duration = Number.isFinite(item.el.duration) ? item.el.duration : 0
      } else {
        const { buffer, peaks } = await loadAudio(file)
        item.buffer = buffer
        item.peaks = peaks
        item.duration = buffer.duration
      }
    } catch (e) {
      URL.revokeObjectURL(url)
      throw new Error(`${file.name}: ${e.message}`)
    }
    const old = this.items.get(id)
    if (old) URL.revokeObjectURL(old.url)
    this.items.set(id, item)
    this.emit()
    const meta = { id, name: file.name, kind, path: path || file.name, width: item.width, height: item.height, duration: item.duration }
    return { meta, item }
  }

  /** ペイントのような、アプリの中で作った絵を PNG として置き換え登録する */
  async putImageBlob(id, blob, name) {
    const file = new File([blob], name, { type: 'image/png' })
    return this.add(file, { id })
  }

  remove(id) {
    const old = this.items.get(id)
    if (!old) return
    URL.revokeObjectURL(old.url)
    if (old.el?.tagName === 'VIDEO') old.el.removeAttribute('src')
    this.items.delete(id)
    this.emit()
  }

  clear() {
    for (const id of [...this.items.keys()]) this.remove(id)
  }
}
