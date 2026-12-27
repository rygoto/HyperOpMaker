/**
 * DaVinci Resolve へ渡す ZIP を作る。
 *   timeline.fcpxml … Resolve の「ファイル > 読み込み > タイムライン」で開くタイムライン(FCPXML 1.8。PiyopiyoToonz の Resolve 用と同じ書き方)
 *   media/...       … タイムラインが使う素材(曲・切り抜いた動画・画像・文字・色の板)
 *
 * 見た目がプレビューと合うように、Resolve に無い機能は素材の側に焼き込む。
 *   動画           … 使っている範囲だけを切り抜いた MP4(くり返し・最後のコマで止める、も込み)
 *   3D             … カットの長さの MP4
 *   文字           … 透明な PNG。出し方・消し方(フェードなど)は付けず、出ているあいだ決めた位置に置く
 *   白飛び・暗転   … 色の板(PNG)+ クロスディゾルブ
 *   不透明度       … フェードはクロスディゾルブ、ほかの変化はクリップを切り分ける(splitFades)
 *   位置・拡大・回転 … キー。イージングは折れ線のキーに直す(曲線の解釈の違いでずれないように)
 *   オーバーラップ … 前のカットを延ばして、上のトラックで今のカットをディゾルブで出す
 */
import { writeZip } from './zip.js'
import { cutName, effectAlpha, layerMediaTime, layerPose, textAnimState, transitionAt } from './project.js'
import { drawPlaceholder, drawText, fitRect, textLayout } from './render.js'
import { bakeThreeClip, bakeVideoClip } from './exportVideo.js'

/** FCPXML の合成モードの番号 */
const BLEND_MODE = { darken: 3, multiply: 4, lighter: 8, lighten: 9, screen: 10, overlay: 14 }
const EPS = 1e-6
const STILL = { x: 0, y: 0, scale: 1, rot: 0, opacity: 1 }

/* ---------------- タイムラインの組み立て(canvas を使わない純粋な計算) ---------------- */

/**
 * プロジェクトを、トラックに並べたクリップに直す。1コマずつプレビューと同じ計算で状態を調べる。
 * 返す clips の要素:
 *   track(0 が一番下)、from / to(曲の頭からのコマ、to は含まない)、name、blend
 *   poses … コマごとの { x, y, scale, rot, opacity }
 *   disp  … 拡大する前の表示の大きさ(プロジェクト解像度のピクセル)。文字は絵にしてから決まるので null
 *   media … 素材の作り方 { key, type, ... }。key が同じなら同じファイルを使い回す
 */
