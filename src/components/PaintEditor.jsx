import { useEffect, useRef, useState } from 'react'

const SWATCHES = ['#111111', '#ffffff', '#e8413c', '#f39a2b', '#f5d83b', '#53b84a', '#2f8fd8', '#7a55d6', '#e76fb3', '#8b5a3c', '#7f8794', '#3b3f4a']
const UNDO_MAX = 14

/** 塗りつぶし(色の近いところを広げて塗る) */
function floodFill(ctx, x, y, rgba, tolerance = 24) {
  const { width: W, height: H } = ctx.canvas
  const img = ctx.getImageData(0, 0, W, H)
  const d = img.data
  const i0 = (y * W + x) * 4
  const target = [d[i0], d[i0 + 1], d[i0 + 2], d[i0 + 3]]
  if (target.every((v, i) => Math.abs(v - rgba[i]) < 2)) return
  const near = (i) =>
    Math.abs(d[i] - target[0]) <= tolerance && Math.abs(d[i + 1] - target[1]) <= tolerance && Math.abs(d[i + 2] - target[2]) <= tolerance && Math.abs(d[i + 3] - target[3]) <= tolerance
  const seen = new Uint8Array(W * H)
  const stack = [[x, y]]
  while (stack.length) {
    let [cx, cy] = stack.pop()
    while (cx >= 0 && near((cy * W + cx) * 4) && !seen[cy * W + cx]) cx--
    cx++
    let up = false
    let down = false
    while (cx < W && near((cy * W + cx) * 4) && !seen[cy * W + cx]) {
      const p = cy * W + cx
      seen[p] = 1
      d.set(rgba, p * 4)
      if (cy > 0) {
        const u = near(((cy - 1) * W + cx) * 4) && !seen[p - W]
        if (u && !up) stack.push([cx, cy - 1])
        up = u
      }
      if (cy < H - 1) {
        const dn = near(((cy + 1) * W + cx) * 4) && !seen[p + W]
        if (dn && !down) stack.push([cx, cy + 1])
        down = dn
      }
      cx++
    }
  }
  // 塗った端の1px の隙間を埋める(線の内側がアンチエイリアスで残らないように)
  ctx.putImageData(img, 0, 0)
}

const hexToRgba = (hex, a = 1) => {
  const h = hex.replace('#', '')
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), Math.round(a * 255)]
}

/**
 * カットのペイント。プロジェクト解像度の透明な絵に描く。
 * 下にそのカットの今のコマ(このレイヤー以外)を下絵として薄く出す。
 * Apple Pencil を使うと、指は画面の移動・拡大(2本指)に回る
 */
