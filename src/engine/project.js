/**
 * プロジェクト(OP / MV 1本)のデータと、それを扱う純粋な関数。
 *
 * 時間はすべて「曲の頭からの秒」。カットは開始時刻だけを持ち、終わりは次のカットの頭
 * (最後のカットは曲の終わり)。だから曲を流しながら好きなタイミングでカットを足していける。
 *
 * 座標は 2D がプロジェクト解像度のピクセルで、画面の中央が (0, 0)、右と下が正。
 * 回転は度(時計回りが正)。
 */
import { uid } from './ids.js'

export const APP_ID = 'op-maker'
export const PROJECT_VERSION = 1

export const CUT_COLORS = ['#e85d75', '#f0a04b', '#e8d34f', '#6cc56c', '#4fb3d9', '#7b7ff0', '#c06ee0', '#8a8f98']

export function newProject() {
  return {
    app: APP_ID,
    version: PROJECT_VERSION,
    title: '無題のOP',
    width: 1920,
    height: 1080,
    fps: 24,
    bpm: 0, // 0 = グリッドなし
    beatOffset: 0,
    duration: 90, // 曲が無いときの尺(秒)
    music: null, // { assetId, name, volume }
    assets: {}, // id → { id, name, kind, path }
    cuts: [newCut(0, 0)],
  }
}

export function newCut(start, index = 0) {
  return {
    id: uid('cut'),
    start: Math.max(0, start),
    label: '',
    memo: '',
    color: CUT_COLORS[index % CUT_COLORS.length],
    replace: null, // { assetId, offset } … 動画 / 画像で丸ごと差し替え(音は使わない)
    three: null, // 3D レイアウト(three.js)
    layers: [],
    transition: null, // { type: 'dissolve', duration } … 前のカットからのオーバーラップ(null = ふつうのカット)。白飛び・暗転はエフェクトレイヤーで
  }
}

/** 2D レイヤー。image / video / paint は素材(assetId)を持つ。effect は素材なしで画面全体に色を塗る */
export function newLayer(type, { name, assetId = null, width = 0, height = 0 } = {}) {
  if (type === 'effect') return newEffectLayer()
  if (type === 'text') return newTextLayer()
  return {
    id: uid('ly'),
    type, // 'image' | 'video' | 'paint'
    name: name ?? (type === 'paint' ? 'ペイント' : type),
    assetId,
    width, // 素材の元の大きさ(ペイントはプロジェクト解像度)
    height,
    visible: true,
    blend: 'source-over',
    base: { x: 0, y: 0, scale: 1, rot: 0, opacity: 1 },
    keys: [], // { id, t(カット頭からの秒), x, y, scale, rot, opacity, ease }
    // start … カットの頭から何秒で出すか(動画はマイナスなら途中から)
    // showLen … 出してから何秒で消すか(null ならカットの終わりまで。カットの尺を変えてもついてくる)
    // 動画だけが使う: offset … 素材の何秒目から使うか、after … 素材が終わったら 'hold'(最後のコマで止める) / 'hide' / 'loop'
    start: 0,
    showLen: null,
    offset: 0,
    after: 'hold',
  }
}

/* ---------------- エフェクトレイヤー(白飛び・暗転・フラッシュ) ---------------- */

/**
 * カットの中に置く、画面全体を色で塗るレイヤー。ほかのレイヤーと同じくリストの順に重なるので、
 * 上にタイトルなどを置けば白飛びの上に文字が残る。
 *   anchor   … 'head'(カットの頭から)/ 'tail'(カットの終わりまで。カットの尺を変えても尻にくっついたまま)
 *   duration … かかる長さ(秒)
 *   dir      … 'out' 色から明ける(濃い→透明)/ 'in' 色に飛ぶ(透明→濃い)/ 'hold' ずっと塗る
 *   curve    … 変わり方(EASE_NAMES と同じ名前)
 *   strength … いちばん濃いときの不透明度
 */