export function davinciPlan(project, spans, store, { placeholder = true } = {}) {
  const p = project
  const fps = p.fps
  const clips = []
  const full = { w: p.width, h: p.height }
  const fr = (t) => Math.round(t * fps)
  let prevTop = 0 // 前のカットが使ったトラックの、すぐ上

  spans.forEach((span, si) => {
    const cut = span.cut
    const f0 = fr(span.start)
    const f1 = fr(span.end)
    if (f1 <= f0) return
    const len = span.end - span.start
    // 次のカットがオーバーラップなら、そのあいだこのカットも下で続く
    let fEnd = f1
    const next = spans[si + 1]
    if (next) while (fEnd < fr(next.end) && transitionAt(spans, fEnd / fps)?.under?.span === span) fEnd++
    const group = (f) => {
      const under = f < f1 ? transitionAt(spans, f / fps)?.under : null
      return under ? under.alpha : 1
    }
    const overlaps = transitionAt(spans, f0 / fps)?.under != null
    const base = overlaps ? prevTop : 0
    const no = `C${String(span.number).padStart(2, '0')}`
    let track = base

    /** at(f) がコマ f の { pose, solid(オーバーラップの不透明度をかけない) } を返す(出ていなければ null)。続くあいだを1クリップにする */
    const put = (at, make) => {
      let run = null
      const flush = () => {
        if (!run) return
        // 前後の、まったく見えないコマは落とす
        let a = 0
        let b = run.poses.length
        while (a < b && run.poses[a].opacity <= EPS) a++
        while (b > a && run.poses[b - 1].opacity <= EPS) b--
        if (b > a) clips.push({ track, blend: 'source-over', from: run.from + a, to: run.from + b, poses: run.poses.slice(a, b), ...make(run.from + a, run.from + b) })
        run = null
      }
      const before = clips.length
      for (let f = f0; f < fEnd; f++) {
        const s = at(f, f / fps - span.start)
        if (!s) {
          flush()
          continue
        }
        if (!run) run = { from: f, poses: [] }
        run.poses.push({ ...s.pose, opacity: Math.max(0, Math.min(1, s.pose.opacity)) * (s.solid ? 1 : group(f)) })
      }
      flush()
      return clips.length > before
    }
    const videoMedia = (id, tag, timeAt) => (a, b) => {
      const times = []
      for (let f = a; f < b; f++) times.push(timeAt(f / fps - span.start))
      return { key: `video:${id}:${times[0]}:${times.length}:${times[times.length - 1]}`, type: 'video', id, tag, times }
    }

    // 下地
    const rep = cut.replace?.assetId ? store.get(cut.replace.assetId) : null
    const still = () => ({ pose: STILL })
    if (rep && (rep.kind === 'video' || rep.kind === 'image')) {
      const id = cut.replace.assetId
      const r = fitRect(rep.width, rep.height, p.width, p.height, cut.replace.fit ?? 'cover')
      const media = rep.kind === 'video' ? videoMedia(id, no, (local) => (cut.replace.offset ?? 0) + local) : () => ({ key: `image:${id}`, type: 'image', id, tag: no })
      put(still, (a, b) => ({ name: cutName(span), disp: { w: r.w, h: r.h }, media: media(a, b) }))
    } else if (cut.three?.enabled) {
      put(still, (a, b) => ({
        name: `${cutName(span)} 3D`,
        disp: full,
        media: { key: `three:${cut.id}`, type: 'three', tag: no, three: cut.three, locals: Array.from({ length: b - a }, (_, i) => (a + i) / fps - span.start) },
      }))
    } else if (placeholder) {
      put(still, () => ({ name: cutName(span), disp: full, media: { key: `placeholder:${cut.id}`, type: 'placeholder', tag: no, span } }))
    } else if (overlaps) {
      // 下地が無いカットは黒。前のカットの上に黒ごと重なっていく
      put(still, () => ({ name: cutName(span), disp: full, media: { key: 'solid:#000000', type: 'solid', color: '#000000' } }))
    }
    track++

    // レイヤー(下から順に1トラックずつ)
    cut.layers.forEach((layer, li) => {
      if (!layer.visible) return
      const tag = `${no}_${String(li + 1).padStart(2, '0')}`
      const common = { name: `${no} ${layer.name}`, blend: layer.blend || 'source-over' }
      let used = false
      if (layer.type === 'effect') {
        const color = layer.color || '#ffffff'
        used = put(
          (f, local) => ({ pose: { ...STILL, opacity: effectAlpha(layer, local, len) } }),
          () => ({ ...common, disp: full, media: { key: `solid:${color}`, type: 'solid', color } }),
        )
      } else if (layer.type === 'text') {
        if (!String(layer.text ?? '').trim()) return
        const maxScale = Math.max(...(layer.keys.length ? layer.keys : [layer.base]).map((k) => Math.abs(k.scale)))
        // 出し方・消し方は付けず、出ているあいだ決めた位置に置くだけにする(1つの文字を1クリップで扱えるように)
        used = put(
          (f, local) => (textAnimState(layer, local, len) ? { pose: layerPose(layer, local), solid: true } : null),
          () => ({ ...common, disp: null, media: { key: `text:${layer.id}`, type: 'text', tag, layer, maxScale } }),
        )
      } else {
        const item = store.get(layer.assetId)
        if (!item || (item.kind !== 'image' && item.kind !== 'video')) return
        const timeAt = (local) => layerMediaTime(layer, local, item.duration ?? 0)
        const disp = layer.type === 'paint' ? full : { w: layer.width || item.width, h: layer.height || item.height }
        const media = item.kind === 'video' ? videoMedia(layer.assetId, tag, timeAt) : () => ({ key: `image:${layer.assetId}`, type: 'image', id: layer.assetId, tag })
        used = put(
          (f, local) => (timeAt(local) == null ? null : { pose: layerPose(layer, local) }),
          (a, b) => ({ ...common, disp, media: media(a, b) }),
        )
      }
      if (used) track++
    })
    prevTop = track
  })
  return clips
}