export default function PaintEditor({ width, height, initial, reference, title, onSave, onClose }) {
  const mainRef = useRef(null)
  const strokeRef = useRef(null)
  const refRef = useRef(null)
  const areaRef = useRef(null)
  const [tool, setTool] = useState('pen')
  const [color, setColor] = useState('#111111')
  const [size, setSize] = useState(8)
  const [alpha, setAlpha] = useState(1)
  const [pressure, setPressure] = useState(true)
  const [refOpacity, setRefOpacity] = useState(0.5)
  const [fingerDraw, setFingerDraw] = useState(true)
  const [view, setView] = useState({ x: 0, y: 0, k: 1 })
  const [, bump] = useState(0)
  const undo = useRef([])
  const redo = useRef([])
  const penSeen = useRef(false)
  const dirty = useRef(false)

  useEffect(() => {
    const ctx = mainRef.current.getContext('2d', { willReadFrequently: true })
    if (initial) ctx.drawImage(initial, 0, 0, width, height)
    if (reference) refRef.current.getContext('2d').drawImage(reference, 0, 0, refRef.current.width, refRef.current.height)
  }, [initial, reference, width, height])

  // 画面に収まる倍率から
  useEffect(() => {
    const r = areaRef.current.getBoundingClientRect()
    const k = Math.min((r.width - 24) / width, (r.height - 24) / height)
    setView({ x: (r.width - width * k) / 2, y: (r.height - height * k) / 2, k })
  }, [width, height])

  const snapshot = () => {
    const ctx = mainRef.current.getContext('2d')
    undo.current.push(ctx.getImageData(0, 0, width, height))
    if (undo.current.length > UNDO_MAX) undo.current.shift()
    redo.current = []
    dirty.current = true
    bump((x) => x + 1)
  }
  const doUndo = () => {
    const ctx = mainRef.current.getContext('2d')
    const prev = undo.current.pop()
    if (!prev) return
    redo.current.push(ctx.getImageData(0, 0, width, height))
    ctx.putImageData(prev, 0, 0)
    bump((x) => x + 1)
  }
  const doRedo = () => {
    const ctx = mainRef.current.getContext('2d')
    const next = redo.current.pop()
    if (!next) return
    undo.current.push(ctx.getImageData(0, 0, width, height))
    ctx.putImageData(next, 0, 0)
    bump((x) => x + 1)
  }

  /* ---------------- 描く ---------------- */
  const pointers = useRef(new Map())
  const stroke = useRef(null)
  const nav = useRef(null)

  const toCanvas = (e) => {
    const r = mainRef.current.getBoundingClientRect()
    return [((e.clientX - r.left) / r.width) * width, ((e.clientY - r.top) / r.height) * height]
  }

  const startNav = () => {
    const pts = [...pointers.current.values()].map((p) => p.client)
    nav.current = { pts, view: { ...viewRef.current } }
  }
  const viewRef = useRef(view)
  viewRef.current = view

  const onPointerDown = (e) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    if (e.pointerType === 'pen') penSeen.current = true
    pointers.current.set(e.pointerId, { type: e.pointerType, client: [e.clientX, e.clientY] })
    const touchNav = e.pointerType === 'touch' && (penSeen.current || !fingerDraw)
    if (pointers.current.size >= 2 || touchNav || e.button === 1 || (e.button === 0 && e.altKey)) {
      // 描きかけの線はやめて、画面の移動に切り替える
      if (stroke.current) {
        strokeRef.current.getContext('2d').clearRect(0, 0, width, height)
        stroke.current = null
      }
      startNav()
      return
    }
    if (e.button > 0) return
    const [x, y] = toCanvas(e)
    if (tool === 'fill') {
      snapshot()
      floodFill(mainRef.current.getContext('2d', { willReadFrequently: true }), Math.floor(x), Math.floor(y), hexToRgba(color, alpha))
      return
    }
    stroke.current = { id: e.pointerId, last: [x, y], lastW: null }
    drawTo(e, [x, y])
  }

  const widthOf = (e) => {
    const p = pressure && e.pointerType === 'pen' ? e.pressure || 0.5 : pressure && e.pointerType === 'mouse' ? 1 : 0.7
    return Math.max(0.5, size * (pressure ? 0.25 + p * 1.1 : 1))
  }

  const drawTo = (e, pt) => {
    const s = stroke.current
    const ctx = (tool === 'eraser' ? mainRef.current : strokeRef.current).getContext('2d')
    ctx.save()
    if (tool === 'eraser') ctx.globalCompositeOperation = 'destination-out'
    ctx.strokeStyle = tool === 'eraser' ? '#000' : color
    ctx.fillStyle = ctx.strokeStyle
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    const w = widthOf(e)
    const w0 = s.lastW ?? w
    const [x0, y0] = s.last
    const [x1, y1] = pt
    const dist = Math.hypot(x1 - x0, y1 - y0)
    if (dist < 0.01) {
      ctx.beginPath()
      ctx.arc(x1, y1, w / 2, 0, Math.PI * 2)
      ctx.fill()
    } else {
      // 太さが変わるときは細かく刻んで滑らかに
      const n = Math.max(1, Math.ceil(Math.abs(w - w0) / 0.5))
      for (let i = 0; i < n; i++) {
        const a = i / n
        const b = (i + 1) / n
        ctx.lineWidth = w0 + (w - w0) * b
        ctx.beginPath()
        ctx.moveTo(x0 + (x1 - x0) * a, y0 + (y1 - y0) * a)
        ctx.lineTo(x0 + (x1 - x0) * b, y0 + (y1 - y0) * b)
        ctx.stroke()
      }
    }
    ctx.restore()
    s.last = pt
    s.lastW = w
  }

  const onPointerMove = (e) => {
    const p = pointers.current.get(e.pointerId)
    if (!p) return
    p.client = [e.clientX, e.clientY]
    if (nav.current) {
      const now = [...pointers.current.values()].map((q) => q.client)
      const n0 = nav.current.pts
      if (now.length !== n0.length) {
        startNav()
        return
      }
      const v0 = nav.current.view
      const mid = (ps) => [ps.reduce((a, q) => a + q[0], 0) / ps.length, ps.reduce((a, q) => a + q[1], 0) / ps.length]
      const m0 = mid(n0)
      const m1 = mid(now)
      let k = v0.k
      if (now.length >= 2) {
        const d0 = Math.hypot(n0[1][0] - n0[0][0], n0[1][1] - n0[0][1]) || 1
        const d1 = Math.hypot(now[1][0] - now[0][0], now[1][1] - now[0][1]) || 1
        k = Math.max(0.05, Math.min(16, v0.k * (d1 / d0)))
      }
      const r = areaRef.current.getBoundingClientRect()
      const ax = m0[0] - r.left
      const ay = m0[1] - r.top
      const cx = (ax - v0.x) / v0.k
      const cy = (ay - v0.y) / v0.k
      setView({ k, x: m1[0] - r.left - cx * k, y: m1[1] - r.top - cy * k })
      return
    }
    const s = stroke.current
    if (!s || s.id !== e.pointerId) return
    const list = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent]
    for (const ev of list.length ? list : [e.nativeEvent]) drawTo(ev, toCanvas(ev))
  }

  const finishStroke = () => {
    const s = stroke.current
    if (!s) return
    stroke.current = null
    if (tool === 'eraser') {
      // 消しゴムは直接消しているので、消す前の絵は pointerdown の時点で取っておく必要がある
      return
    }
    const ctx = mainRef.current.getContext('2d')
    ctx.save()
    ctx.globalAlpha = alpha
    ctx.drawImage(strokeRef.current, 0, 0)
    ctx.restore()
    strokeRef.current.getContext('2d').clearRect(0, 0, width, height)
  }

  const onPointerUp = (e) => {
    pointers.current.delete(e.pointerId)
    if (nav.current) {
      if (pointers.current.size === 0) nav.current = null
      else startNav()
      return
    }
    if (stroke.current?.id === e.pointerId) finishStroke()
  }

  // 線を引き始める直前に、元に戻す用の絵を取る
  const onPointerDownCapture = (e) => {
    if (tool === 'fill') return
    const touchNav = e.pointerType === 'touch' && (penSeen.current || !fingerDraw)
    if (pointers.current.size === 0 && !touchNav && e.button === 0 && !e.altKey) snapshot()
  }

  useEffect(() => {
    const el = areaRef.current
    const onWheel = (e) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      const v = viewRef.current
      if (e.ctrlKey || e.metaKey) {
        const k = Math.max(0.05, Math.min(16, v.k * Math.exp(-e.deltaY * 0.003)))
        const cx = (e.clientX - r.left - v.x) / v.k
        const cy = (e.clientY - r.top - v.y) / v.k
        setView({ k, x: e.clientX - r.left - cx * k, y: e.clientY - r.top - cy * k })
      } else setView({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  useEffect(() => {
    const onKey = (e) => {
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        e.stopPropagation()
        if (e.shiftKey) doRedo()
        else doUndo()
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault()
        e.stopPropagation()
        doRedo()
      } else if (e.target.tagName !== 'INPUT') {
        if (e.key === 'b') setTool('pen')
        if (e.key === 'e') setTool('eraser')
        if (e.key === 'g') setTool('fill')
        if (e.key === '[') setSize((s) => Math.max(1, s - 2))
        if (e.key === ']') setSize((s) => Math.min(200, s + 2))
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  const save = () => mainRef.current.toBlob((b) => onSave(b), 'image/png')
  const close = () => {
    if (dirty.current && !window.confirm('描いた内容を保存せずに閉じますか?')) return
    onClose()
  }
  const clearAll = () => {
    snapshot()
    mainRef.current.getContext('2d').clearRect(0, 0, width, height)
  }

  const refW = Math.min(width, 1280)
  const refH = Math.round((refW / width) * height)
  const layerStyle = { width, height }

  return (
    <div className="modal paint">
      <div className="modal-bar">
        <strong>🖌 {title}</strong>
        <div className="seg">
          <button className={tool === 'pen' ? 'on' : ''} onClick={() => setTool('pen')} title="ペン (B)">✏️ ペン</button>
          <button className={tool === 'eraser' ? 'on' : ''} onClick={() => setTool('eraser')} title="消しゴム (E)">🩹 消しゴム</button>
          <button className={tool === 'fill' ? 'on' : ''} onClick={() => setTool('fill')} title="塗りつぶし (G)">🪣 塗り</button>
        </div>
        <label className="inline">太さ <input type="range" min="1" max="200" value={size} onChange={(e) => setSize(+e.target.value)} /> <span className="num">{size}</span></label>
        <label className="inline">濃さ <input type="range" min="0.05" max="1" step="0.05" value={alpha} onChange={(e) => setAlpha(+e.target.value)} /></label>
        <label className="inline"><input type="checkbox" checked={pressure} onChange={(e) => setPressure(e.target.checked)} /> 筆圧</label>
        <label className="inline"><input type="checkbox" checked={fingerDraw} onChange={(e) => setFingerDraw(e.target.checked)} /> 指でも描く</label>
        <label className="inline">下絵 <input type="range" min="0" max="1" step="0.05" value={refOpacity} onChange={(e) => setRefOpacity(+e.target.value)} /></label>
        <span className="grow" />
        <button onClick={doUndo} disabled={undo.current.length === 0}>↶</button>
        <button onClick={doRedo} disabled={redo.current.length === 0}>↷</button>
        <button onClick={clearAll}>全消し</button>
        <button onClick={close}>やめる</button>
        <button className="primary" onClick={save}>保存して閉じる</button>
      </div>
      <div className="paint-colors">
        <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
        {SWATCHES.map((c) => (
          <button key={c} className={`swatch ${c === color ? 'on' : ''}`} style={{ background: c }} onClick={() => setColor(c)} />
        ))}
        <span className="hint">Pencil で描くと指は 移動・拡大 に。2本指でつまむ / ひねる、Ctrl+ホイールで拡大、Alt+ドラッグで移動</span>
      </div>
      <div className="paint-area" ref={areaRef} onPointerDownCapture={onPointerDownCapture} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
        <div className="paint-sheet" style={{ width, height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
          <canvas ref={refRef} width={refW} height={refH} style={{ ...layerStyle, opacity: refOpacity }} className="paint-ref" />
          <canvas ref={mainRef} width={width} height={height} style={layerStyle} />
          <canvas ref={strokeRef} width={width} height={height} style={{ ...layerStyle, opacity: alpha }} />
        </div>
      </div>
    </div>
  )
}