export function newEffectLayer(preset = 'whiteHead') {
  const p = EFFECT_PRESETS[preset] ?? EFFECT_PRESETS.whiteHead
  return {
    id: uid('ly'),
    type: 'effect',
    name: p.name,
    assetId: null,
    width: 0,
    height: 0,
    visible: true,
    blend: 'source-over',
    base: { x: 0, y: 0, scale: 1, rot: 0, opacity: 1 },
    keys: [],
    color: p.color,
    anchor: p.anchor,
    duration: p.duration,
    dir: p.dir,
    curve: p.curve,
    strength: 1,
  }
}

export const EFFECT_PRESETS = {
  whiteHead: { name: '白から明ける', color: '#ffffff', anchor: 'head', dir: 'out', duration: 0.5, curve: 'inout' },
  whiteTail: { name: '白飛び', color: '#ffffff', anchor: 'tail', dir: 'in', duration: 0.5, curve: 'inout' },
  flashHead: { name: 'フラッシュ', color: '#ffffff', anchor: 'head', dir: 'out', duration: 0.33, curve: 'out' },
  blackHead: { name: '暗転明け', color: '#000000', anchor: 'head', dir: 'out', duration: 0.5, curve: 'inout' },
  blackTail: { name: '暗転', color: '#000000', anchor: 'tail', dir: 'in', duration: 0.5, curve: 'inout' },
}
export const EFFECT_DIR_NAMES = { out: '色から明ける', in: '色に飛ぶ', hold: 'ずっと塗る' }
export const EFFECT_ANCHOR_NAMES = { head: 'カット頭', tail: 'カット尻' }

/** エフェクトがかかる範囲(カット頭からの秒)。len はカットの尺 */
export function effectRange(layer, len) {
  const d = Math.max(0, Math.min(len, layer.duration ?? 0))
  return layer.anchor === 'tail' ? { a: Math.max(0, len - d), b: len } : { a: 0, b: d }
}

/** エフェクトの、カット頭から local 秒の時点の不透明度(0 なら描かない) */
export function effectAlpha(layer, local, len) {
  const { a, b } = effectRange(layer, len)
  if (b <= a || local < a - 1e-9 || local >= b) return 0
  const strength = Math.max(0, Math.min(1, layer.strength ?? 1))
  if (layer.dir === 'hold') return strength
  const k = ease(layer.curve ?? 'inout', (local - a) / (b - a))
  return strength * (layer.dir === 'in' ? k : 1 - k)
}

/* ---------------- 文字レイヤー(キャスト・スタッフ表記など) ---------------- */

/**
 * ベタ打ちの文字。位置・動き・表示時間は画像レイヤーと同じ(base / keys / start / showLen)。
 *   size … 文字の大きさ(プロジェクト解像度のピクセル)。拡大(scale)はその上にかかる
 *   inAnim / outAnim … 出るとき / 消えるときの文字の出し方(TEXT_ANIM_NAMES)、inDur / outDur … その長さ(秒)
 */
export function newTextLayer(text = 'テキスト') {
  return {
    id: uid('ly'),
    type: 'text',
    name: text.split('\n')[0] || '文字',
    assetId: null,
    width: 0,
    height: 0,
    visible: true,
    blend: 'source-over',
    base: { x: 0, y: 0, scale: 1, rot: 0, opacity: 1 },
    keys: [],
    start: 0,
    showLen: null,
    offset: 0,
    after: 'hold',
    text,
    font: 'gothic',
    fontCustom: '',
    size: 64,
    bold: true,
    color: '#ffffff',
    align: 'center', // 縦書きでは left / center / right が 上 / 中 / 下
    vertical: false,
    lineHeight: 1.35,
    letterSpacing: 0, // 文字の大きさに対する比
    strokeColor: '#000000',
    strokeWidth: 0, // ピクセル(0 = フチなし)
    shadow: true,
    // 背景の帯(にじんで背景に溶ける黒帯)と、帯の下に引く線
    band: false,
    bandColor: '#000000',
    bandOpacity: 0.75,
    bandFade: 'left', // 'left' | 'right' | 'both' | 'none' … 長くぼかして溶かす側(縦書きは left = 上 / right = 下)
    bandSoft: 0.5, // 縁のにじみ 0〜1
    line: false,
    lineColor: '#46d2e6',
    inAnim: 'fade',
    inDur: 0.5,
    outAnim: 'fade',
    outDur: 0.5,
  }
}