/* ---------------- キーを減らす ---------------- */

/** コマごとの値(数の組)の列を、折れ線で近似したときに要るコマの番号だけにする(誤差は tol まで) */
export function simplifyKeys(values, tol) {
  const last = values.length - 1
  if (values.every((v) => v.every((x, i) => Math.abs(x - values[0][i]) <= 1e-9))) return [0]
  const keep = new Set([0, last])
  const stack = [[0, last]]
  while (stack.length) {
    const [a, b] = stack.pop()
    let worst = tol
    let at = -1
    for (let i = a + 1; i < b; i++) {
      const k = (i - a) / (b - a)
      for (let j = 0; j < values[i].length; j++) {
        const d = Math.abs(values[i][j] - (values[a][j] + (values[b][j] - values[a][j]) * k))
        if (d > worst) {
          worst = d
          at = i
        }
      }
    }
    if (at >= 0) {
      keep.add(at)
      stack.push([a, at], [at, b])
    }
  }
  return [...keep].sort((x, y) => x - y)
}

/* ---------------- フェード ---------------- */

/**
 * 不透明度の変化を、Resolve が読める形に直す。
 * Resolve は FCPXML の不透明度のキーを読まず、最初の値のまま固定してしまう(フェードインする文字が消えたままになる)。
 *   ふつうのフェード … amount(固定の不透明度)+ fadeIn / fadeOut(コマ数。クロスディゾルブにする)
 *   それ以外の変化   … 不透明度がほぼ同じところごとに、クリップを切り分ける
 * steps なら、フェードも位置などの動きも、すべて切り分けで表す(ディゾルブやキーに頼らない)。
 * 返すクリップには inF(素材の何コマ目から使うか)が付く
 */
export function splitFades(clips, { steps = false } = {}) {
  const out = []
  const cutOut = (c, a, b, extra) => ({ ...c, from: c.from + a, to: c.from + b, inF: (c.inF ?? 0) + a, poses: c.poses.slice(a, b), fadeIn: 0, fadeOut: 0, ...extra })
  const near1 = (v) => (v > 0.97 ? 1 : v)
  for (const track of [...new Set(clips.map((c) => c.track))]) {
    const list = clips.filter((c) => c.track === track).sort((a, b) => a.from - b.from)
    list.forEach((c, i) => {
      const op = c.poses.map((q) => q.opacity)
      const n = op.length
      const top = Math.max(...op)
      if (!steps) {
        const full = (v) => v >= top - 0.01
        const i1 = op.findIndex(full)
        const i2 = op.findLastIndex(full)
        const rises = i1 === 0 || (op[0] <= (1.5 * top) / (i1 + 1) && op.every((v, j) => j === 0 || j > i1 || v >= op[j - 1] - 1e-9))
        const tail = n - 1 - i2
        const falls = tail === 0 || (op[n - 1] <= (1.5 * top) / (tail + 1) && op.every((v, j) => j <= i2 || v <= op[j - 1] + 1e-9))
        if (rises && falls && op.slice(i1, i2 + 1).every(full)) {
          // 隣とくっついていると、消えるのではなく隣のクリップへのディゾルブになるので、ほぼ透明な端の1コマを空ける
          const a = i1 > 1 && list[i - 1]?.to === c.from ? 1 : 0
          const b = tail > 1 && list[i + 1]?.from === c.to ? n - 1 : n
          out.push(cutOut(c, a, b, { amount: near1(top), fadeIn: i1 > 1 ? i1 - a : 0, fadeOut: tail > 1 ? tail - (n - b) : 0 }))
          return
        }
      }
      let a = 0
      while (a < n) {
        let lo = op[a]
        let hi = op[a]
        let b = a + 1
        const still = (q) => !steps || ['x', 'y', 'scale', 'rot'].every((k) => Math.abs(q[k] - c.poses[a][k]) <= 1e-9)
        while (b < n && still(c.poses[b]) && Math.max(hi, op[b]) - Math.min(lo, op[b]) <= 0.02) {
          lo = Math.min(lo, op[b])
          hi = Math.max(hi, op[b])
          b++
        }
        out.push(cutOut(c, a, b, { amount: hi >= 1 ? 1 : (lo + hi) / 2 }))
        a = b
      }
    })
  }
  return out
}

