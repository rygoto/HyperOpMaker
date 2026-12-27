/**
 * 1コマを canvas に描く(プレビューと書き出しで共通)。
 *   下地 … 差し替え(動画 / 画像) > 3D レイアウト > 仮表示(カット番号)
 *   その上に 2D レイヤー(画像・動画・ペイント・文字・エフェクト)を、リストの順に奥から重ねる
 */
import { charProgress, cutName, ease, effectAlpha, layerMediaTime, layerPose, spanAt, textAnimState, textFont, transitionAt } from './project.js'

export function fmtTime(t, fps) {
  const s = Math.max(0, t)
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  const f = Math.floor((s - Math.floor(s)) * fps + 1e-6)
  return `${m}:${String(sec).padStart(2, '0')}+${String(f).padStart(2, '0')}`
}

/** 素材を枠いっぱいに(cover)/ 収まるように(contain)置く矩形 */
export function fitRect(sw, sh, dw, dh, mode = 'cover') {
  if (!sw || !sh) return { x: 0, y: 0, w: dw, h: dh }
  const k = mode === 'contain' ? Math.min(dw / sw, dh / sh) : Math.max(dw / sw, dh / sh)
  const w = sw * k
  const h = sh * k
  return { x: (dw - w) / 2, y: (dh - h) / 2, w, h }
}

export function drawPlaceholder(ctx, span, W, H, fps) {
  const c = span.cut
  const g = ctx.createLinearGradient(0, 0, W, H)
  g.addColorStop(0, '#24252b')
  g.addColorStop(1, '#17181c')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, W, H)
  ctx.fillStyle = c.color
  ctx.fillRect(0, 0, W, Math.max(4, H * 0.012))
  ctx.globalAlpha = 0.9
  ctx.fillStyle = c.color
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = `700 ${Math.round(H * 0.22)}px system-ui, sans-serif`
  ctx.fillText(`C${String(span.number).padStart(2, '0')}`, W / 2, H * 0.44)
  ctx.globalAlpha = 0.8
  ctx.fillStyle = '#e8e8ea'
  if (c.label) {
    ctx.font = `500 ${Math.round(H * 0.06)}px system-ui, sans-serif`
    ctx.fillText(c.label, W / 2, H * 0.64)
  }
  ctx.font = `400 ${Math.round(H * 0.035)}px ui-monospace, monospace`
  ctx.globalAlpha = 0.55
  const len = span.end - span.start
  ctx.fillText(`${fmtTime(span.start, fps)} – ${fmtTime(span.end, fps)}  (${len.toFixed(2)}s / ${Math.round(len * fps)}f)`, W / 2, H * 0.76)
  if (c.memo) {
    ctx.font = `400 ${Math.round(H * 0.032)}px system-ui, sans-serif`
    ctx.fillText(c.memo.split('\n')[0].slice(0, 60), W / 2, H * 0.84)
  }
  ctx.globalAlpha = 1
}

/** 素材の描ける要素。動画は getVideo に任せる(プレビューは <video>、書き出しはデコード済みの絵) */
function source(store, assetId, time, getVideo) {
  const item = store.get(assetId)
  if (!item) return null
  if (item.kind === 'video') {
    const el = getVideo(item, time)
    return el ? { el, w: item.width, h: item.height } : null
  }
  if (item.kind === 'image') return { el: item.el, w: item.width, h: item.height }
  return null
}

let scratchCanvas = null
/** オーバーラップ用の作業 canvas(使い回す) */
function scratch(W, H) {
  const w = Math.max(1, Math.round(W))
  const h = Math.max(1, Math.round(H))
  if (!scratchCanvas) scratchCanvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : document.createElement('canvas')
  if (scratchCanvas.width !== w) scratchCanvas.width = w
  if (scratchCanvas.height !== h) scratchCanvas.height = h
  return scratchCanvas
}

