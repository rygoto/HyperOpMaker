import { useEffect, useRef } from 'react'
import { drawFrame, layerCorners, pointInPoly } from '../engine/render.js'
import { layerMediaTime, layerPose, spanAt } from '../engine/project.js'
import { useLatest } from '../hooks.js'

const MAX_PREVIEW_W = 1600

/** プレビュー用: <video> を再生位置に合わせる(音は出さない) */
function syncVideo(item, time, playing, fps, onSeeked) {
  const v = item.el
  const dur = item.duration || v.duration || 0
  const target = Math.min(Math.max(0, time), Math.max(0, dur - 0.05))
  if (playing && time < dur) {
    if (v.paused) v.play().catch(() => {})
    if (Math.abs(v.currentTime - target) > 0.25) v.currentTime = target
  } else {
    if (!v.paused) v.pause()
    if (Math.abs(v.currentTime - target) > 0.5 / fps) {
      v.currentTime = target
      // 止まっているときはシークが終わってから絵が変わるので、終わったら描き直す(古いコマが残らないように)
      if (onSeeked) v.addEventListener('seeked', onSeeked, { once: true })
    }
  }
  return v
}

const PREROLL = 1 // 秒。これだけ前から、次に出る動画を頭の位置で待たせる

/**
 * 再生中、もうすぐ出る動画(次のカットの差し替え・動画レイヤー、このカットで途中から出る動画レイヤー)を
 * 前もって出る位置へシークしておく。しないと、出た瞬間は前に止めた位置のコマが一瞬映る
 */
function preroll(spans, span, t, store, used, fps) {
  const ready = (assetId, time) => {
    if (!assetId || used.has(assetId)) return // 今使っている動画は動かさない
    const item = store.get(assetId)
    if (item?.kind !== 'video') return
    const v = item.el
    const target = Math.min(Math.max(0, time), Math.max(0, (item.duration || v.duration || 0) - 0.05))
    if (!v.paused) v.pause()
    if (!v.seeking && Math.abs(v.currentTime - target) > 0.5 / fps) v.currentTime = target
  }
  const layersOf = (s, local) => {
    for (const l of s.cut.layers) {
      if (!l.visible || l.type !== 'video') continue
      const at = l.start ?? 0
      if (at >= local - 1e-6 && at - local <= PREROLL) ready(l.assetId, l.offset ?? 0)
    }
  }
  layersOf(span, t - span.start)
  const next = spans[span.index + 1]
  if (next && next.start - t <= PREROLL) {
    if (next.cut.replace?.assetId) ready(next.cut.replace.assetId, next.cut.replace.offset ?? 0)
    layersOf(next, 0)
  }
}

/**
 * プレビュー。選んだレイヤーはドラッグで移動、2本指(ピンチ / ひねり)・ホイールで拡大縮小と回転。
 * 動かすとき、キーのあるレイヤーは再生位置にキーを打つ(自動キー)
 */