export const BAND_FADE_NAMES = { left: '左へ溶ける', right: '右へ溶ける', both: '両側へ溶ける', none: '溶かさない' }
export const BAND_FADE_NAMES_V = { left: '上へ溶ける', right: '下へ溶ける', both: '上下へ溶ける', none: '溶かさない' }

/** 「帯付き」の見た目(黒帯がにじんで溶け、下に色の線)。文言や位置はそのまま */
export const TEXT_STYLE_BAND = { band: true, bandColor: '#000000', bandOpacity: 0.8, bandFade: 'left', bandSoft: 0.5, line: true, lineColor: '#46d2e6', font: 'mincho', fontCustom: '', bold: false, color: '#ffffff', strokeWidth: 0, shadow: true }

export const TEXT_FONTS = {
  gothic: { name: 'ゴシック', css: '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Meiryo", system-ui, sans-serif' },
  mincho: { name: '明朝', css: '"Hiragino Mincho ProN", "Yu Mincho", "YuMincho", "MS PMincho", serif' },
  maru: { name: '丸ゴシック', css: '"Hiragino Maru Gothic ProN", "M PLUS Rounded 1c", "Kosugi Maru", "Yu Gothic", sans-serif' },
  mono: { name: '等幅', css: 'ui-monospace, "BIZ UDGothic", "MS Gothic", monospace' },
}

/** canvas の font に渡す文字列(大きさはピクセル) */
export function textFont(layer, size = layer.size ?? 64) {
  const family = layer.fontCustom?.trim() ? `"${layer.fontCustom.trim().replace(/"/g, '')}", ${TEXT_FONTS.gothic.css}` : (TEXT_FONTS[layer.font] ?? TEXT_FONTS.gothic).css
  return `${layer.bold ? 700 : 400} ${Math.max(1, size)}px ${family}`
}

/**
 * 文字の出し方。消えるときは同じ動きを逆に回す(タイプ → 後ろから消える、1文字ずつ → 頭から消える)
 *   fade … 全体がふわっと / type … 1文字ずつパッと(タイプライター) / chars … 1文字ずつふわっと浮かぶ
 *   rise … 下から浮かび上がる / wipe … 左から拭くように
 */
export const TEXT_ANIM_NAMES = { none: 'なし(パッと)', fade: 'フェード', type: 'タイプ(1文字ずつ)', chars: '1文字ずつふわっと', rise: '下から浮かぶ', wipe: '左からワイプ' }

/**
 * 文字レイヤーの、カット頭から local 秒の時点の出かた。出ていなければ null。
 *   anim … 今かかっている動き('none' ならそのまま)、p … その進み(0 = 何も見えない、1 = 全部見える)、out … 消える側か
 * 出る動きと消える動きが重なるほど短いときは、見え方の少ないほうを使う
 */
export function textAnimState(layer, local, len) {
  const { a, b } = layerRange(layer, len)
  if (local < a - 1e-6 || local >= b - 1e-6) return null
  const inD = layer.inAnim && layer.inAnim !== 'none' ? Math.max(0, layer.inDur ?? 0) : 0
  const outD = layer.outAnim && layer.outAnim !== 'none' ? Math.max(0, layer.outDur ?? 0) : 0
  const pin = inD > 0 ? Math.min(1, (local - a) / inD) : 1
  const pout = outD > 0 ? Math.min(1, (b - local) / outD) : 1
  if (pin >= 1 && pout >= 1) return { anim: 'none', p: 1, out: false }
  if (pin <= pout) return { anim: layer.inAnim, p: Math.max(0, pin), out: false }
  return { anim: layer.outAnim, p: Math.max(0, pout), out: true }
}

/** 1文字ずつの動き(type / chars)で、n 文字のうち i 番目(0 始まり)の見え方 0〜1 */
export function charProgress(anim, p, i, n, out = false) {
  if (n <= 0) return 1
  // 消えるときは、タイプは後ろから、1文字ずつは頭から消える
  if (anim === 'type') return p * n > i + 1e-9 ? 1 : 0
  const j = out ? n - 1 - i : i
  const w = Math.min(1, 4 / n) // 1文字が出きるまでにかかる割合(重なりながら順に出る)
  const s = n > 1 ? (j / (n - 1)) * (1 - w) : 0
  return Math.max(0, Math.min(1, (p - s) / w))
}