/** 1つのカットの中身(下地 + レイヤー)を、曲の時刻 t で描く。t はカットの外(オーバーラップ中の前のカット)でもよい */
function drawCut(ctx, span, t, opts) {
  const { project: p, store, width: W, height: H, three, getVideo, placeholder = true, hideLayer = null, transitions = true } = opts
  const cut = span.cut
  const local = t - span.start

  let based = false
  if (cut.replace?.assetId) {
    const src = source(store, cut.replace.assetId, (cut.replace.offset ?? 0) + local, getVideo)
    if (src) {
      const r = fitRect(src.w, src.h, W, H, cut.replace.fit ?? 'cover')
      ctx.drawImage(src.el, r.x, r.y, r.w, r.h)
      based = true
    }
  }
  if (!based && cut.three?.enabled && three) {
    const rw = Math.max(2, Math.round(W))
    const rh = Math.max(2, Math.round(H))
    const canvas = three.render(cut.three, local, rw, rh, store)
    if (canvas) {
      ctx.drawImage(canvas, 0, 0, W, H)
      based = true
    }
  }
  if (!based && placeholder) drawPlaceholder(ctx, span, W, H, p.fps)

  const k = W / p.width
  for (const layer of cut.layers) {
    if (!layer.visible || layer.id === hideLayer) continue
    if (layer.type === 'effect') {
      // 白飛び・暗転など: 画面全体を色で塗る(ペイントの下絵では描かない)
      const alpha = transitions ? effectAlpha(layer, local, span.end - span.start) : 0
      if (alpha <= 0) continue
      ctx.save()
      ctx.globalAlpha = Math.min(1, alpha)
      ctx.globalCompositeOperation = layer.blend || 'source-over'
      ctx.fillStyle = layer.color || '#fff'
      ctx.fillRect(0, 0, W, H)
      ctx.restore()
      continue
    }
    if (layer.type === 'text') {
      const state = textAnimState(layer, local, span.end - span.start)
      if (state) drawText(ctx, layer, layerPose(layer, local), state, W, H, k)
      continue
    }
    const mediaT = layerMediaTime(layer, local, store.get(layer.assetId)?.duration ?? 0)
    if (mediaT == null) continue // まだ出る前 / 終わって消えた
    const src = source(store, layer.assetId, mediaT, getVideo)
    if (!src) continue
    const pose = layerPose(layer, local)
    if (pose.opacity <= 0) continue
    // ペイントはいつもプロジェクト解像度で描いてあるので、その大きさで置く
    const w = layer.type === 'paint' ? p.width : layer.width || src.w
    const h = layer.type === 'paint' ? p.height : layer.height || src.h
    ctx.save()
    ctx.globalAlpha = Math.min(1, pose.opacity)
    ctx.globalCompositeOperation = layer.blend || 'source-over'
    ctx.translate(W / 2 + pose.x * k, H / 2 + pose.y * k)
    ctx.rotate((pose.rot * Math.PI) / 180)
    ctx.scale(pose.scale * k, pose.scale * k)
    ctx.drawImage(src.el, -w / 2, -h / 2, w, h)
    ctx.restore()
  }
}

/**
 * opts:
 *   project, spans, t, store
 *   width, height   … 描く大きさ(プロジェクト解像度でなくてよい。座標は比で合わせる)
 *   three           … ThreeRenderer(無ければ 3D は描かない)
 *   getVideo(item, time) → 描ける要素
 *   placeholder     … 何も無いカットにカット番号を出す
 *   badge           … 左上にカット番号を小さく出す(プレビュー用)
 *   hideLayer       … 描かないレイヤー id(ペイント中のレイヤーなど)
 *   transitions     … false ならオーバーラップとエフェクトレイヤーを描かない(ペイントの下絵など)
 */
export function drawFrame(ctx, opts) {
  const { spans, t, width: W, height: H, badge = false, transitions = true } = opts
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, W, H)

  const span = spanAt(spans, t)
  if (!span) {
    ctx.restore()
    return null
  }
  const tr = transitions ? transitionAt(spans, t) : null
  if (tr?.under) {
    // オーバーラップ: 前のカットを描いて、その上に今のカットを別の板に描いて重ねる
    drawCut(ctx, tr.under.span, t, opts)
    const off = scratch(W, H)
    const octx = off.getContext('2d')
    octx.setTransform(1, 0, 0, 1, 0, 0)
    octx.globalAlpha = 1
    octx.globalCompositeOperation = 'source-over'
    octx.fillStyle = '#000'
    octx.fillRect(0, 0, W, H)
    drawCut(octx, span, t, opts)
    ctx.globalAlpha = tr.under.alpha
    ctx.drawImage(off, 0, 0, W, H)
    ctx.globalAlpha = 1
  } else {
    drawCut(ctx, span, t, opts)
  }
  const cut = span.cut

  if (badge) {
    const s = Math.max(11, Math.round(H * 0.035))
    ctx.font = `600 ${s}px system-ui, sans-serif`
    const text = cutName(span)
    const tw = ctx.measureText(text).width
    ctx.globalAlpha = 0.75
    ctx.fillStyle = '#000'
    ctx.fillRect(8, 8, tw + s, s * 1.6)
    ctx.globalAlpha = 1
    ctx.fillStyle = cut.color
    ctx.fillRect(8, 8, 4, s * 1.6)
    ctx.fillStyle = '#fff'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, 8 + s * 0.55, 8 + s * 0.8)
  }
  ctx.restore()
  return span
}