/* ---------------- FCPXML ---------------- */

// XML に書けない制御文字は落とす
const esc = (s) => Array.from(String(s ?? '')).filter((c) => c >= ' ' || c === '\n' || c === '\t').join('')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const num = (v) => String(Math.round(v * 1e5) / 1e5 || 0)

/** フォルダのパス(Windows / Mac)を file:// の URL に */
export function folderUrl(folder) {
  const path = String(folder ?? '').trim().replace(/^["']|["']$/g, '').replace(/\\/g, '/').replace(/\/+$/, '')
  if (!path) return ''
  const unc = path.startsWith('//')
  const parts = path.replace(/^\/+/, '').split('/').map((s, i) => (i === 0 && /^[a-z]:$/i.test(s) ? s : encodeURIComponent(s)))
  return (unc ? 'file://' : 'file:///') + parts.join('/')
}

/** 絶対パスらしいか(C:\\… / \\\\サーバ\\… / /Users/…) */
export const isAbsoluteDir = (dir) => /^([A-Za-z]:[\\/]|[\\/])/.test(String(dir ?? '').trim().replace(/^["']/, ''))

/** 展開したあと timeline.fcpxml が置かれるフォルダ。Windows の「すべて展開」は ZIP と同じ名前のフォルダを作る */
export function extractedFolder(dir, zipName) {
  if (!isAbsoluteDir(dir)) return ''
  const d = String(dir).trim().replace(/^["']|["']$/g, '').replace(/[\\/]+$/, '')
  return `${d}${d.includes('\\') ? '\\' : '/'}${String(zipName).replace(/\.zip$/i, '')}`
}

/** Resolve のタイムラインは 16fps より遅くできないので、12 / 15fps は倍のコマ数にする(見た目の動きは同じ) */
export const timelineRate = (fps) => (fps < 16 ? 2 : 1)

/**
 * clips … davinciPlan → splitFades の結果に file(素材のファイル)を付けたもの:
 *   file = { name, w, h, disp(文字のときだけ), video(動画なら true), frames }
 * music … { name, seconds, volume, channels, rate } か null
 */
export function buildFcpxml({ title, width, height, fps, total, clips, music, root }) {
  const mult = timelineRate(fps)
  const rate = fps * mult
  const time = (f) => (f === 0 ? '0s' : `${f * mult}/${rate}s`)
  const res = [`<format id="r1" frameDuration="1/${rate}s" width="${width}" height="${height}" colorSpace="1-1-1 (Rec. 709)"/>`]
  let rid = 1
  const formats = new Map()
  const formatOf = (file) => {
    const key = `${file.w}x${file.h}:${file.video ? 1 : 0}`
    if (!formats.has(key)) {
      const id = `r${++rid}`
      formats.set(key, id)
      res.push(file.video
        ? `<format id="${id}" frameDuration="1/${rate}s" width="${file.w}" height="${file.h}" colorSpace="1-1-1 (Rec. 709)"/>`
        : `<format id="${id}" width="${file.w}" height="${file.h}"/>`)
    }
    return formats.get(key)
  }
  const src = (name) => `${root ? `${root}/` : './'}media/${encodeURIComponent(name)}`
  // Resolve はタイムラインのクリップ名に素材(asset)の名前を使い、クリップ側の name を読まない。
  // そのため、クリップ名ごとに、同じファイルを指すその名前の素材を別に立てる
  const assets = new Map()
  const assetOf = (file, name) => {
    const key = `${file.name}\n${name}`
    if (!assets.has(key)) {
      const format = formatOf(file)
      const id = `r${++rid}`
      assets.set(key, id)
      res.push(`<asset id="${id}" name="${esc(name)}" start="0s" duration="${file.video ? time(file.frames) : '0s'}" hasVideo="1" format="${format}" src="${esc(src(file.name))}"/>`)
    }
    return assets.get(key)
  }

  // 切り分けた動画は、続きのコマから使う(静止画はいつも頭から)
  const startOf = (c) => (c.file.video ? c.inF ?? 0 : 0)

  /** 位置・拡大・回転・不透明度。素材はまず枠に収まる大きさ(fit)で置かれるので、そこからの倍率にする */
  const adjusts = (c) => {
    const { file, poses } = c
    const t0 = startOf(c)
    const disp = file.disp ?? c.disp
    const fit = Math.min(width / file.w, height / file.h)
    const kx = disp.w / (file.w * fit)
    const ky = disp.h / (file.h * fit)
    const range = (f) => {
      let a = Infinity
      let b = -Infinity
      for (const q of poses) {
        a = Math.min(a, f(q))
        b = Math.max(b, f(q))
      }
      return b - a
    }
    // 位置は「枠の高さの何 %」で上が正、回転は反時計回りが正
    const param = (name, vals, text, tol) => {
      const keys = simplifyKeys(vals, tol)
      const attr = text(vals[0])
      if (keys.length < 2) return { attr, xml: '' }
      return { attr, xml: `<param name="${name}" value="${attr}"><keyframeAnimation>${keys.map((i) => `<keyframe time="${time(t0 + i)}" value="${text(vals[i])}" curve="linear"/>`).join('')}</keyframeAnimation></param>` }
    }
    const pos = param('position', poses.map((q) => [q.x, q.y]), ([x, y]) => `${num((x / height) * 100)} ${num((-y / height) * 100)}`, Math.max(0.5, 0.002 * Math.max(range((q) => q.x), range((q) => q.y))))
    const rot = param('rotation', poses.map((q) => [q.rot]), ([r]) => num(-r), Math.max(0.03, 0.002 * range((q) => q.rot)))
    const scl = param('scale', poses.map((q) => [q.scale]), ([s]) => `${num(s * kx)} ${num(s * ky)}`, Math.max(0.0005, 0.002 * range((q) => q.scale)))
    const amount = num(c.amount ?? 1)
    const mode = BLEND_MODE[c.blend]
    return '<adjust-conform type="fit"/>'
      + `<adjust-transform position="${pos.attr}" scale="${scl.attr}" rotation="${rot.attr}" anchor="0 0">${pos.xml}${rot.xml}${scl.xml}</adjust-transform>`
      + (amount !== '1' || mode ? `<adjust-blend amount="${amount}"${mode ? ` mode="${mode}"` : ''}/>` : '')
  }
  const element = (c) => {
    const tag = c.file.video ? 'asset-clip' : 'video'
    return `<${tag} ref="${assetOf(c.file, c.name)}" name="${esc(c.name)}" offset="${time(c.from)}" start="${time(startOf(c))}" duration="${time(c.to - c.from)}"${c.file.video ? ' srcEnable="video"' : ''}>${adjusts(c)}</${tag}>`
  }

  // フェードは、すき間(gap)とのあいだのクロスディゾルブにする
  let dissolveId = null
  const dissolve = (from, frames) => {
    if (!dissolveId) {
      dissolveId = `r${++rid}`
      res.push(`<effect id="${dissolveId}" name="Cross Dissolve" uid="FxPlug:4731E73A-8DAC-4113-9A30-AE85B1761265"/>`)
    }
    return `<transition name="Cross Dissolve" offset="${time(from)}" duration="${time(frames)}"><filter-video ref="${dissolveId}" name="Cross Dissolve"/></transition>`
  }

  // トラックごとに、クリップをすき間(gap)でつないだ1本のかたまりにする。
  // ばらばらに置くと、Resolve は時間の重ならないクリップを空いたトラックへ詰めてしまい、重なり順が変わることがある
  const lanes = [...new Set(clips.map((c) => c.track))].sort((a, b) => a - b).map((track) => {
    const out = []
    let at = 0
    for (const c of clips.filter((x) => x.track === track).sort((a, b) => a.from - b.from)) {
      if (c.from > at) out.push(`<gap name="Gap" offset="${time(at)}" start="0s" duration="${time(c.from - at)}"/>`)
      if (c.fadeIn) out.push(dissolve(c.from, c.fadeIn))
      out.push(element(c))
      if (c.fadeOut) out.push(dissolve(c.to - c.fadeOut, c.fadeOut))
      at = c.to
    }
    if (at < total) out.push(`<gap name="Gap" offset="${time(at)}" start="0s" duration="${time(total - at)}"/>`)
    return `<spine lane="${track + 1}" offset="0s">\n${out.join('\n')}\n</spine>`
  })
  if (music) {
    const id = `r${++rid}`
    const frames = Math.max(1, Math.min(total, Math.floor(music.seconds * fps + 1e-6)))
    const title = music.title ?? music.name
    res.push(`<asset id="${id}" name="${esc(title)}" start="0s" duration="${time(Math.max(1, Math.ceil(music.seconds * fps - 1e-6)))}" hasAudio="1" audioSources="1" audioChannels="${music.channels}" audioRate="${music.rate}" src="${esc(src(music.name))}"/>`)
    const db = music.volume > 0 ? Math.max(-96, 20 * Math.log10(music.volume)) : -96
    lanes.push(`<spine lane="-1" offset="0s">\n<asset-clip ref="${id}" name="${esc(title)}" offset="0s" start="0s" duration="${time(frames)}" srcEnable="audio">${Math.abs(db) > 0.01 ? `<adjust-volume amount="${num(db)}dB"/>` : ''}</asset-clip>\n</spine>`)
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE fcpxml>',
    '<fcpxml version="1.8">',
    `<resources>\n${res.join('\n')}\n</resources>`,
    `<library><event name="${esc(title)}"><project name="${esc(title)}">`,
    `<sequence format="r1" duration="${time(total)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k"><spine>`,
    `<gap name="Gap" offset="0s" start="0s" duration="${time(total)}">`,
    ...lanes,
    '</gap></spine></sequence></project></event></library>',
    '</fcpxml>',
    '',
  ].join('\n')
}

/* ---------------- 素材を作る ---------------- */

/**
 * 素材のファイル名。Resolve は名前で探し直すので、重ならないようにする。
 * 日本語は URL の書き方の違いで見つからなくなることがあるので、英数字だけにする(タイムライン上のクリップ名は日本語のまま)
 */
export function mediaNamer() {
  const taken = new Set()
  return (tag, original, ext) => {
    const dot = String(original ?? '').lastIndexOf('.')
    const stem = (dot > 0 ? original.slice(0, dot) : String(original ?? '')).replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40)
    const head = [tag, stem].filter(Boolean).join('_')
    let name = `${head}.${ext}`
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${head}_${i}.${ext}`
    taken.add(name.toLowerCase())
    return name
  }
}

async function drawPng(w, h, draw) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(w))
  canvas.height = Math.max(1, Math.round(h))
  draw(canvas.getContext('2d'), canvas.width, canvas.height)
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('画像を作れませんでした(大きすぎる可能性があります)')
  return { blob, w: canvas.width, h: canvas.height }
}

/** 文字を透明な PNG に。帯・影・動きのはみ出しぶんの余白を付ける(中心はレイヤーの中心のまま) */
function textPng(m) {
  const L = textLayout(m.layer)
  const pad = L.size * (m.layer.band || m.layer.line ? 4.5 : 1.2) + (m.layer.strokeWidth ?? 0) * 2
  const w = L.w + pad * 2
  const h = L.h + pad * 2
  // 拡大して使う文字は、ぼけないようにその大きさで描いておく
  const k = Math.min(Math.max(1, m.maxScale), 8192 / Math.max(w, h))
  return drawPng(w * k, h * k, (ctx, W, H) => drawText(ctx, { ...m.layer, blend: 'source-over' }, STILL, { anim: 'none', p: 1, out: false }, W, H, k))
    .then((r) => ({ ...r, disp: { w: r.w / k, h: r.h / k } }))
}

/** AudioBuffer を 16bit の WAV に(Resolve が読めない ogg など用) */
function wavBlob(buffer) {
  const ch = buffer.numberOfChannels
  const n = buffer.length
  const out = new DataView(new ArrayBuffer(44 + n * ch * 2))
  const str = (o, s) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)))
  str(0, 'RIFF')
  out.setUint32(4, 36 + n * ch * 2, true)
  str(8, 'WAVEfmt ')
  out.setUint32(16, 16, true)
  out.setUint16(20, 1, true)
  out.setUint16(22, ch, true)
  out.setUint32(24, buffer.sampleRate, true)
  out.setUint32(28, buffer.sampleRate * ch * 2, true)
  out.setUint16(32, ch * 2, true)
  out.setUint16(34, 16, true)
  str(36, 'data')
  out.setUint32(40, n * ch * 2, true)
  const data = Array.from({ length: ch }, (_, c) => buffer.getChannelData(c))
  for (let i = 0, o = 44; i < n; i++) for (let c = 0; c < ch; c++, o += 2) out.setInt16(o, Math.max(-1, Math.min(1, data[c][i])) * 32767, true)
  return new Blob([out.buffer], { type: 'audio/wav' })
}

function readme({ warnings, folder }) {
  return [
    'OP Maker → DaVinci Resolve',
    '',
    '1. この ZIP をフォルダに展開する(展開せずに中を開くと、素材が見つかりません)',
    ...(folder ? [`   ※ 次の場所になるように展開すると、素材が自動でつながります: ${folder}`] : []),
    '2. DaVinci Resolve で新しいプロジェクトを作る',
    '3. メニューの「ファイル > 読み込み > タイムライン」で timeline.fcpxml を選び、設定はそのままで OK',
    '4. 素材が見つからない・赤く(オフラインに)なるときは、展開した media フォルダを指定して再リンクする',
    '',
    '大きさがずれるときは、プロジェクト設定 > イメージスケーリング の「解像度が異なるファイル」が',
    '「全体をフレームに収める(Scale entire image to fit)」になっているか確かめてください(最初からそうなっています)。',
    '',
    '動画は、使っている範囲だけを切り抜いてあります。文字は画像で、出し方・消し方(フェードなど)は付いていません。文言を直すときは OP Maker で直して書き出し直してください。',
    ...(warnings.length ? ['', '確認してほしいところ:', ...warnings.map((w) => `- ${w}`)] : []),
  ].join('\r\n')
}

/** opts: project, spans, store, three, duration, placeholder, steps(動きとフェードを切り分けで表す), folder(展開したあと timeline.fcpxml が置かれる場所。省略可), title, onProgress(done, total, label), signal */
export async function exportDavinci({ project, spans, store, three, duration, placeholder = true, steps = false, folder = '', title, onProgress, signal }) {
  const fps = project.fps
  const mult = timelineRate(fps)
  const total = Math.max(1, Math.round(duration * fps))
  const clips = davinciPlan(project, spans, store, { placeholder })
  const nameOf = mediaNamer()
  const entries = []
  const warnings = new Set()
  const files = new Map()
  const repeat = (list) => (mult === 1 ? list : list.flatMap((v) => Array(mult).fill(v)))

  // 進み具合は、作るコマ数(静止画は 1)で数える
  const weight = (m) => (m.times ?? m.locals ?? [0]).length
  const todo = [...new Map(clips.map((c) => [c.media.key, c.media])).values()]
  const all = todo.reduce((n, m) => n + weight(m), 0)
  let done = 0

  for (const m of todo) {
    if (signal?.aborted) {
      const e = new Error('書き出しをやめました')
      e.name = 'AbortError'
      throw e
    }
    const label = m.type === 'video' ? '動画を切り抜いています…' : m.type === 'three' ? '3D を動画にしています…' : '画像・文字を用意しています…'
    onProgress?.(done, all, label)
    const bake = { fps: fps * mult, signal, onProgress: (d, t) => onProgress?.(done + (d / t) * weight(m), all, label) }
    let file
    let blob
    if (m.type === 'video' || m.type === 'three') {
      const item = m.type === 'video' ? store.get(m.id) : null
      const r = item
        ? await bakeVideoClip(item, repeat(m.times), bake)
        : await bakeThreeClip(three, m.three, store, repeat(m.locals), { ...bake, width: project.width, height: project.height })
      if (r.transparent) warnings.add(`${m.tag}: 透過動画「${project.assets[m.id]?.name ?? ''}」は、透明なところが黒くなります(合成モードをスクリーンにするなどで調整してください)`)
      blob = r.blob
      file = { name: nameOf(m.tag, item ? project.assets[m.id]?.name : '3D', 'mp4'), w: r.width, h: r.height, video: true, frames: weight(m) }
    } else {
      let r
      let name
      if (m.type === 'image') {
        const item = store.get(m.id)
        name = nameOf(m.tag, project.assets[m.id]?.name, 'png')
        // PNG はそのまま。ほかは、Resolve が読めない形式や写真の向き情報でずれないよう PNG に直す
        r = item.file.type === 'image/png' || (!item.file.type && /\.png$/i.test(item.file.name))
          ? { blob: item.file, w: item.width, h: item.height }
          : await drawPng(item.width, item.height, (ctx, W, H) => ctx.drawImage(item.el, 0, 0, W, H))
      } else if (m.type === 'text') {
        name = nameOf(m.tag, 'text', 'png')
        r = await textPng(m)
      } else if (m.type === 'placeholder') {
        name = nameOf(m.tag, 'number', 'png')
        r = await drawPng(project.width, project.height, (ctx, W, H) => drawPlaceholder(ctx, m.span, W, H, fps))
      } else {
        name = nameOf('color', m.color, 'png')
        r = await drawPng(project.width, project.height, (ctx, W, H) => {
          ctx.fillStyle = m.color
          ctx.fillRect(0, 0, W, H)
        })
      }
      blob = r.blob
      file = { name, w: r.w, h: r.h, disp: r.disp, video: false }
    }
    files.set(m.key, file)
    entries.push({ name: `media/${file.name}`, blob })
    done += weight(m)
  }

  let music = null
  const mu = store.get(project.music?.assetId)
  if (mu?.buffer) {
    const original = project.music.name || mu.file.name
    const ext = /\.(wav|mp3|m4a|flac)$/i.exec(mu.file.name)?.[1].toLowerCase()
    const name = nameOf('music', original, ext ?? 'wav')
    entries.push({ name: `media/${name}`, blob: ext ? mu.file : wavBlob(mu.buffer) })
    music = { name, title: original, seconds: mu.duration, volume: project.music.volume ?? 1, channels: mu.buffer.numberOfChannels, rate: mu.buffer.sampleRate }
  }
  for (const c of clips) if (BLEND_MODE[c.blend]) warnings.add(`${c.name}: 合成モードが「通常」になっていたら、インスペクタの「合成」で直してください(OP Maker では ${c.blend})`)

  const root = folderUrl(folder)
  const xml = buildFcpxml({ title, width: project.width, height: project.height, fps, total, music, root, clips: splitFades(clips, { steps }).map((c) => ({ ...c, file: files.get(c.media.key) })) })
  entries.unshift(
    { name: 'timeline.fcpxml', blob: new Blob([xml], { type: 'application/xml' }) },
    { name: 'README.txt', blob: new Blob(['\ufeff' + readme({ warnings: [...warnings], folder })], { type: 'text/plain' }) },
  )
  onProgress?.(all, all, 'まとめています…')
  return { blob: await writeZip(entries), warnings: [...warnings] }
}