export default function Stage({ project, spans, player, store, three, storeVersion, selectedLayerId, onSelectLayer, onPose, onSeal, autoKey }) {
  const wrapRef = useRef(null)
  const canvasRef = useRef(null)
  const props = useLatest({ project, spans, store, three, selectedLayerId, onSelectLayer, onPose, onSeal, autoKey })
  const dirty = useRef(true)
  const size = useRef({ w: 0, h: 0, css: 0 })
  const lastT = useRef(-1)
  const active = useRef(new Set())

  useEffect(() => {
    dirty.current = true
  }, [project, spans, storeVersion, selectedLayerId])

  // 大きさ合わせ
  useEffect(() => {
    const wrap = wrapRef.current
    const fit = () => {
      const { width, height } = wrap.getBoundingClientRect()
      const ar = project.width / project.height
      let w = width
      let h = w / ar
      if (h > height) {
        h = height
        w = h * ar
      }
      const c = canvasRef.current
      c.style.width = `${Math.floor(w)}px`
      c.style.height = `${Math.floor(h)}px`
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      const pw = Math.min(MAX_PREVIEW_W, Math.round(w * dpr))
      c.width = pw
      c.height = Math.round(pw / ar)
      size.current = { w: c.width, h: c.height, css: w }
      dirty.current = true
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(wrap)
    return () => ro.disconnect()
  }, [project.width, project.height])

  // 描画ループ
  useEffect(() => {
    let raf = 0
    const ctx = canvasRef.current.getContext('2d')
    const loop = () => {
      raf = requestAnimationFrame(loop)
      const t = player.time()
      if (!player.playing && !dirty.current && t === lastT.current) return
      dirty.current = false
      lastT.current = t
      const { project: p, spans: sp, store: st, three: th, selectedLayerId: sel } = props.current
      const { w, h } = size.current
      if (!w) return
      const used = new Set()
      const getVideo = (item, time) => {
        used.add(item.id)
        return syncVideo(item, time, player.playing, p.fps, () => (dirty.current = true))
      }
      const span = drawFrame(ctx, { project: p, spans: sp, t, store: st, width: w, height: h, three: th, getVideo, badge: true })
      for (const id of active.current) if (!used.has(id)) st.get(id)?.el?.pause?.()
      active.current = used
      if (player.playing && span) preroll(sp, span, t, st, used, p.fps)

      // 選んでいるレイヤーの枠
      const layer = span?.cut.layers.find((l) => l.id === sel && l.type !== 'effect')
      if (layer) {
        const pts = layerCorners(p, layer, t - span.start, w, st)
        ctx.save()
        ctx.strokeStyle = '#4fb3d9'
        ctx.lineWidth = Math.max(1, w / 800)
        ctx.setLineDash([8, 6])
        ctx.beginPath()
        pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
        ctx.closePath()
        ctx.stroke()
        ctx.setLineDash([])
        ctx.fillStyle = '#4fb3d9'
        for (const [x, y] of pts) ctx.fillRect(x - 4, y - 4, 8, 8)
        const pose = layerPose(layer, t - span.start)
        const k = w / p.width
        ctx.beginPath()
        ctx.arc(w / 2 + pose.x * k, h / 2 + pose.y * k, 5, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [player, props])

  /* ---------------- 直接操作 ---------------- */
  const gesture = useRef(null)
  const pointers = useRef(new Map())

  const current = () => {
    const { spans: sp } = props.current
    const t = player.time()
    const span = spanAt(sp, t)
    return { span, local: span ? t - span.start : 0 }
  }

  const toStage = (e) => {
    const r = canvasRef.current.getBoundingClientRect()
    const k = size.current.w / r.width
    return [(e.clientX - r.left) * k, (e.clientY - r.top) * k]
  }

  const hit = (pt) => {
    const { project: p, store: st } = props.current
    const { span, local } = current()
    if (!span) return null
    const layers = span.cut.layers
    for (let i = layers.length - 1; i >= 0; i--) {
      const l = layers[i]
      if (!l.visible || l.type === 'effect') continue
      if (layerMediaTime(l, local, st.get(l.assetId)?.duration ?? 0) == null) continue // 今は出ていない
      if (pointInPoly(pt, layerCorners(p, l, local, size.current.w, st))) return l
    }
    return null
  }

  const startGesture = () => {
    const { span, local } = current()
    const layer = span?.cut.layers.find((l) => l.id === props.current.selectedLayerId)
    if (!layer || layer.type === 'effect') {
      gesture.current = null
      return
    }
    const pts = [...pointers.current.values()]
    gesture.current = {
      key: `stage-${Date.now()}`,
      layerId: layer.id,
      cutId: span.cut.id,
      local,
      pose: layerPose(layer, local),
      pts: pts.map((p) => [...p]),
    }
  }

  const onPointerDown = (e) => {
    if (e.button !== undefined && e.button > 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const pt = toStage(e)
    pointers.current.set(e.pointerId, pt)
    if (pointers.current.size === 1) {
      const l = hit(pt)
      const sel = props.current.selectedLayerId
      // 選んでいるレイヤーの上なら、重なりの下にあってもそのまま動かす
      const { span, local } = current()
      const selLayer = span?.cut.layers.find((x) => x.id === sel)
      const onSel = selLayer && pointInPoly(pt, layerCorners(props.current.project, selLayer, local, size.current.w, props.current.store))
      if (!onSel) {
        props.current.onSelectLayer(l?.id ?? null)
        if (!l) {
          gesture.current = null
          return
        }
        props.current.selectedLayerId = l.id
      }
    }
    startGesture()
  }

  const onPointerMove = (e) => {
    if (!pointers.current.has(e.pointerId)) return
    pointers.current.set(e.pointerId, toStage(e))
    const g = gesture.current
    if (!g) return
    const { project: p } = props.current
    const k = p.width / size.current.w
    const now = [...pointers.current.values()]
    if (now.length !== g.pts.length) return
    let pose
    if (now.length === 1) {
      pose = { x: g.pose.x + (now[0][0] - g.pts[0][0]) * k, y: g.pose.y + (now[0][1] - g.pts[0][1]) * k }
      if (e.shiftKey) {
        if (Math.abs(pose.x - g.pose.x) > Math.abs(pose.y - g.pose.y)) pose.y = g.pose.y
        else pose.x = g.pose.x
      }
    } else {
      const [a0, b0] = g.pts
      const [a1, b1] = now
      const d0 = Math.hypot(b0[0] - a0[0], b0[1] - a0[1]) || 1
      const d1 = Math.hypot(b1[0] - a1[0], b1[1] - a1[1]) || 1
      const ang0 = Math.atan2(b0[1] - a0[1], b0[0] - a0[0])
      const ang1 = Math.atan2(b1[1] - a1[1], b1[0] - a1[0])
      const m0 = [(a0[0] + b0[0]) / 2, (a0[1] + b0[1]) / 2]
      const m1 = [(a1[0] + b1[0]) / 2, (a1[1] + b1[1]) / 2]
      pose = {
        x: g.pose.x + (m1[0] - m0[0]) * k,
        y: g.pose.y + (m1[1] - m0[1]) * k,
        scale: Math.max(0.01, g.pose.scale * (d1 / d0)),
        rot: g.pose.rot + ((ang1 - ang0) * 180) / Math.PI,
      }
    }
    props.current.onPose(g.cutId, g.layerId, g.local, pose, g.key)
  }

  const onPointerUp = (e) => {
    pointers.current.delete(e.pointerId)
    if (pointers.current.size === 0) {
      if (gesture.current) props.current.onSeal()
      gesture.current = null
    } else startGesture()
  }

  const onWheel = (e) => {
    const { span, local } = current()
    const layer = span?.cut.layers.find((l) => l.id === props.current.selectedLayerId)
    if (!layer) return
    e.preventDefault()
    const pose = layerPose(layer, local)
    const key = `wheel-${layer.id}-${Math.round(local * 100)}`
    if (e.altKey) props.current.onPose(span.cut.id, layer.id, local, { rot: pose.rot + Math.sign(e.deltaY) * 2 }, key)
    else props.current.onPose(span.cut.id, layer.id, local, { scale: Math.max(0.01, pose.scale * Math.exp(-e.deltaY * 0.0015)) }, key)
  }

  useEffect(() => {
    const c = canvasRef.current
    const h = (e) => onWheel(e)
    c.addEventListener('wheel', h, { passive: false })
    return () => c.removeEventListener('wheel', h)
  })

  return (
    <div className="stage" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        className="stage-canvas"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      />
      {autoKey && <div className="stage-hint">自動キー: 動かすと再生位置にキーを打ちます</div>}
    </div>
  )
}