/* ---------------- 文字 ---------------- */

let measureCtx = null
const layoutCache = new Map()

// 縦書きで横に寝かせる文字(のばし棒・括弧・ダッシュなど)と、右上に寄せる句読点・小さい仮名
const V_ROTATE = new Set(Array.from('ー－‐―—–〜～…‥（）「」『』【】〔〕［］｛｝〈〉《》＜＞＝：；'))
const V_PUNCT = new Set(Array.from('、。，．'))
const V_SMALL = new Set(Array.from('ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶ'))
const HALF = /[\x20-\x7e\uff61-\uff9f]/ // 半角(縦書きでは横に寝かせて並べる)

/**
 * 文字の組み方(プロジェクト解像度のピクセル、拡大前)。箱の左上が (0, 0)。
 *   lines[].chars[] … { ch, cx, cy(文字の中心), rot(寝かせるなら 90) }、w / h … 箱の大きさ
 * 縦書き(layer.vertical)は1行が1列で、右の列から左へ進む。揃えの左 / 中 / 右は上 / 中 / 下になる
 */
export function textLayout(layer) {
  const size = Math.max(1, layer.size ?? 64)
  const font = textFont(layer, size)
  const vertical = !!layer.vertical
  const key = JSON.stringify([layer.text, font, layer.lineHeight, layer.letterSpacing, layer.align, vertical])
  const hit = layoutCache.get(key)
  if (hit) return hit
  if (!measureCtx) {
    const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(4, 4) : document.createElement('canvas')
    measureCtx = c.getContext('2d')
  }
  measureCtx.font = font
  const gap = (layer.letterSpacing ?? 0) * size
  const lineH = size * (layer.lineHeight ?? 1.35)
  const width = (ch) => measureCtx.measureText(ch).width
  const rows = String(layer.text ?? '').split('\n').map((line) => Array.from(line))
  let lines
  let w
  let h
  if (!vertical) {
    lines = rows.map((chs, li) => {
      const chars = chs.map((ch, i) => {
        const x = measureCtx.measureText(chs.slice(0, i).join('')).width + i * gap
        return { ch, cx: x + width(ch) / 2, cy: lineH * (li + 0.5), rot: 0 }
      })
      return { chars, len: chs.length ? measureCtx.measureText(chs.join('')).width + (chs.length - 1) * gap : 0 }
    })
    w = Math.max(size * 0.5, ...lines.map((l) => l.len))
    h = Math.max(lineH, lines.length * lineH)
    for (const l of lines) {
      const off = layer.align === 'left' ? 0 : layer.align === 'right' ? w - l.len : (w - l.len) / 2
      for (const c of l.chars) c.cx += off
    }
  } else {
    w = Math.max(lineH, rows.length * lineH)
    lines = rows.map((chs, li) => {
      const cx = w - lineH * (li + 0.5)
      let y = 0
      const chars = chs.map((ch) => {
        const half = HALF.test(ch)
        const adv = half ? width(ch) : size
        const c = { ch, cx, cy: y + adv / 2, rot: half || V_ROTATE.has(ch) ? 90 : 0 }
        if (V_PUNCT.has(ch)) {
          c.cx += size * 0.55
          c.cy -= size * 0.55
        } else if (V_SMALL.has(ch)) {
          c.cx += size * 0.1
          c.cy -= size * 0.1
        }
        y += adv + gap
        return c
      })
      return { chars, len: Math.max(0, y - gap) }
    })
    h = Math.max(size * 0.5, ...lines.map((l) => l.len))
    for (const l of lines) {
      const off = layer.align === 'left' ? 0 : layer.align === 'right' ? h - l.len : (h - l.len) / 2
      for (const c of l.chars) c.cy += off
    }
  }
  const out = { lines, w, h, lineH, size, font, vertical }
  if (layoutCache.size > 200) layoutCache.clear()
  layoutCache.set(key, out)
  return out
}