export const AFTER_NAMES = { hold: '最後のコマで止める', hide: '消える', loop: 'くり返す' }

/** レイヤーを出す範囲(カット頭からの秒、カットの中に収めたもの)。len はカットの尺 */
export function layerRange(layer, len) {
  const start = layer.start ?? 0
  return { a: Math.max(0, start), b: layer.showLen == null ? len : Math.min(len, start + layer.showLen) }
}

/** 出す時刻を変える(消す時刻はそのまま)。updateLayer に渡す差分を返す */
export function trimLayerStart(layer, time, len, fps) {
  const end = layer.showLen == null ? null : (layer.start ?? 0) + layer.showLen
  let start = Math.min(Math.round(time * fps) / fps, (end ?? len) - 1 / fps)
  if (layer.type !== 'video') start = Math.max(0, start)
  return { start, showLen: end == null ? null : end - start }
}

/** 消す時刻を変える(出す時刻はそのまま)。カットの終わりまで伸ばすと「カットの終わりまで」になる */
export function trimLayerEnd(layer, time, len, fps) {
  const start = layer.start ?? 0
  if (time >= len - 0.5 / fps) return { showLen: null }
  const end = Math.max(Math.max(0, start) + 1 / fps, Math.round(time * fps) / fps)
  return { showLen: end - start }
}

/**
 * レイヤーが、カットの頭から local 秒の時点で素材の何秒目を出すか(画像・ペイントは出ているかどうかだけに使う)。
 * まだ出る前、または終わって消えるときは null。duration は素材の長さ(秒、0 なら不明)
 */
export function layerMediaTime(layer, local, duration = 0) {
  const t = local - (layer.start ?? 0)
  if (t < -1e-6) return null
  if (layer.showLen != null && t >= layer.showLen - 1e-6) return null
  const inPoint = layer.offset ?? 0
  const len = duration > 0 ? duration - inPoint : 0
  if (len > 0 && t >= len) {
    const after = layer.after ?? 'hold'
    if (after === 'hide') return null
    if (after === 'loop') return inPoint + (t % len)
    return duration
  }
  return inPoint + Math.max(0, t)
}

export const KEY_PROPS = ['x', 'y', 'scale', 'rot', 'opacity']

/* ---------------- カットの並び ---------------- */

export function projectDuration(p, musicDuration = 0) {
  return Math.max(0.5, musicDuration > 0 ? musicDuration : p.duration || 0)
}

export function sortCuts(cuts) {
  return [...cuts].sort((a, b) => a.start - b.start)
}

/** カットの [start, end) とその番号(1 始まり) */
export function cutSpans(p, duration) {
  const cuts = sortCuts(p.cuts)
  // カットの頭はフレームの区切りにそろえる。拍吸着や再生中の打ち込みでコマの途中に頭が来ると、
  // 書き出しのそのコマ(タイムライン上は新しいカットのコマ)に前のカットの絵が1コマ残ってしまうため
  const fps = p.fps > 0 ? p.fps : 0
  const q = (t) => (fps ? Math.round(t * fps) / fps : t)
  return cuts.map((c, i) => {
    const start = q(c.start)
    return {
      cut: c,
      index: i,
      number: i + 1,
      start,
      end: i + 1 < cuts.length ? Math.max(start, q(cuts[i + 1].start)) : Math.max(start, duration),
    }
  })
}

/** 時刻 t のカット(span)。t が最初のカットより前なら最初のカット */
export function spanAt(spans, t) {
  if (spans.length === 0) return null
  let found = spans[0]
  for (const s of spans) {
    if (s.start <= t + 1e-9) found = s
    else break
  }
  return found
}

export const cutName = (span) => (span.cut.label ? `C${pad(span.number)} ${span.cut.label}` : `C${pad(span.number)}`)
export const pad = (n, w = 2) => String(n).padStart(w, '0')

