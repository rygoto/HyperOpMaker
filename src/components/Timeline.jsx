import { useEffect, useRef } from 'react'
import { beatLength, effectRange, layerRange, snapTime, spanAt } from '../engine/project.js'
import { fmtTime } from '../engine/render.js'
import { useLatest } from '../hooks.js'

/** レイヤー(エフェクト以外)が出ている範囲(曲の頭からの秒)。a: 出る時刻 / media: 動画の素材が終わる時刻 / b: 消える時刻 */
function showRange(project, layer, ls) {
  if (!layer || !ls || layer.type === 'effect') return null
  const dur = project.assets[layer.assetId]?.duration ?? 0
  const a = ls.start + (layer.start ?? 0)
  const end = ls.start + layerRange(layer, ls.end - ls.start).b
  if (layer.type !== 'video') return { a, media: end, b: end }
  const media = dur > 0 ? a + Math.max(0, dur - (layer.offset ?? 0)) : ls.end
  const b = (layer.after ?? 'hold') === 'hide' ? Math.min(media, end) : end
  return { a, media: Math.min(media, b), b }
}

/** エフェクトレイヤーがかかる範囲(曲の頭からの秒)。edge: 長さを変えるためにつかむ側の端 */
function effectSpan(layer, ls) {
  if (!layer || !ls || layer.type !== 'effect') return null
  const r = effectRange(layer, ls.end - ls.start)
  const a = ls.start + r.a
  const b = ls.start + r.b
  return { a, b, edge: layer.anchor === 'tail' ? a : b }
}

/** 色の帯(濃い所ほど色が強い) */
function effectGradient(ctx, layer, x0, x1) {
  const g = ctx.createLinearGradient(x0, 0, x1, 0)
  const col = layer.color || '#ffffff'
  const clear = col + '00'
  const strong = layer.dir === 'in' ? [clear, col] : layer.dir === 'hold' ? [col, col] : [col, clear]
  g.addColorStop(0, strong[0])
  g.addColorStop(1, strong[1])
  return g
}

const RULER = 22
const CUTS = 46
const KEYS = 24
const BAR = 16

/**
 * 曲ベースのタイムライン。
 *   上から 目盛り(拍) / カット / 選んだレイヤーのキー / 波形 / 全体バー
 * 目盛り・波形をタップ / ドラッグで再生位置、カットの境目をドラッグでカットの頭を動かす。
 * 2本指 / ホイールで左右に送る、ピンチ / Ctrl+ホイールで拡大縮小、下の全体バーでも送れる
 */