/**
 * 文字の後ろの帯と、帯の下の線。箱の座標(左上が 0, 0)で描く。
 * 帯は溶かす側に長く伸ばして透明へグラデーションし、縁を blur でにじませる
 */
function drawBand(ctx, layer, L, alpha, sc) {
  if (alpha <= 0) return
  const v = L.vertical
  const size = L.size
  const fade = layer.bandFade ?? 'left'
  const F = size * 2.5 // 溶ける部分の長さ
  const padMain = size * 0.6 // 文字の並ぶ向きの余白
  const padCross = size * 0.22 // それと直角の向きの余白
  const len = v ? L.h : L.w
  const cross = v ? L.w : L.h
  const s0 = -padMain - (fade === 'left' || fade === 'both' ? F : 0)
  const s1 = len + padMain + (fade === 'right' || fade === 'both' ? F : 0)
  // 並ぶ向きのグラデーション(溶かす側は透明から)
  const grad = (color, a) => {
    const g = v ? ctx.createLinearGradient(0, s0, 0, s1) : ctx.createLinearGradient(s0, 0, s1, 0)
    const k = F / Math.max(1, s1 - s0)
    const c = hexA(color, a)
    const clear = hexA(color, 0)
    g.addColorStop(0, fade === 'left' || fade === 'both' ? clear : c)
    if (fade === 'left' || fade === 'both') g.addColorStop(k, c)
    if (fade === 'right' || fade === 'both') g.addColorStop(1 - k, c)
    g.addColorStop(1, fade === 'right' || fade === 'both' ? clear : c)
    return g
  }
  const rect = (a0, a1, b0, b1) => (v ? ctx.fillRect(b0, a0, b1 - b0, a1 - a0) : ctx.fillRect(a0, b0, a1 - a0, b1 - b0))
  ctx.save()
  if (layer.band) {
    const soft = Math.max(0, Math.min(1, layer.bandSoft ?? 0.5))
    // blur は変形に乗らないので画面上の大きさで
    if (soft > 0) ctx.filter = `blur(${soft * size * 0.35 * sc}px)`
    ctx.fillStyle = grad(layer.bandColor || '#000', Math.max(0, Math.min(1, layer.bandOpacity ?? 0.75)) * alpha)
    rect(s0, s1, -padCross, cross + padCross)
    ctx.filter = 'none'
  }
  if (layer.line) {
    // 帯の下(縦書きは左)に細い線。同じ色で少し光らせる
    const t = Math.max(1, size * 0.045)
    const at = v ? -padCross - t * 2 : cross + padCross + t
    ctx.shadowColor = layer.lineColor || '#46d2e6'
    ctx.shadowBlur = size * 0.25 * sc
    ctx.fillStyle = grad(layer.lineColor || '#46d2e6', alpha)
    rect(s0 + (fade === 'left' || fade === 'both' ? F * 0.3 : 0), s1, at, at + t)
  }
  ctx.restore()
}