/**
 * 時刻 t にカットを足す。すでにそこ(minGap 以内)にカットの頭があれば足さない。
 * 足したカットの id(足さなかったら null)と新しいプロジェクトを返す
 */
export function addCutAt(p, t, minGap = 1 / 24) {
  const time = Math.max(0, t)
  if (p.cuts.some((c) => Math.abs(c.start - time) < minGap)) return { project: p, id: null }
  const cut = newCut(time, p.cuts.length)
  return { project: { ...p, cuts: sortCuts([...p.cuts, cut]) }, id: cut.id }
}

/** カットを消す。そのぶんは前のカットが伸びて埋める。最後の1つは消さない */
export function removeCut(p, id) {
  if (p.cuts.length <= 1) return p
  let cuts = p.cuts.filter((c) => c.id !== id)
  // 先頭のカットを消したら、次のカットを 0 秒からにする(頭に穴を空けない)
  cuts = sortCuts(cuts)
  if (cuts[0].start > 0 && !p.cuts.some((c) => c.id !== id && c.start === 0)) {
    cuts = [{ ...cuts[0], start: 0 }, ...cuts.slice(1)]
  }
  return { ...p, cuts }
}

/** カットの頭を動かす。前後のカットを越えないように挟む(先頭のカットは 0 のまま) */
export function moveCutStart(p, id, t, minLen = 1 / 24) {
  const cuts = sortCuts(p.cuts)
  const i = cuts.findIndex((c) => c.id === id)
  if (i <= 0) return p
  const lo = cuts[i - 1].start + minLen
  const hi = i + 1 < cuts.length ? cuts[i + 1].start - minLen : Infinity
  const start = Math.min(hi, Math.max(lo, t))
  return updateCut(p, id, { start })
}

export function updateCut(p, id, patch) {
  return {
    ...p,
    cuts: p.cuts.map((c) => (c.id === id ? { ...c, ...(typeof patch === 'function' ? patch(c) : patch) } : c)),
  }
}

export function updateLayer(p, cutId, layerId, patch) {
  return updateCut(p, cutId, (c) => ({
    layers: c.layers.map((l) => (l.id === layerId ? { ...l, ...(typeof patch === 'function' ? patch(l) : patch) } : l)),
  }))
}

/* ---------------- 画面転換(トランジション) ---------------- */

/**
 * カットの頭(前のカットとの境目)に付ける転換。境目をまたいで2つのカットを混ぜるものだけ。
 *   dissolve … 前のカットの上に次のカットがじわっと重なる(長さは境目から後ろ)
 * 白飛び・暗転・フラッシュは、カットの中のエフェクトレイヤー(newEffectLayer)で付ける。
 * white / black / flash は古いファイルの読み込み用(parseProject でエフェクトレイヤーに直す)
 */
export const TRANSITION_NAMES = { dissolve: 'オーバーラップ' }
const OLD_TRANSITIONS = { white: true, black: true, flash: true }
export const TRANSITION_DEFAULT_DURATION = { white: 0.5, black: 0.67, flash: 0.33, dissolve: 0.5 }

/** 転換の長さ(このカットの尺に収める) */
function transitionLen(spans, i) {
  const s = spans[i]
  const tr = s?.cut.transition
  if (!tr || !TRANSITION_NAMES[tr.type] || i === 0) return 0
  return Math.min(Math.max(0, tr.duration ?? TRANSITION_DEFAULT_DURATION[tr.type]), s.end - s.start)
}

/**
 * 時刻 t の転換の状態。
 *   under … { span, alpha } オーバーラップ中に下に描く前のカットと、上の(今の)カットの不透明度
 * 何も無ければ null
 */
export function transitionAt(spans, t) {
  const span = spanAt(spans, t)
  if (!span) return null
  const d = transitionLen(spans, span.index)
  const local = t - span.start
  if (d > 0 && local < d) return { under: { span: spans[span.index - 1], alpha: ease('inout', local / d) } }
  return null
}

/* ---------------- 拍(BPM)グリッド ---------------- */

export function beatLength(p) {
  return p.bpm > 0 ? 60 / p.bpm : 0
}