export default function Timeline({ project, spans, duration, player, peaks, layerSpan, layer, snap, onSeek, onMoveCut, onMoveKey, onMoveLayerStart, onTrimLayer, onEffectLength, onSeal, onSelectCut }) {
  const wrapRef = useRef(null)
  const canvasRef = useRef(null)
  const view = useRef({ left: 0, pps: 40, w: 0, h: 0 })
  const dirty = useRef(true)
  const props = useLatest({ project, spans, duration, peaks, layerSpan, layer, snap, onSeek, onMoveCut, onMoveKey, onMoveLayerStart, onTrimLayer, onEffectLength, onSeal, onSelectCut })

  useEffect(() => {
    dirty.current = true
  }, [project, spans, duration, peaks, layer, layerSpan, snap])

  useEffect(() => {
    // 曲が入ったら全体が見える倍率から
    const w = view.current.w || 800
    view.current.pps = Math.max(8, Math.min(200, (w - 20) / Math.max(1, duration)))
    view.current.left = 0
    dirty.current = true
  }, [duration])

  useEffect(() => {
    const wrap = wrapRef.current
    const fit = () => {
      const { width, height } = wrap.getBoundingClientRect()
      const c = canvasRef.current
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      c.width = Math.round(width * dpr)
      c.height = Math.round(height * dpr)
      c.style.width = `${width}px`
      c.style.height = `${height}px`
      view.current.w = width
      view.current.h = height
      view.current.dpr = dpr
      dirty.current = true
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(wrap)
    return () => ro.disconnect()
  }, [])

  const clampView = () => {
    const v = view.current
    const { duration: d } = props.current
    v.pps = Math.max(2, Math.min(1200, v.pps))
    const maxLeft = Math.max(0, d - (v.w - 40) / v.pps)
    v.left = Math.max(0, Math.min(maxLeft, v.left))
  }

  /* ---------------- 描く ---------------- */
  useEffect(() => {
    let raf = 0
    let lastT = -1
    const ctx = canvasRef.current.getContext('2d')
    const loop = () => {
      raf = requestAnimationFrame(loop)
      const t = player.time()
      const v = view.current
      if (player.playing) {
        // 再生ヘッドが右端に来たらめくる
        const x = (t - v.left) * v.pps
        if (x > v.w - 30 || x < 0) {
          v.left = t - 20 / v.pps
          clampView()
          dirty.current = true
        }
      }
      if (!dirty.current && t === lastT) return
      dirty.current = false
      lastT = t
      draw(ctx, t)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [player])

  const draw = (ctx, t) => {
    const { project: p, spans: sp, duration: d, peaks: pk, layer: ly, layerSpan: ls } = props.current
    const v = view.current
    const { w, h, dpr } = v
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    ctx.fillStyle = '#141519'
    ctx.fillRect(0, 0, w, h)
    const X = (s) => (s - v.left) * v.pps
    const endX = Math.min(w, X(d))
    const waveTop = RULER + CUTS + KEYS
    const waveH = h - waveTop - BAR

    // 拍のグリッド
    const bl = beatLength(p)
    if (bl > 0 && bl * v.pps > 4) {
      const first = Math.floor((v.left - p.beatOffset) / bl)
      for (let n = first; ; n++) {
        const s = p.beatOffset + n * bl
        const x = X(s)
        if (x > endX) break
        if (x < 0) continue
        const bar = ((n % 4) + 4) % 4 === 0
        ctx.fillStyle = bar ? 'rgba(255,255,255,0.13)' : 'rgba(255,255,255,0.05)'
        ctx.fillRect(Math.round(x), RULER, 1, h - RULER - BAR)
        if (bar && bl * 4 * v.pps > 28) {
          ctx.fillStyle = '#7d8190'
          ctx.font = '10px system-ui'
          ctx.fillText(String(Math.floor(n / 4) + 1), x + 3, RULER - 4)
        }
      }
    }

    // 秒の目盛り
    ctx.fillStyle = '#1c1d23'
    ctx.fillRect(0, 0, w, RULER)
    const steps = [1 / 24, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60]
    const step = steps.find((s) => s * v.pps >= 60) ?? 60
    ctx.fillStyle = '#9da1ad'
    ctx.font = '10px ui-monospace, monospace'
    for (let s = Math.floor(v.left / step) * step; X(s) < endX; s += step) {
      const x = X(s)
      if (x < 0) continue
      ctx.fillRect(Math.round(x), RULER - 6, 1, 6)
      ctx.fillText(fmtTime(s, p.fps), x + 3, 11)
    }

    // 波形
    if (pk && pk.length) {
      const mid = waveTop + waveH / 2
      ctx.fillStyle = '#3d7ea6'
      const perSec = 100
      for (let x = 0; x < endX; x++) {
        const s0 = v.left + x / v.pps
        const s1 = v.left + (x + 1) / v.pps
        let m = 0
        for (let i = Math.floor(s0 * perSec); i < Math.min(pk.length, Math.ceil(s1 * perSec)); i++) if (pk[i] > m) m = pk[i]
        const hh = Math.max(1, m * waveH * 0.48)
        ctx.fillRect(x, mid - hh, 1, hh * 2)
      }
    } else {
      ctx.fillStyle = '#5b5f6b'
      ctx.font = '12px system-ui'
      ctx.fillText('曲を読み込むと波形が出ます(曲が無くても、尺を決めてカットを並べられます)', 10, waveTop + waveH / 2)
    }

    // カット
    for (const s of sp) {
      const x0 = X(s.start)
      const x1 = X(s.end)
      if (x1 < 0 || x0 > w) continue
      const c = s.cut
      ctx.fillStyle = c.color
      ctx.globalAlpha = 0.28
      ctx.fillRect(x0, RULER, x1 - x0, CUTS)
      ctx.globalAlpha = 1
      ctx.fillRect(x0, RULER, Math.max(2, Math.min(4, x1 - x0)), CUTS)
      ctx.fillStyle = 'rgba(255,255,255,0.08)'
      ctx.fillRect(x0, RULER + CUTS + KEYS, 1, waveH)
      ctx.save()
      ctx.beginPath()
      ctx.rect(x0 + 5, RULER, Math.max(0, x1 - x0 - 7), CUTS)
      ctx.clip()
      ctx.fillStyle = '#fff'
      ctx.font = '600 13px system-ui'
      const num = `C${String(s.number).padStart(2, '0')}`
      ctx.fillText(num, x0 + 8, RULER + 17)
      // カットの尺(秒.ミリ秒)を右上に小さく。番号とぶつかるほど狭いときは出さない
      const numW = ctx.measureText(num).width
      ctx.font = '10px ui-monospace, monospace'
      const lenText = `${(s.end - s.start).toFixed(3)}s`
      const lenW = ctx.measureText(lenText).width
      if (x1 - x0 - 8 - numW - 14 >= lenW) {
        ctx.fillStyle = '#b9bcc6'
        ctx.fillText(lenText, x1 - 6 - lenW, RULER + 16)
      }
      ctx.font = '11px system-ui'
      ctx.fillStyle = '#d4d6dd'
      const icons = (c.replace ? '🎞' : '') + (c.three?.enabled ? '🧊' : '') + (c.layers.length ? `▤${c.layers.length}` : '')
      ctx.fillText(`${c.label || ''} ${icons}`.trim(), x0 + 8, RULER + 35)
      ctx.restore()
    }
    // オーバーラップとエフェクト(カットの帯の下に、かかっている範囲を細く出す)
    const strip = (a, b, fill) => {
      if (b < 0 || a > w) return
      const y = RULER + CUTS - 6
      ctx.fillStyle = fill
      ctx.fillRect(a, y, Math.max(2, b - a), 5)
      ctx.strokeStyle = 'rgba(128,128,128,0.8)'
      ctx.lineWidth = 1
      ctx.strokeRect(a + 0.5, y + 0.5, Math.max(2, b - a) - 1, 4)
    }
    for (const s of sp) {
      const tr = s.cut.transition
      if (tr?.type === 'dissolve' && s.index > 0) {
        const a = X(s.start)
        const b = X(Math.min(s.end, s.start + (tr.duration ?? 0.5)))
        const g = ctx.createLinearGradient(a, 0, b, 0)
        g.addColorStop(0, sp[s.index - 1].cut.color)
        g.addColorStop(1, s.cut.color)
        strip(a, b, g)
      }
      for (const l of s.cut.layers) {
        if (l.type !== 'effect' || !l.visible) continue
        const r = effectSpan(l, s)
        strip(X(r.a), X(r.b), effectGradient(ctx, l, X(r.a), X(r.b)))
      }
    }
    // 尺の終わりより後ろ
    if (endX < w) {
      ctx.fillStyle = 'rgba(0,0,0,0.45)'
      ctx.fillRect(endX, 0, w - endX, h)
    }

    // キー
    ctx.fillStyle = '#18191e'
    ctx.fillRect(0, RULER + CUTS, w, KEYS)
    if (ly && ls) {
      ctx.fillStyle = 'rgba(79,179,217,0.12)'
      ctx.fillRect(X(ls.start), RULER + CUTS, X(ls.end) - X(ls.start), KEYS)
      const er = effectSpan(ly, ls)
      if (er) {
        // エフェクトのかかる範囲。カットの中側の端(黄色)をドラッグで長さを変える
        const y0 = RULER + CUTS + 4
        ctx.fillStyle = effectGradient(ctx, ly, X(er.a), X(er.b))
        ctx.fillRect(X(er.a), y0, X(er.b) - X(er.a), KEYS - 8)
        ctx.strokeStyle = 'rgba(160,160,170,0.9)'
        ctx.lineWidth = 1
        ctx.strokeRect(X(er.a) + 0.5, y0 + 0.5, X(er.b) - X(er.a) - 1, KEYS - 9)
        ctx.fillStyle = '#ffd25e'
        ctx.fillRect(X(er.edge) - 2, RULER + CUTS, 4, KEYS)
      }
      const vr = showRange(p, ly, ls)
      if (vr) {
        // 出ている範囲。左右の端をドラッグで出す / 消す時刻を変える(動画は濃い所が素材の再生中、薄い所は終わったあと)
        const y0 = RULER + CUTS + 4
        const a = Math.max(vr.a, ls.start)
        ctx.fillStyle = ly.type === 'video' ? 'rgba(232,93,117,0.55)' : 'rgba(79,179,217,0.45)'
        if (vr.media > a) ctx.fillRect(X(a), y0, X(Math.min(vr.media, ls.end)) - X(a), KEYS - 8)
        if (vr.b > vr.media) {
          ctx.fillStyle = 'rgba(232,93,117,0.22)'
          ctx.fillRect(X(Math.max(a, vr.media)), y0, X(Math.min(vr.b, ls.end)) - X(Math.max(a, vr.media)), KEYS - 8)
        }
        ctx.fillStyle = ly.type === 'video' ? '#ff8fa3' : '#8fd6f0'
        const sx = X(vr.a)
        const ex = X(vr.b)
        ctx.fillRect(ex - 2, RULER + CUTS, 3, KEYS)
        ctx.beginPath()
        ctx.moveTo(ex - 2, RULER + CUTS)
        ctx.lineTo(ex - 9, RULER + CUTS)
        ctx.lineTo(ex - 2, RULER + CUTS + 7)
        ctx.fill()
        ctx.fillRect(sx - 1, RULER + CUTS, 3, KEYS)
        ctx.beginPath()
        ctx.moveTo(sx + 2, RULER + CUTS)
        ctx.lineTo(sx + 9, RULER + CUTS)
        ctx.lineTo(sx + 2, RULER + CUTS + 7)
        ctx.fill()
      }
      ctx.fillStyle = '#ffd25e'
      for (const k of ly.keys) {
        const x = X(ls.start + k.t)
        const y = RULER + CUTS + KEYS / 2
        ctx.beginPath()
        ctx.moveTo(x, y - 6)
        ctx.lineTo(x + 6, y)
        ctx.lineTo(x, y + 6)
        ctx.lineTo(x - 6, y)
        ctx.closePath()
        ctx.fill()
      }
    }

    // 全体バー
    ctx.fillStyle = '#1c1d23'
    ctx.fillRect(0, h - BAR, w, BAR)
    if (d > 0) {
      const a = (v.left / d) * w
      const b = Math.min(w, ((v.left + v.w / v.pps) / d) * w)
      ctx.fillStyle = '#3a3d48'
      ctx.fillRect(a, h - BAR + 2, Math.max(8, b - a), BAR - 4)
      for (const s of sp) {
        ctx.fillStyle = s.cut.color
        ctx.fillRect((s.start / d) * w, h - BAR, 1, BAR)
      }
      ctx.fillStyle = '#fff'
      ctx.fillRect((t / d) * w, h - BAR, 2, BAR)
    }

    // 再生ヘッド
    const px = X(t)
    ctx.fillStyle = '#ff5a5a'
    ctx.fillRect(Math.round(px) - 1, 0, 2, h - BAR)
    ctx.beginPath()
    ctx.moveTo(px - 6, 0)
    ctx.lineTo(px + 6, 0)
    ctx.lineTo(px, 8)
    ctx.fill()

    // 再生ヘッドの横に、いまのカットの頭からの時間(秒.ミリ秒)
    const cur = spanAt(sp, t)
    if (cur && px >= 0 && px <= w) {
      ctx.font = '10px ui-monospace, monospace'
      const label = `C${String(cur.number).padStart(2, '0')} +${(t - cur.start).toFixed(3)}s`
      const lw = ctx.measureText(label).width + 8
      // 右に収まらなければ左側に出す
      const lx = px + 8 + lw <= w ? px + 8 : px - 8 - lw
      ctx.fillStyle = 'rgba(20,21,25,0.9)'
      ctx.fillRect(lx, 2, lw, RULER - 5)
      ctx.fillStyle = '#ff8a8a'
      ctx.fillText(label, lx + 4, 14)
    }
  }

  /* ---------------- 操作 ---------------- */
  const pointers = useRef(new Map())
  const drag = useRef(null)

  const pos = (e) => {
    const r = canvasRef.current.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top]
  }
  const timeAt = (x) => view.current.left + x / view.current.pps

  const onPointerDown = (e) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    const [x, y] = pos(e)
    pointers.current.set(e.pointerId, [x, y])
    const v = view.current
    const P = props.current
    // 指は太いので、境目やキーをつかめる幅を広げる
    const grab = e.pointerType === 'touch' ? 16 : e.pointerType === 'pen' ? 10 : 7
    if (pointers.current.size === 2) {
      const pts = [...pointers.current.values()]
      drag.current = { type: 'pinch', pts, left: v.left, pps: v.pps }
      return
    }
    if (pointers.current.size > 2) return
    if (y > v.h - BAR) {
      drag.current = { type: 'bar' }
      v.left = (x / v.w) * P.duration - v.w / v.pps / 2
      clampView()
      dirty.current = true
      return
    }
    if (y >= RULER && y < RULER + CUTS) {
      // カットの境目(先頭のカット以外)
      const hitEdge = P.spans.slice(1).find((s) => Math.abs((s.start - v.left) * v.pps - x) < grab)
      if (hitEdge) {
        drag.current = { type: 'cut', id: hitEdge.cut.id, key: `cut-${Date.now()}` }
        return
      }
      const s = spanAt(P.spans, timeAt(x))
      if (s) P.onSelectCut(s)
      drag.current = { type: 'none' }
      return
    }
    if (y >= RULER + CUTS && y < RULER + CUTS + KEYS && P.layer && P.layerSpan) {
      // 帯の左右の端(出す / 消す時刻)。キーと重なっているときは、上の三角のあたりなら端、下ならキー
      const vr = showRange(P.project, P.layer, P.layerSpan)
      const tx = timeAt(x)
      let edge = null
      if (vr) {
        const da = Math.abs((vr.a - v.left) * v.pps - x)
        const db = Math.abs((vr.b - v.left) * v.pps - x)
        if (Math.min(da, db) < grab) {
          const side = da < db || (da === db && tx < vr.a) ? 'start' : 'end'
          const at = side === 'start' ? vr.a : vr.b
          // 端を押しただけのときは、その端の(消える前の)コマへ
          edge = { type: 'trim', edge: side, grabOff: tx - at, x0: x, key: `trim-${Date.now()}`, moved: false, t: side === 'start' ? at : at - 1 / P.project.fps }
        }
      }
      if (edge && y < RULER + CUTS + 9) {
        drag.current = edge
        return
      }
      const k = P.layer.keys.find((k) => Math.abs((P.layerSpan.start + k.t - v.left) * v.pps - x) < grab)
      if (k) {
        drag.current = { type: 'key', id: k.id, key: `key-${Date.now()}`, moved: false, t: P.layerSpan.start + k.t }
        return
      }
      // エフェクトの端(長さを変える)
      const er = effectSpan(P.layer, P.layerSpan)
      if (er && Math.abs((er.edge - v.left) * v.pps - x) < grab) {
        drag.current = { type: 'fxlen', key: `fxlen-${Date.now()}`, moved: false, t: er.edge }
        return
      }
      if (edge) {
        drag.current = edge
        return
      }
      // 帯の真ん中(長さはそのままずらす)。カットいっぱいに出ている画像・ペイントはずらしようがないので再生位置の移動にする
      const full = P.layer.type !== 'video' && !(P.layer.start > 0) && P.layer.showLen == null
      if (vr && !full && tx >= Math.max(vr.a, P.layerSpan.start) && tx <= vr.b) {
        drag.current = { type: 'lstart', grabOff: tx - vr.a, x0: x, key: `lstart-${Date.now()}`, moved: false, t: tx }
        return
      }
    }
    drag.current = { type: 'seek' }
    P.onSeek(Math.max(0, Math.min(P.duration, timeAt(x))))
  }

  const onPointerMove = (e) => {
    if (!pointers.current.has(e.pointerId)) return
    const [x, y] = pos(e)
    pointers.current.set(e.pointerId, [x, y])
    const d = drag.current
    if (!d) return
    const v = view.current
    const P = props.current
    if (d.type === 'pinch') {
      const now = [...pointers.current.values()]
      if (now.length < 2) return
      const d0 = Math.abs(d.pts[1][0] - d.pts[0][0]) || 1
      const d1 = Math.abs(now[1][0] - now[0][0]) || 1
      const m0 = (d.pts[0][0] + d.pts[1][0]) / 2
      const m1 = (now[0][0] + now[1][0]) / 2
      const anchor = d.left + m0 / d.pps
      v.pps = d.pps * Math.min(4, Math.max(0.25, d1 / d0))
      v.left = anchor - m1 / v.pps
      clampView()
      dirty.current = true
    } else if (d.type === 'bar') {
      v.left = (x / v.w) * P.duration - v.w / v.pps / 2
      clampView()
      dirty.current = true
    } else if (d.type === 'seek') {
      P.onSeek(Math.max(0, Math.min(P.duration, timeAt(x))))
    } else if (d.type === 'cut') {
      let t = timeAt(x)
      if (P.snap && !e.altKey) t = snapTime(P.project, t)
      P.onMoveCut(d.id, t, d.key)
    } else if (d.type === 'trim') {
      if (!d.moved && Math.abs(x - d.x0) < 3) return
      let at = timeAt(x) - d.grabOff
      if (P.snap && !e.altKey) at = snapTime(P.project, at)
      d.moved = true
      P.onTrimLayer(d.edge, at - P.layerSpan.start, d.key)
    } else if (d.type === 'lstart') {
      if (!d.moved && Math.abs(x - d.x0) < 3) return
      let at = timeAt(x) - d.grabOff
      if (P.snap && !e.altKey) at = snapTime(P.project, at)
      d.moved = true
      P.onMoveLayerStart(at - P.layerSpan.start, d.key)
    } else if (d.type === 'fxlen') {
      let t = timeAt(x)
      if (P.snap && !e.altKey) t = snapTime(P.project, t)
      const ls = P.layerSpan
      d.moved = true
      P.onEffectLength(P.layer.anchor === 'tail' ? ls.end - t : t - ls.start, d.key)
    } else if (d.type === 'key') {
      let t = timeAt(x)
      if (P.snap && !e.altKey) t = snapTime(P.project, t, { beats: false })
      d.moved = true
      P.onMoveKey(d.id, t - P.layerSpan.start, d.key)
    }
  }

  const onPointerUp = (e) => {
    pointers.current.delete(e.pointerId)
    const d = drag.current
    if (pointers.current.size === 0) {
      const held = d?.type === 'key' || d?.type === 'lstart' || d?.type === 'trim' || d?.type === 'fxlen'
      if (d?.type === 'cut' || (held && d.moved)) props.current.onSeal()
      if (held && !d.moved) props.current.onSeek(Math.max(0, d.t))
      drag.current = null
    }
  }

  useEffect(() => {
    const c = canvasRef.current
    const onWheel = (e) => {
      e.preventDefault()
      const v = view.current
      if (e.ctrlKey || e.metaKey) {
        const [x] = pos(e)
        const anchor = v.left + x / v.pps
        v.pps *= Math.exp(-e.deltaY * 0.004)
        clampView()
        v.left = anchor - x / v.pps
      } else {
        v.left += (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / v.pps
      }
      clampView()
      dirty.current = true
    }
    c.addEventListener('wheel', onWheel, { passive: false })
    return () => c.removeEventListener('wheel', onWheel)
  }, [])

  return (
    <div className="timeline" ref={wrapRef}>
      <canvas ref={canvasRef} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} />
    </div>
  )
}