/** '#rrggbb' と不透明度から rgba() */
function hexA(hex, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '')
  const n = m ? parseInt(m[1], 16) : 0
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, a))})`
}

/** 文字レイヤーを描く。state は textAnimState の結果 */
export function drawText(ctx, layer, pose, state, W, H, k) {
  if (pose.opacity <= 0) return
  const L = textLayout(layer)
  const n = L.lines.reduce((m, l) => m + l.chars.length, 0)
  if (n === 0) return
  const { anim, p, out } = state
  const e = ease('inout', p)
  const sc = pose.scale * k
  ctx.save()
  ctx.globalAlpha = Math.min(1, pose.opacity)
  ctx.globalCompositeOperation = layer.blend || 'source-over'
  ctx.translate(W / 2 + pose.x * k, H / 2 + pose.y * k)
  ctx.rotate((pose.rot * Math.PI) / 180)
  ctx.scale(sc, sc)
  ctx.translate(-L.w / 2, -L.h / 2)
  let alpha = 1
  if (anim === 'fade') alpha = e
  if (anim === 'rise') {
    alpha = e
    ctx.translate(0, (1 - e) * L.size * 0.6 * (out ? -1 : 1))
  }
  if (anim === 'wipe') {
    // 横書きは左から、縦書きは上から拭く
    const pad = L.size * (layer.band ? 4 : 1) + (layer.strokeWidth ?? 0) * 2
    const len = L.vertical ? L.h : L.w
    const s0 = out ? len * (1 - e) : -pad
    const s1 = out ? len + pad : len * e
    ctx.beginPath()
    if (L.vertical) ctx.rect(-pad, s0, L.w + pad * 2, Math.max(0, s1 - s0))
    else ctx.rect(s0, -pad, Math.max(0, s1 - s0), L.h + pad * 2)
    ctx.clip()
  }
  if (layer.band || layer.line) drawBand(ctx, layer, L, anim === 'none' || anim === 'wipe' ? 1 : anim === 'fade' || anim === 'rise' ? alpha : e, sc)
  // 1文字ずつ並べる(1文字ずつの動きに使う。フチは全部描いてから中を塗るので、隣の文字のフチが乗らない)
  const glyphs = []
  let i = 0
  for (const line of L.lines) {
    for (const c of line.chars) {
      let a = alpha
      let dy = 0
      if (anim === 'type' || anim === 'chars') {
        const cp = charProgress(anim, p, i, n, out)
        a = anim === 'chars' ? ease('out', cp) : cp
        if (anim === 'chars') dy = (1 - ease('out', cp)) * L.size * 0.35 * (out ? -1 : 1)
      }
      i++
      if (a > 0 && c.ch.trim()) glyphs.push({ ch: c.ch, x: c.cx, y: c.cy + dy, rot: c.rot, a })
    }
  }
  ctx.font = L.font
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const base = ctx.globalAlpha
  const stroke = Math.max(0, layer.strokeWidth ?? 0)
  // 影は変形に乗らないので、画面上の大きさで指定する
  const shadow = layer.shadow ? { blur: L.size * 0.12 * sc, off: L.size * 0.04 * sc } : null
  const setShadow = (on) => {
    ctx.shadowColor = on ? 'rgba(0,0,0,0.6)' : 'transparent'
    ctx.shadowBlur = on ? shadow.blur : 0
    ctx.shadowOffsetY = on ? shadow.off : 0
  }
  const each = (draw) => {
    for (const g of glyphs) {
      ctx.globalAlpha = base * g.a
      if (!g.rot) {
        draw(g.ch, g.x, g.y)
        continue
      }
      ctx.save()
      ctx.translate(g.x, g.y)
      ctx.rotate((g.rot * Math.PI) / 180)
      draw(g.ch, 0, 0)
      ctx.restore()
    }
  }
  if (stroke > 0) {
    setShadow(!!shadow)
    ctx.lineJoin = 'round'
    ctx.lineWidth = stroke * 2
    ctx.strokeStyle = layer.strokeColor || '#000'
    each((ch, x, y) => ctx.strokeText(ch, x, y))
  }
  setShadow(!!shadow && stroke <= 0)
  ctx.fillStyle = layer.color || '#fff'
  each((ch, x, y) => ctx.fillText(ch, x, y))
  ctx.restore()
}

/** レイヤーの大きさ(プロジェクト解像度のピクセル、拡大前) */
export function layerSize(project, layer, store) {
  if (layer.type === 'paint') return { w: project.width, h: project.height }
  if (layer.type === 'text') {
    const L = textLayout(layer)
    return { w: L.w, h: L.h }
  }
  const item = store?.get(layer.assetId)
  return { w: layer.width || item?.width || 0, h: layer.height || item?.height || 0 }
}

/** レイヤーの、ステージ(W×H)上の四隅(当たり判定と枠表示に使う) */
export function layerCorners(project, layer, local, W, store) {
  const { w, h } = layerSize(project, layer, store)
  const pose = layerPose(layer, local)
  const k = W / project.width
  const H = (project.height / project.width) * W
  const cx = W / 2 + pose.x * k
  const cy = H / 2 + pose.y * k
  const a = (pose.rot * Math.PI) / 180
  const cos = Math.cos(a) * pose.scale * k
  const sin = Math.sin(a) * pose.scale * k
  return [
    [-w / 2, -h / 2],
    [w / 2, -h / 2],
    [w / 2, h / 2],
    [-w / 2, h / 2],
  ].map(([x, y]) => [cx + x * cos - y * sin, cy + x * sin + y * cos])
}

export function pointInPoly(pt, poly) {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]
    const [xj, yj] = poly[j]
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}