/** 近い拍に吸着(BPM が無ければフレームに) */
export function snapTime(p, t, { beats = true } = {}) {
  const bl = beatLength(p)
  if (beats && bl > 0) {
    const n = Math.round((t - (p.beatOffset || 0)) / bl)
    return Math.max(0, (p.beatOffset || 0) + n * bl)
  }
  return Math.max(0, Math.round(t * p.fps) / p.fps)
}

export const frameOf = (p, t) => Math.round(t * p.fps)

/* ---------------- モーション(キーフレーム) ---------------- */

const EASES = {
  linear: (x) => x,
  in: (x) => x * x,
  out: (x) => 1 - (1 - x) * (1 - x),
  inout: (x) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2),
  hold: () => 0,
}
export const EASE_NAMES = { linear: '等速', inout: 'ゆっくり出入り', in: 'ゆっくり出る', out: 'ゆっくり止まる', hold: '止め(パッと切替)' }

export function ease(name, x) {
  return (EASES[name] ?? EASES.linear)(Math.min(1, Math.max(0, x)))
}

/**
 * レイヤーの、カット頭から local 秒の時点の姿勢。
 * キーが無ければ base。キーが1つ以上あればキーの間を補間(前後ははみ出さず端のキーで止める)。
 * 補間のカーブは「区間の始まりのキー」の ease を使う
 */
export function layerPose(layer, local) {
  const keys = layer.keys
  if (!keys || keys.length === 0) return { ...layer.base }
  const sorted = keys.length > 1 ? [...keys].sort((a, b) => a.t - b.t) : keys
  if (local <= sorted[0].t) return pick(sorted[0])
  const last = sorted[sorted.length - 1]
  if (local >= last.t) return pick(last)
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]
    const b = sorted[i + 1]
    if (local >= a.t && local <= b.t) {
      const span = b.t - a.t
      const k = span > 0 ? ease(a.ease, (local - a.t) / span) : 1
      const out = {}
      for (const prop of KEY_PROPS) out[prop] = a[prop] + (b[prop] - a[prop]) * k
      return out
    }
  }
  return pick(last)
}

const pick = (k) => ({ x: k.x, y: k.y, scale: k.scale, rot: k.rot, opacity: k.opacity })

/**
 * local 秒の時点の姿勢を pose にする。
 * キーが無いレイヤーは base を書き換える(動かないレイヤー)。
 * キーがあれば、その時刻(1コマ以内)のキーを書き換え、無ければキーを足す。
 * autoKey が false なら、キーがあってもキーは作らず全キーを同じだけずらす(全体の位置合わせ)
 */
export function setPose(layer, local, pose, { fps = 24, autoKey = true } = {}) {
  const next = { ...layerPose(layer, local), ...pose }
  if (!layer.keys || layer.keys.length === 0) return { ...layer, base: next }
  if (!autoKey) {
    const cur = layerPose(layer, local)
    const d = {}
    for (const prop of KEY_PROPS) d[prop] = next[prop] - cur[prop]
    return {
      ...layer,
      keys: layer.keys.map((k) => {
        const out = { ...k }
        for (const prop of KEY_PROPS) out[prop] = k[prop] + d[prop]
        return out
      }),
    }
  }
  const tol = 0.5 / fps
  const hit = layer.keys.find((k) => Math.abs(k.t - local) <= tol)
  if (hit) return { ...layer, keys: layer.keys.map((k) => (k === hit ? { ...k, ...next } : k)) }
  return { ...layer, keys: [...layer.keys, { id: uid('k'), t: local, ease: 'inout', ...next }].sort((a, b) => a.t - b.t) }
}

/** 今の姿勢でキーを打つ(キーが無いレイヤーなら、base と同じ姿勢の最初のキーになる) */
export function addKey(layer, local, { fps = 24 } = {}) {
  const pose = layerPose(layer, local)
  const tol = 0.5 / fps
  if (layer.keys.some((k) => Math.abs(k.t - local) <= tol)) return layer
  return { ...layer, keys: [...layer.keys, { id: uid('k'), t: local, ease: 'inout', ...pose }].sort((a, b) => a.t - b.t) }
}

