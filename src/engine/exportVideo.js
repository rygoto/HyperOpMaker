/**
 * MP4 書き出し(WebCodecs + mediabunny)。音は曲だけ(差し替え動画の音は入れない)。
 * 差し替え / レイヤーの動画は <video> をシークせず、mediabunny でデコードしたコマを使う
 * (シークだとコマが間に合わずに止まったり黒くなったりするため。PiyopiyoToonz と同じやり方)。
 */
import {
  ALL_FORMATS,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  CanvasSink,
  CanvasSource,
  EncodedPacketSink,
  Input,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  QUALITY_VERY_HIGH,
  canEncodeAudio,
  canEncodeVideo,
} from 'mediabunny'
import { drawFrame } from './render.js'
import { layerMediaTime, spanAt, transitionAt } from './project.js'

const even = (n) => Math.max(2, Math.round(n / 2) * 2)

function aborted(signal) {
  if (signal?.aborted) {
    const e = new Error('書き出しをやめました')
    e.name = 'AbortError'
    throw e
  }
}

/** 各コマで、どの動画素材のどの時刻が要るか */
function videoTimes(project, spans, store, total, fps, from) {
  const map = new Map() // assetId → times[]
  const need = (id, i, time) => {
    const item = store.get(id)
    if (!item || item.kind !== 'video') return
    if (!map.has(id)) map.set(id, new Array(total).fill(null))
    const dur = item.duration || 0
    map.get(id)[i] = Math.min(Math.max(0, time), Math.max(0, dur - 0.01)) + 0.002
  }
  const needCut = (span, i, t) => {
    const local = t - span.start
    const c = span.cut
    if (c.replace?.assetId) need(c.replace.assetId, i, (c.replace.offset ?? 0) + local)
    for (const l of c.layers) {
      if (!l.visible || l.type !== 'video') continue
      const mt = layerMediaTime(l, local, store.get(l.assetId)?.duration ?? 0)
      if (mt != null) need(l.assetId, i, mt)
    }
  }
  for (let i = 0; i < total; i++) {
    const t = from + i / fps
    const span = spanAt(spans, t)
    if (!span) continue
    // オーバーラップ中は前のカットの動画も要る(同じ素材を両方で使うときは今のカットが勝つ)
    const under = transitionAt(spans, t)?.under?.span
    if (under) needCut(under, i, t)
    needCut(span, i, t)
  }
  return map
}

async function openReader(file, times) {
  let input = null
  try {
    input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
    const track = await input.getPrimaryVideoTrack()
    if (!track || !(await track.canDecode())) {
      input.dispose()
      return null
    }
    // alpha: 透過動画(VP9 アルファの WebM など)を重ねたとき、黒い背景にならないように
    const sink = new CanvasSink(track, { poolSize: 0, alpha: true })
    // 頭は「最初のキーフレームの表示時刻」に寄せる。
    // - 最初のコマの時刻が 0 より後ろの動画(エンコーダによってよくある)だと、頭のコマが取れずに抜ける
    // - 切り出した動画などには、キーフレームより表示時刻が前なのに、その前の(もう無い)コマを参照する
    //   先行コマ(open GOP の B フレーム)が入っていることがある。これを取るとノイズの絵になる
    //   (ブラウザの <video> は隠すので、プレビューでは見えない)
    const first = (await track.getFirstTimestamp().catch(() => 0)) || 0
    const key = await new EncodedPacketSink(track).getFirstKeyPacket({ metadataOnly: true }).catch(() => null)
    const head = Math.max(first, key?.timestamp ?? first)
    const gen = sink.canvasesAtTimestamps(times.filter((t) => t != null).map((t) => Math.max(t, head)))
    const transparent = await track.canBeTransparent().catch(() => false)
    let last = null
    return {
      transparent,
      async at(i) {
        if (times[i] == null) return last
        const { value } = await gen.next()
        if (value?.canvas) last = value.canvas
        return last
      },
      async close() {
        await gen.return?.()
        input.dispose()
      },
    }
  } catch {
    input?.dispose()
    return null
  }
}

/** 曲の from〜to を切り出した AudioBuffer(無ければ null) */
function sliceMusic(buffer, from, to, volume = 1) {
  if (!buffer) return null
  const sr = buffer.sampleRate
  const len = Math.max(1, Math.round((to - from) * sr))
  const out = new AudioBuffer({ length: len, numberOfChannels: buffer.numberOfChannels, sampleRate: sr })
  const s = Math.round(from * sr)
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const src = buffer.getChannelData(ch).subarray(s, s + len)
    const dst = out.getChannelData(ch)
    for (let i = 0; i < src.length; i++) dst[i] = src[i] * volume
  }
  return out
}

/**
 * opts: project, spans, store, three, from, to, scale(0〜1、解像度の縮小), placeholder, music(AudioBuffer), onProgress, signal
 */