export function removeKey(layer, keyId) {
  const keys = layer.keys.filter((k) => k.id !== keyId)
  // 最後のキーを消したら、その姿勢で止まったレイヤーに戻す
  if (keys.length === 0) {
    const k = layer.keys.find((x) => x.id === keyId)
    return { ...layer, keys, base: k ? pick(k) : layer.base }
  }
  return { ...layer, keys }
}

/* ---------------- 3D カメラ ---------------- */

/** 3D のカメラ姿勢(カット頭から local 秒)。キーの間を補間 */
export function cameraPose(three, local) {
  const keys = three?.camera?.keys ?? []
  const fallback = three?.camera?.base ?? DEFAULT_CAMERA
  if (keys.length === 0) return { ...fallback }
  const sorted = [...keys].sort((a, b) => a.t - b.t)
  if (local <= sorted[0].t) return camPick(sorted[0])
  const last = sorted[sorted.length - 1]
  if (local >= last.t) return camPick(last)
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]
    const b = sorted[i + 1]
    if (local >= a.t && local <= b.t) {
      const span = b.t - a.t
      const k = span > 0 ? ease(a.ease, (local - a.t) / span) : 1
      const lerp3 = (u, v) => u.map((x, j) => x + (v[j] - x) * k)
      return { pos: lerp3(a.pos, b.pos), target: lerp3(a.target, b.target), fov: a.fov + (b.fov - a.fov) * k, roll: (a.roll ?? 0) + ((b.roll ?? 0) - (a.roll ?? 0)) * k }
    }
  }
  return camPick(last)
}

const camPick = (k) => ({ pos: [...k.pos], target: [...k.target], fov: k.fov, roll: k.roll ?? 0 })

export const DEFAULT_CAMERA = { pos: [0, 1.6, 6], target: [0, 1, 0], fov: 40, roll: 0 }

export function newThree() {
  return {
    enabled: true,
    sky: '#9cc7e8',
    ground: '#6f8f5a',
    fog: 0,
    sun: { dir: [0.5, 1, 0.3], intensity: 2.2 },
    objects: [],
    camera: { base: { ...DEFAULT_CAMERA }, keys: [] },
  }
}

export const PRIMITIVES = {
  cube: '立方体',
  sphere: '球',
  cylinder: '円柱',
  cone: '円錐',
  plane: '板(地面)',
  landscape: '地形',
  billboard: '看板(画像)',
}

export function newObject3D(type, extra = {}) {
  const base = {
    id: uid('ob'),
    type,
    name: PRIMITIVES[type] ?? type,
    pos: [0, type === 'plane' || type === 'landscape' ? 0 : 0.5, 0],
    rot: [0, 0, 0], // 度、XYZ
    scale: type === 'plane' ? [20, 1, 20] : type === 'landscape' ? [60, 6, 60] : [1, 1, 1],
    color: type === 'plane' ? '#7a9a62' : type === 'landscape' ? '#7f9b66' : '#d9d4c7',
    seed: type === 'landscape' ? Math.floor(Math.random() * 10000) : 0,
    assetId: null, // billboard の画像
  }
  return { ...base, ...extra }
}

/* ---------------- 素材の使われ方 ---------------- */

/** プロジェクトの中で使われている素材 id */
export function usedAssetIds(p) {
  const ids = new Set()
  if (p.music?.assetId) ids.add(p.music.assetId)
  for (const c of p.cuts) {
    if (c.replace?.assetId) ids.add(c.replace.assetId)
    for (const l of c.layers) if (l.assetId) ids.add(l.assetId)
    for (const o of c.three?.objects ?? []) if (o.assetId) ids.add(o.assetId)
  }
  return ids
}

/**
 * 素材ごとに、どこで使われているかの短い説明。素材の一覧に出す。
 * spans は cutSpans の結果(カット番号を付けるため)。返すのは Map(id → ['曲', 'C03 差し替え', …])
 */
export function assetUsages(p, spans) {
  const out = new Map()
  const put = (id, label) => {
    if (!id) return
    if (!out.has(id)) out.set(id, [])
    const list = out.get(id)
    if (!list.includes(label)) list.push(label)
  }
  put(p.music?.assetId, '曲')
  for (const s of spans) {
    const c = s.cut
    const name = cutName(s).split(' ')[0]
    put(c.replace?.assetId, `${name} 差し替え`)
    for (const l of c.layers) put(l.assetId, `${name} ${l.name}`)
    for (const o of c.three?.objects ?? []) put(o.assetId, `${name} 3D ${o.name}`)
  }
  return out
}

/** 素材ごとに、使っているカットの番号(C03 など)。曲は '曲'。Map(id → ['C03', 'C05']) */
export function assetCutTags(p, spans) {
  const out = new Map()
  const put = (id, tag) => {
    if (!id) return
    if (!out.has(id)) out.set(id, [])
    if (!out.get(id).includes(tag)) out.get(id).push(tag)
  }
  put(p.music?.assetId, '曲')
  for (const s of spans) {
    const tag = cutName(s).split(' ')[0]
    for (const id of usedAssetIds({ music: null, cuts: [s.cut] })) put(id, tag)
  }
  return out
}

/**
 * ダウンロードするときの名前。どのカットのものか分かるよう、頭にカット番号を付ける。
 * 'C03_夕焼け.mp4'、2つのカットで使っていれば 'C03-C05_夕焼け.mp4'、曲は '曲_テーマ.wav'
 */
export function assetDownloadName(name, tags = []) {
  const clean = String(name ?? '').replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '').trim() || 'file'
  if (!tags.length) return clean
  const head = tags.length > 3 ? `${tags[0]}ほか${tags.length - 1}` : tags.join('-')
  return `${head}_${clean}`
}

/** 使われていない素材を表から落とす(保存の前に) */
export function pruneAssets(p) {
  const used = usedAssetIds(p)
  const assets = {}
  for (const [id, a] of Object.entries(p.assets)) if (used.has(id)) assets[id] = a
  return { ...p, assets }
}

/* ---------------- 読み込み時の検査 ---------------- */

export function parseProject(text) {
  let data
  try {
    data = typeof text === 'string' ? JSON.parse(text) : text
  } catch {
    throw new Error('プロジェクトファイルが読めません(JSON が壊れています)')
  }
  if (!data || data.app !== APP_ID) throw new Error('OP Maker のプロジェクトではありません')
  const base = newProject()
  const p = { ...base, ...data }
  p.assets = data.assets && typeof data.assets === 'object' ? data.assets : {}
  p.cuts = Array.isArray(data.cuts) && data.cuts.length > 0 ? data.cuts : base.cuts
  p.cuts = sortCuts(
    p.cuts.map((c, i) => ({
      ...newCut(0, i),
      ...c,
      layers: (c.layers ?? []).map((l) => ({ ...newLayer(l.type), ...l, id: l.id ?? uid('ly'), base: { ...newLayer(l.type).base, ...l.base }, keys: l.keys ?? [] })),    })),
  )
  p.cuts = migrateTransitions(p.cuts, p.fps)
  delete p.bundle
  return p
}

/**
 * 古いファイルの白フェード / 暗転 / 白フラッシュ(カットの境目に付いていた転換)を、エフェクトレイヤーに直す。
 *   白フェード / 暗転 … 前のカットの尻に「飛ぶ」、このカットの頭に「明ける」を半分ずつ
 *   白フラッシュ     … このカットの頭に「フラッシュ」
 */
export function migrateTransitions(cuts, fps = 24) {
  const out = cuts.map((c) => ({ ...c, layers: [...c.layers] }))
  const q = (t) => Math.max(1 / fps, Math.round(t * fps) / fps)
  out.forEach((c, i) => {
    const tr = c.transition
    if (!tr || !OLD_TRANSITIONS[tr.type]) return
    c.transition = null
    const d = Math.max(0, tr.duration ?? TRANSITION_DEFAULT_DURATION[tr.type])
    if (tr.type === 'flash') {
      c.layers.push({ ...newEffectLayer('flashHead'), duration: q(d) })
      return
    }
    const black = tr.type === 'black'
    c.layers.push({ ...newEffectLayer(black ? 'blackHead' : 'whiteHead'), duration: q(d / 2) })
    if (i > 0) out[i - 1].layers.push({ ...newEffectLayer(black ? 'blackTail' : 'whiteTail'), duration: q(d / 2) })
  })
  return out
}