export async function exportMp4(opts) {
  const { project: p, spans, store, three, from = 0, to, scale = 1, placeholder = true, music, volume = 1, onProgress, signal } = opts
  const fps = p.fps
  const W = even(p.width * scale)
  const H = even(p.height * scale)
  if (typeof VideoEncoder === 'undefined' || !(await canEncodeVideo('avc', { width: W, height: H, quality: QUALITY_HIGH }))) {
    throw new Error('このブラウザでは MP4 の書き出し(H.264 エンコード)ができません。Chrome / Edge / 新しい Safari をお使いください')
  }
  const total = Math.max(1, Math.round((to - from) * fps))
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d', { alpha: false })

  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() })
  const video = new CanvasSource(canvas, { codec: 'avc', quality: QUALITY_HIGH })
  output.addVideoTrack(video, { frameRate: fps })
  const audio = sliceMusic(music, from, to, volume)
  let audioSource = null
  if (audio && (await canEncodeAudio('aac'))) {
    audioSource = new AudioBufferSource({ codec: 'aac', quality: QUALITY_HIGH })
    output.addAudioTrack(audioSource)
  }
  await output.start()

  const readers = new Map()
  for (const [id, times] of videoTimes(p, spans, store, total, fps, from)) {
    const r = await openReader(store.get(id).file, times)
    if (r) readers.set(id, r)
  }
  const frames = new Map()
  const getVideo = (item) => frames.get(item.id) ?? null

  try {
    for (let i = 0; i < total; i++) {
      aborted(signal)
      frames.clear()
      for (const [id, r] of readers) {
        const c = await r.at(i)
        if (c) frames.set(id, c)
      }
      const t = from + i / fps
      drawFrame(ctx, { project: p, spans, t, store, width: W, height: H, three, getVideo, placeholder })
      await video.add(i / fps, 1 / fps, { keyFrame: i % (fps * 2) === 0 })
      if (i % 3 === 0) onProgress?.(i + 1, total, '映像を書き出し中…')
    }
  } finally {
    for (const r of readers.values()) await r.close().catch(() => {})
  }
  if (audioSource) {
    onProgress?.(total, total, '曲を載せています…')
    await audioSource.add(audio)
  }
  aborted(signal)
  await output.finalize()
  return { blob: new Blob([output.target.buffer], { type: 'video/mp4' }), noAudio: !!audio && !audioSource }
}

/**
 * total コマ(fps)の絵を、音なしの MP4 にする。draw(ctx, i, W, H) が i コマ目を描く。
 * 編集ソフトに渡す素材用なので画質は高め、キーフレームは細かめ(スクラブが重くならないように)
 */
async function encodeFrames({ width, height, fps, total, draw, onProgress, signal }) {
  let W = even(width)
  let H = even(height)
  const can = (w, h) => canEncodeVideo('avc', { width: w, height: h, quality: QUALITY_VERY_HIGH })
  if (typeof VideoEncoder === 'undefined') throw new Error('このブラウザでは動画の切り抜き(H.264 エンコード)ができません。Chrome / Edge / 新しい Safari をお使いください')
  if (!(await can(W, H))) {
    // 大きすぎてエンコードできないときは、長辺を 3840 に縮める
    const k = Math.min(1, 3840 / Math.max(W, H))
    W = even(W * k)
    H = even(H * k)
    if (!(await can(W, H))) throw new Error('この大きさの動画は、このブラウザではエンコードできません')
  }
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d', { alpha: false })
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() })
  const video = new CanvasSource(canvas, { codec: 'avc', quality: QUALITY_VERY_HIGH })
  output.addVideoTrack(video, { frameRate: fps })
  await output.start()
  try {
    for (let i = 0; i < total; i++) {
      aborted(signal)
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, W, H)
      await draw(ctx, i, W, H)
      await video.add(i / fps, 1 / fps, { keyFrame: i % Math.max(1, Math.round(fps / 2)) === 0 })
      if (i % 5 === 0) onProgress?.(i + 1, total)
    }
    await output.finalize()
  } catch (e) {
    await output.cancel().catch(() => {})
    throw e
  }
  return { blob: new Blob([output.target.buffer], { type: 'video/mp4' }), width: W, height: H }
}

/**
 * 動画素材から、使っているところだけを切り抜いた MP4 を作る。
 * times … 出力の各コマで使う、素材の秒(くり返し・最後のコマで止める、もこの並びで表す)
 */
export async function bakeVideoClip(item, times, { fps, onProgress, signal }) {
  const dur = item.duration || 0
  const reader = await openReader(item.file, times.map((t) => Math.min(Math.max(0, t), Math.max(0, dur - 0.01)) + 0.002))
  if (!reader) throw new Error(`動画を切り抜けませんでした: ${item.file.name}`)
  try {
    const r = await encodeFrames({
      width: item.width, height: item.height, fps, total: times.length, onProgress, signal,
      draw: async (ctx, i, W, H) => {
        const c = await reader.at(i)
        if (c) ctx.drawImage(c, 0, 0, W, H)
      },
    })
    return { ...r, transparent: reader.transparent }
  } finally {
    await reader.close().catch(() => {})
  }
}

/** 3D レイアウトを MP4 にする。locals … 各コマの、カット頭からの秒 */
export function bakeThreeClip(three, setup, store, locals, { width, height, fps, onProgress, signal }) {
  return encodeFrames({
    width, height, fps, total: locals.length, onProgress, signal,
    draw: (ctx, i, W, H) => {
      const c = three.render(setup, locals[i], W, H, store)
      if (c) ctx.drawImage(c, 0, 0, W, H)
    },
  })
}

/** 今のコマを PNG にする(生成 AI などへ渡す下絵・レイアウト用) */
export async function exportPng(opts) {
  const { project: p, spans, store, three, t, placeholder = false, getVideo } = opts
  const canvas = document.createElement('canvas')
  canvas.width = p.width
  canvas.height = p.height
  const ctx = canvas.getContext('2d')
  drawFrame(ctx, { project: p, spans, t, store, width: p.width, height: p.height, three, getVideo, placeholder })
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
}
