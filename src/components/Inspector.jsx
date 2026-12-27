import { AFTER_NAMES, EASE_NAMES, CUT_COLORS, EFFECT_ANCHOR_NAMES, EFFECT_DIR_NAMES, EFFECT_PRESETS, TEXT_ANIM_NAMES, TEXT_FONTS, TEXT_STYLE_BAND, BAND_FADE_NAMES, BAND_FADE_NAMES_V, TRANSITION_DEFAULT_DURATION, cutName, effectRange, layerPose, layerRange, trimLayerEnd, trimLayerStart } from '../engine/project.js'
import { fmtTime, textLayout } from '../engine/render.js'
import { VISUAL_ACCEPT } from '../engine/assets.js'
import { useRef, useState } from 'react'

const BLENDS = { 'source-over': '通常', multiply: '乗算', screen: 'スクリーン', overlay: 'オーバーレイ', lighter: '加算', darken: '比較(暗)', lighten: '比較(明)' }
const r1 = (v) => Math.round(v * 10) / 10
const r3 = (v) => Math.round(v * 1000) / 1000

function Num({ value, onChange, step = 1, min, max, width = 64 }) {
  return (
    <input
      type="number"
      style={{ width }}
      value={value}
      step={step}
      min={min}
      max={max}
      onChange={(e) => e.target.value !== '' && onChange(+e.target.value)}
    />
  )
}

function FileButton({ accept, onFile, children, className = '' }) {
  const ref = useRef(null)
  return (
    <>
      <button className={className} onClick={() => ref.current.click()}>{children}</button>
      <input
        ref={ref}
        type="file"
        accept={accept}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) onFile(f)
        }}
      />
    </>
  )
}

/** 右側: 今のカット(再生ヘッドの下のカット)の設定、レイヤー、モーション */
export default function Inspector({ project, span, local, assets, selectedLayerId, actions }) {
  if (!span) return <div className="inspector" />
  const cut = span.cut
  const layer = cut.layers.find((l) => l.id === selectedLayerId)
  const len = span.end - span.start
  const a = actions

  return (
    <div className="inspector">
      <section>
        <div className="cut-head">
          <span className="cut-num" style={{ background: cut.color }}>{cutName(span).split(' ')[0]}</span>
          <input className="grow" placeholder="カット名(例: タイトル、サビ頭)" value={cut.label} onChange={(e) => a.updateCut({ label: e.target.value }, 'label-' + cut.id)} />
        </div>
        <div className="muted small-text">
          {fmtTime(span.start, project.fps)} – {fmtTime(span.end, project.fps)} ・ {len.toFixed(3)}秒 / {Math.round(len * project.fps)}コマ
        </div>
        <div className="colors">
          {CUT_COLORS.map((c) => (
            <button key={c} className={`swatch ${c === cut.color ? 'on' : ''}`} style={{ background: c }} onClick={() => a.updateCut({ color: c })} />
          ))}
        </div>
        <textarea rows={2} placeholder="メモ(コンテの指示、歌詞など)" value={cut.memo} onChange={(e) => a.updateCut({ memo: e.target.value }, 'memo-' + cut.id)} />
        <div className="row">
          <button onClick={a.prevCut}>◀ 前</button>
          <button onClick={a.nextCut}>次 ▶</button>
          <span className="grow" />
          <button className="danger" onClick={a.removeCut} disabled={project.cuts.length <= 1}>カットを消す</button>
        </div>
      </section>

      <TransitionPanel project={project} span={span} actions={a} />

      <section>
        <h4>下地</h4>
        <p className="muted small-text">いちばん奥に敷く絵。差し替えがあれば差し替え、無ければ 3D、どちらも無ければカット番号の仮表示になります。</p>
        {cut.replace ? (
          <div className="box">
            <div>🎞 差し替え: <strong>{assets[cut.replace.assetId]?.name ?? '(素材なし)'}</strong> <span className="muted">(音は使いません)</span></div>
            {assets[cut.replace.assetId]?.kind === 'video' && (
              <label>
                動画のどこから <Num value={r3(cut.replace.offset ?? 0)} step={1 / project.fps} min={0} onChange={(v) => a.updateCut({ replace: { ...cut.replace, offset: Math.max(0, v) } }, 'rep-off')} /> 秒
                <span className="muted"> (素材 {r1(assets[cut.replace.assetId]?.duration ?? 0)}秒 / カット {r1(len)}秒)</span>
              </label>
            )}
            <label>
              はめ方
              <select value={cut.replace.fit ?? 'cover'} onChange={(e) => a.updateCut({ replace: { ...cut.replace, fit: e.target.value } })}>
                <option value="cover">画面いっぱい(はみ出しは切る)</option>
                <option value="contain">全体が収まるように</option>
              </select>
            </label>
            <div className="row">
              <FileButton accept={VISUAL_ACCEPT} onFile={a.replaceCut}>別の素材に替える</FileButton>
              <button onClick={() => a.updateCut({ replace: null })}>差し替えをやめる</button>
            </div>
          </div>
        ) : (
          <div className="row">
            <FileButton accept={VISUAL_ACCEPT} onFile={a.replaceCut}>🎞 動画 / 画像で差し替え</FileButton>
          </div>
        )}
        <div className="row">
          {cut.three ? (
            <>
              <button onClick={a.openThree}>🧊 3D を編集</button>
              <label className="inline"><input type="checkbox" checked={cut.three.enabled} onChange={(e) => a.updateCut({ three: { ...cut.three, enabled: e.target.checked } })} /> 使う</label>
              <span className="muted">{cut.three.objects.length}個 / カメラキー {cut.three.camera.keys.length}</span>
              <span className="grow" />
              <button className="small danger" onClick={() => a.updateCut({ three: null })}>3D を消す</button>
            </>
          ) : (
            <button onClick={a.openThree}>🧊 3D レイアウトを作る</button>
          )}
        </div>
        {cut.three && (
          <div className="row">
            <button className="small" onClick={a.copyThreeToNext}>この 3D を次のカットへ写す</button>
          </div>
        )}
      </section>

      <section>
        <h4>レイヤー <span className="muted">(下ほど手前)</span></h4>
        <div className="row">
          <button onClick={a.addPaint}>🖌 ペイントを足す</button>
          <FileButton accept={VISUAL_ACCEPT} onFile={a.addLayerFile}>＋ 画像 / 動画</FileButton>
          <button onClick={a.addText} title="キャスト・スタッフ表記などの文字を、再生位置から出す">🔤 文字を足す</button>
          <select className="add-effect" value="" onChange={(e) => e.target.value && a.addEffect(e.target.value)} title="白飛び・暗転などを、カットの頭か尻にレイヤーとして足す">
            <option value="">✨ エフェクトを足す</option>
            <optgroup label="カット頭">
              {['whiteHead', 'flashHead', 'blackHead'].map((k) => <option key={k} value={k}>{EFFECT_PRESETS[k].name}</option>)}
            </optgroup>
            <optgroup label="カット尻">
              {['whiteTail', 'blackTail'].map((k) => <option key={k} value={k}>{EFFECT_PRESETS[k].name}</option>)}
            </optgroup>
          </select>
        </div>
        <ul className="list layers">
          {cut.layers.map((l, i) => (
            <li key={l.id} className={l.id === selectedLayerId ? 'on' : ''} onClick={() => a.selectLayer(l.id)}>
              <button className="icon" onClick={(e) => { e.stopPropagation(); a.updateLayer(l.id, { visible: !l.visible }) }}>{l.visible ? '👁' : '—'}</button>
              <span className="grow ellipsis">{l.type === 'paint' ? '🖌' : l.type === 'video' ? '🎞' : l.type === 'effect' ? '✨' : l.type === 'text' ? '🔤' : '🖼'} {l.name}</span>
              {l.type === 'effect' && <span className="muted small-text">{EFFECT_ANCHOR_NAMES[l.anchor]} {(l.duration ?? 0).toFixed(2)}s</span>}
              {l.keys.length > 0 && <span className="muted">◆{l.keys.length}</span>}
              <button className="icon" disabled={i === 0} onClick={(e) => { e.stopPropagation(); a.moveLayer(l.id, -1) }}>▲</button>
              <button className="icon" disabled={i === cut.layers.length - 1} onClick={(e) => { e.stopPropagation(); a.moveLayer(l.id, 1) }}>▼</button>
            </li>
          ))}
          {cut.layers.length === 0 && <li className="muted">まだありません</li>}
        </ul>
      </section>

      {layer && <LayerPanel project={project} layer={layer} local={local} len={len} asset={assets[layer.assetId]} actions={a} />}
    </div>
  )
}

/** 前のカットからのオーバーラップ(境目をまたいで2つのカットを混ぜる)。白飛び・暗転はエフェクトレイヤーで */
function TransitionPanel({ project, span, actions: a }) {
  if (span.index === 0) return null
  const tr = span.cut.transition?.type === 'dissolve' ? span.cut.transition : null
  const fps = project.fps
  const setLen = (v) => a.updateCut({ transition: { ...tr, duration: Math.max(1 / fps, Math.round(v * fps) / fps) } }, 'tr-len-' + span.cut.id)
  return (
    <section>
      <h4>前のカットからのつなぎ</h4>
      <div className="row wrap">
        <button className={`small ${!tr ? 'primary' : ''}`} onClick={() => a.updateCut({ transition: null })}>カット(そのまま)</button>
        <button className={`small ${tr ? 'primary' : ''}`} onClick={() => a.updateCut({ transition: { type: 'dissolve', duration: tr?.duration ?? TRANSITION_DEFAULT_DURATION.dissolve } })}>オーバーラップ</button>
      </div>
      {tr && (
        <label>
          長さ <Num value={r3(tr.duration)} step={1 / fps} min={1 / fps} onChange={setLen} /> 秒
          <span className="muted"> ({Math.round(tr.duration * fps)}コマ)</span>
        </label>
      )}
      <p className="muted small-text">白飛び・暗転・フラッシュは、下の「レイヤー」の ✨ から、カットの頭か尻にエフェクトとして足します。</p>
    </section>
  )
}

/** エフェクトレイヤー(白飛び・暗転など)の設定 */
function EffectPanel({ project, layer, local, len, actions: a }) {
  const fps = project.fps
  const q = (v) => Math.max(1 / fps, Math.min(len, Math.round(v * fps) / fps))
  const set = (patch, key) => a.updateLayer(layer.id, patch, key)
  const dur = Math.min(len, layer.duration ?? 0)
  const { a: from, b: to } = effectRange(layer, len)
  return (
    <>
      <h5>エフェクト</h5>
      <div className="row wrap">
        <span className="muted small-text">置く所</span>
        {Object.entries(EFFECT_ANCHOR_NAMES).map(([v, n]) => (
          <button key={v} className={`small ${layer.anchor === v ? 'primary' : ''}`}
            onClick={() => set({ anchor: v, dir: layer.dir === 'hold' ? 'hold' : v === 'head' ? 'out' : 'in' })}>{n}</button>
        ))}
      </div>
      <label>
        長さ <Num value={r3(dur)} step={1 / fps} min={1 / fps} max={len} onChange={(v) => set({ duration: q(v) }, 'fx-len-' + layer.id)} /> 秒
        <span className="muted"> ({Math.round(dur * fps)}コマ / カット {len.toFixed(2)}秒)</span>
      </label>
      <input type="range" min={1 / fps} max={Math.max(1 / fps, len)} step={1 / fps} value={dur} onChange={(e) => set({ duration: q(+e.target.value) }, 'fx-len-' + layer.id)} />
      <div className="row wrap">
        <button className="small" onClick={() => set({ duration: q(layer.anchor === 'tail' ? len - local : local) })} title="再生ヘッドの位置まで伸ばす / 縮める">再生位置まで</button>
        <button className="small" onClick={() => set({ duration: q(len) })}>カット全体</button>
        {[4, 6, 8, 12].map((f) => <button key={f} className="small" onClick={() => set({ duration: q(f / fps) })}>{f}コマ</button>)}
      </div>
      <div className="row wrap">
        <span className="muted small-text">変わり方</span>
        {Object.entries(EFFECT_DIR_NAMES).map(([v, n]) => (
          <button key={v} className={`small ${(layer.dir ?? 'out') === v ? 'primary' : ''}`} onClick={() => set({ dir: v })}>{n}</button>
        ))}
      </div>
      <label>
        カーブ
        <select value={layer.curve ?? 'inout'} onChange={(e) => set({ curve: e.target.value })}>
          {Object.entries(EASE_NAMES).filter(([v]) => v !== 'hold').map(([v, n]) => <option key={v} value={v}>{n}</option>)}
        </select>
      </label>
      <div className="row wrap">
        <span className="muted small-text">色</span>
        <button className={`swatch ${layer.color === '#ffffff' ? 'on' : ''}`} style={{ background: '#fff' }} onClick={() => set({ color: '#ffffff' })} />
        <button className={`swatch ${layer.color === '#000000' ? 'on' : ''}`} style={{ background: '#000' }} onClick={() => set({ color: '#000000' })} />
        <input type="color" value={layer.color ?? '#ffffff'} onChange={(e) => set({ color: e.target.value }, 'fx-col-' + layer.id)} />
      </div>
      <label>
        濃さ <input type="range" min="0" max="1" step="0.01" value={layer.strength ?? 1} onChange={(e) => set({ strength: +e.target.value }, 'fx-str-' + layer.id)} />
        <span className="num">{Math.round((layer.strength ?? 1) * 100)}%</span>
      </label>
      <p className="muted small-text">
        カットの頭から {from.toFixed(2)}〜{to.toFixed(2)}秒 にかかります。{layer.anchor === 'tail' ? 'カットの尺を変えても尻にくっついたままです。' : ''}
        タイムラインの帯の端をドラッグしても長さを変えられます。リストでこれより下(手前)のレイヤーは、白飛びの上に残ります。
      </p>
    </>
  )
}

function LayerPanel({ project, layer, local, len, asset, actions: a }) {
  const pose = layerPose(layer, local)
  const keyHere = layer.keys.find((k) => Math.abs(k.t - local) <= 0.5 / project.fps)
  const set = (patch) => a.setPose(layer.id, patch, `pose-${layer.id}-${Object.keys(patch)[0]}`)
  const keys = [...layer.keys].sort((x, y) => x.t - y.t)
  return (
    <section>
      <h4>
        <input value={layer.name} onChange={(e) => a.updateLayer(layer.id, { name: e.target.value }, 'lname')} />
      </h4>
      <div className="row">
        {layer.type === 'paint' && <button className="primary" onClick={() => a.openPaint(layer.id)}>🖌 描く</button>}
        <button onClick={() => a.duplicateLayer(layer.id)}>複製</button>
        <button onClick={() => a.copyLayerToNext(layer.id)} title="次のカットにも同じレイヤーを置く">次のカットへ写す</button>
        <span className="grow" />
        <button className="danger" onClick={() => a.removeLayer(layer.id)}>消す</button>
      </div>
      <label>
        合成
        <select value={layer.blend} onChange={(e) => a.updateLayer(layer.id, { blend: e.target.value })}>
          {Object.entries(BLENDS).map(([v, n]) => <option key={v} value={v}>{n}</option>)}
        </select>
      </label>

      {layer.type === 'text' && <TextPanel project={project} layer={layer} local={local} actions={a} />}
      {layer.type !== 'effect' && <LayerTiming key={layer.id} project={project} layer={layer} local={local} len={len} asset={asset} actions={a} />}
      {layer.type === 'effect' ? <EffectPanel project={project} layer={layer} local={local} len={len} actions={a} /> : <>

      <h5>位置・動き {keyHere ? <span className="key-badge">◆ キーの上</span> : layer.keys.length ? <span className="muted">(キーの間)</span> : <span className="muted">(動かない)</span>}</h5>
      <div className="pose-grid">
        <label>X <Num value={r1(pose.x)} onChange={(x) => set({ x })} /></label>
        <label>Y <Num value={r1(pose.y)} onChange={(y) => set({ y })} /></label>
        <label>拡大 <Num value={r3(pose.scale)} step={0.01} onChange={(scale) => set({ scale: Math.max(0.001, scale) })} /></label>
        <label>回転 <Num value={r1(pose.rot)} onChange={(rot) => set({ rot })} /></label>
        <label className="span2">
          不透明度 <input type="range" min="0" max="1" step="0.01" value={pose.opacity} onChange={(e) => set({ opacity: +e.target.value })} />
          <span className="num">{Math.round(pose.opacity * 100)}%</span>
        </label>
      </div>
      <div className="row wrap">
        <button className="small" onClick={() => set({ x: 0, y: 0 })}>中央へ</button>
        {layer.type !== 'text' && <button className="small" onClick={() => a.fitLayer(layer.id, 'cover')}>画面いっぱい</button>}
        {layer.type !== 'text' && <button className="small" onClick={() => a.fitLayer(layer.id, 'contain')}>収める</button>}
        <button className="small" onClick={() => set({ scale: 1, rot: 0 })}>等倍</button>
      </div>

      <h5>キーフレーム</h5>
      <div className="row wrap">
        <button onClick={() => a.addKey(layer.id)} disabled={!!keyHere}>◆ 再生位置にキー</button>
        <button className="small" onClick={() => a.motionPreset(layer.id, 'slideL')}>左から入る</button>
        <button className="small" onClick={() => a.motionPreset(layer.id, 'slideR')}>右から入る</button>
        <button className="small" onClick={() => a.motionPreset(layer.id, 'zoomIn')}>じわ寄り</button>
        <button className="small" onClick={() => a.motionPreset(layer.id, 'panUp')}>上へ PAN</button>
        <button className="small" onClick={() => a.motionPreset(layer.id, 'fadeIn')}>F.I.</button>
        <button className="small" onClick={() => a.motionPreset(layer.id, 'fadeOut')}>F.O.</button>
      </div>
      <ul className="list keys">
        {keys.map((k) => (
          <li key={k.id} className={k === keyHere ? 'on' : ''}>
            <button className="small" onClick={() => a.seekLocal(k.t)}>◆ {k.t.toFixed(2)}s</button>
            <select value={k.ease} onChange={(e) => a.updateKey(layer.id, k.id, { ease: e.target.value })} title="次のキーまでの動き方">
              {Object.entries(EASE_NAMES).map(([v, n]) => <option key={v} value={v}>{n}</option>)}
            </select>
            <span className="grow" />
            <button className="small danger" onClick={() => a.removeKey(layer.id, k.id)}>✕</button>
          </li>
        ))}
        {keys.length === 0 && <li className="muted">キーが無いレイヤーは止まったまま。キーを2つ以上打つと間を動きます(カット {len.toFixed(3)}秒)</li>}
      </ul>
      </>}
    </section>
  )
}

const PLACES = [
  [-1, -1, '左上'], [0, -1, '上'], [1, -1, '右上'],
  [-1, 0, '左'], [0, 0, '中央'], [1, 0, '右'],
  [-1, 1, '左下'], [0, 1, '下'], [1, 1, '右下'],
]

/** 文字レイヤー: 文言・見た目・出し方 */
function TextPanel({ project, layer, local, actions: a }) {
  const fps = project.fps
  const set = (patch, key) => a.updateLayer(layer.id, patch, key)
  const setText = (text) => {
    const first = (layer.text ?? '').split('\n')[0]
    // 名前を自分で付けていなければ、名前も1行目に合わせる
    const auto = !layer.name || layer.name === first || layer.name === '文字'
    set(auto ? { text, name: text.split('\n')[0] || '文字' } : { text }, 'txt-' + layer.id)
  }
  const place = (cx, cy) => {
    const L = textLayout(layer)
    const s = layerPose(layer, local).scale
    const m = project.height * 0.06
    const x = cx * Math.max(0, project.width / 2 - m - (L.w * s) / 2)
    const y = cy * Math.max(0, project.height / 2 - m - (L.h * s) / 2)
    // 横書きは置いた側に揃える(縦書きは揃えが上下なのでそのまま)
    if (cx !== 0 && !layer.vertical) set({ align: cx < 0 ? 'left' : 'right' })
    a.setPose(layer.id, { x, y })
  }
  const dur = (v) => Math.max(0, Math.round(v * fps) / fps)
  return (
    <>
      <h5>文字</h5>
      <textarea rows={3} value={layer.text ?? ''} placeholder="例: 主人公 / 声 山田花子" onChange={(e) => setText(e.target.value)} />
      <div className="row wrap">
        <label className="inline">大きさ <Num value={layer.size ?? 64} min={4} onChange={(v) => set({ size: Math.max(4, v) }, 'tsize-' + layer.id)} /></label>
        <input type="range" min="12" max="300" step="1" value={layer.size ?? 64} onChange={(e) => set({ size: +e.target.value }, 'tsize-' + layer.id)} />
      </div>
      <div className="row wrap">
        <select value={layer.font ?? 'gothic'} onChange={(e) => set({ font: e.target.value, fontCustom: '' })}>
          {Object.entries(TEXT_FONTS).map(([v, f]) => <option key={v} value={v}>{f.name}</option>)}
        </select>
        <input style={{ width: 120 }} placeholder="フォント名(任意)" value={layer.fontCustom ?? ''} onChange={(e) => set({ fontCustom: e.target.value }, 'tfont-' + layer.id)} title="PC に入っているフォントの名前。空なら左の種類" />
        <label className="inline"><input type="checkbox" checked={!!layer.bold} onChange={(e) => set({ bold: e.target.checked })} /> 太字</label>
      </div>
      <div className="row wrap">
        <span className="muted small-text">色</span>
        <input type="color" value={layer.color ?? '#ffffff'} onChange={(e) => set({ color: e.target.value }, 'tcol-' + layer.id)} />
        <span className="muted small-text">フチ</span>
        <Num value={layer.strokeWidth ?? 0} min={0} max={40} width={48} onChange={(v) => set({ strokeWidth: Math.max(0, v) }, 'tsw-' + layer.id)} />
        <input type="color" value={layer.strokeColor ?? '#000000'} onChange={(e) => set({ strokeColor: e.target.value }, 'tsc-' + layer.id)} />
        <label className="inline"><input type="checkbox" checked={!!layer.shadow} onChange={(e) => set({ shadow: e.target.checked })} /> 影</label>
      </div>
      <div className="row wrap">
        <button className={`small ${!layer.vertical ? 'primary' : ''}`} onClick={() => set({ vertical: false })}>横書き</button>
        <button className={`small ${layer.vertical ? 'primary' : ''}`} onClick={() => set({ vertical: true, align: 'left' })}>縦書き</button>
      </div>
      <div className="row wrap">
        <span className="muted small-text">揃え</span>
        {(layer.vertical ? [['left', '上'], ['center', '中'], ['right', '下']] : [['left', '左'], ['center', '中'], ['right', '右']]).map(([v, n]) => (
          <button key={v} className={`small ${(layer.align ?? 'center') === v ? 'primary' : ''}`} onClick={() => set({ align: v })}>{n}</button>
        ))}
        <label className="inline">{layer.vertical ? '列間' : '行間'} <Num value={layer.lineHeight ?? 1.35} step={0.05} min={0.5} width={52} onChange={(v) => set({ lineHeight: Math.max(0.5, v) }, 'tlh-' + layer.id)} /></label>
        <label className="inline">字間 <Num value={layer.letterSpacing ?? 0} step={0.02} width={52} onChange={(v) => set({ letterSpacing: v }, 'tls-' + layer.id)} /></label>
      </div>
      <h5>背景の帯 <button className="small" onClick={() => set(TEXT_STYLE_BAND)} title="黒帯がにじんで溶け、下に色の線が入る見た目にする">帯付きにする</button></h5>
      <div className="row wrap">
        <label className="inline"><input type="checkbox" checked={!!layer.band} onChange={(e) => set({ band: e.target.checked })} /> 帯</label>
        {layer.band && <>
          <input type="color" value={layer.bandColor ?? '#000000'} onChange={(e) => set({ bandColor: e.target.value }, 'tbc-' + layer.id)} />
          <select value={layer.bandFade ?? 'left'} onChange={(e) => set({ bandFade: e.target.value })}>
            {Object.entries(layer.vertical ? BAND_FADE_NAMES_V : BAND_FADE_NAMES).map(([v, n]) => <option key={v} value={v}>{n}</option>)}
          </select>
        </>}
      </div>
      {layer.band && <>
        <label>
          濃さ <input type="range" min="0" max="1" step="0.01" value={layer.bandOpacity ?? 0.75} onChange={(e) => set({ bandOpacity: +e.target.value }, 'tbo-' + layer.id)} />
          <span className="num">{Math.round((layer.bandOpacity ?? 0.75) * 100)}%</span>
        </label>
        <label>
          にじみ <input type="range" min="0" max="1" step="0.01" value={layer.bandSoft ?? 0.5} onChange={(e) => set({ bandSoft: +e.target.value }, 'tbs-' + layer.id)} />
          <span className="num">{Math.round((layer.bandSoft ?? 0.5) * 100)}%</span>
        </label>
      </>}
      <div className="row wrap">
        <label className="inline"><input type="checkbox" checked={!!layer.line} onChange={(e) => set({ line: e.target.checked })} /> {layer.vertical ? '左に線' : '下に線'}</label>
        {layer.line && <input type="color" value={layer.lineColor ?? '#46d2e6'} onChange={(e) => set({ lineColor: e.target.value }, 'tlc-' + layer.id)} />}
      </div>
      <div className="row wrap">
        <span className="muted small-text">置く所</span>
        <div className="place-grid">
          {PLACES.map(([cx, cy, n]) => <button key={n} className="small" onClick={() => place(cx, cy)}>{n}</button>)}
        </div>
      </div>
      <div className="row wrap">
        <label className="inline">
          出し方
          <select value={layer.inAnim ?? 'none'} onChange={(e) => set({ inAnim: e.target.value })}>
            {Object.entries(TEXT_ANIM_NAMES).map(([v, n]) => <option key={v} value={v}>{n}</option>)}
          </select>
        </label>
        {layer.inAnim !== 'none' && <label className="inline"><Num value={layer.inDur ?? 0.5} step={1 / fps} min={0} width={56} onChange={(v) => set({ inDur: dur(v) }, 'tind-' + layer.id)} /> 秒</label>}
      </div>
      <div className="row wrap">
        <label className="inline">
          消し方
          <select value={layer.outAnim ?? 'none'} onChange={(e) => set({ outAnim: e.target.value })}>
            {Object.entries(TEXT_ANIM_NAMES).map(([v, n]) => <option key={v} value={v}>{n}</option>)}
          </select>
        </label>
        {layer.outAnim !== 'none' && <label className="inline"><Num value={layer.outDur ?? 0.5} step={1 / fps} min={0} width={56} onChange={(v) => set({ outDur: dur(v) }, 'toutd-' + layer.id)} /> 秒</label>}
      </div>
      <p className="muted small-text">プレビューの文字をドラッグで移動、ホイール / ピンチで拡大できます。消し方は「消す」時刻(カット全体ならカットの終わり)に向けてかかります。</p>
    </>
  )
}

/** 秒の入力。コマに丸めた値で打ちかけの数字が書き換わらないように、打っている間は打ったままを見せる */
function TimeNum({ value, onChange, step }) {
  const [draft, setDraft] = useState(null)
  return (
    <input
      type="number"
      style={{ width: 64 }}
      value={draft ?? r3(value)}
      step={step}
      onChange={(e) => {
        setDraft(e.target.value)
        if (e.target.value !== '') onChange(+e.target.value)
      }}
      onBlur={() => setDraft(null)}
    />
  )
}

/** レイヤーの表示時間(カットの中で、いつ出していつ消すか)。動画は素材の使う所も */
function LayerTiming({ project, layer, local, len, asset, actions: a }) {
  const fps = project.fps
  const q = (v) => Math.round(v * fps) / fps
  const isVideo = layer.type === 'video'
  const start = layer.start ?? 0
  const offset = layer.offset ?? 0
  const dur = asset?.duration ?? 0
  const playLen = Math.max(0, dur - offset)
  const { a: from, b: to } = layerRange(layer, len)
  const set = (patch, key) => a.updateLayer(layer.id, patch, key)
  const setStart = (v, key) => set(trimLayerStart(layer, v, len, fps), key)
  const setEnd = (v, key) => set(trimLayerEnd(layer, v, len, fps), key)
  return (
    <>
      <h5>表示時間 <span className="muted">{Math.max(0, to - from).toFixed(2)}秒 / カット {len.toFixed(2)}秒</span></h5>
      <div className="pose-grid">
        <label>出す <TimeNum value={start} step={1 / fps} onChange={(v) => setStart(v, 'lstart-' + layer.id)} /> 秒</label>
        <label>消す <TimeNum value={to} step={1 / fps} onChange={(v) => setEnd(v, 'lend-' + layer.id)} /> 秒</label>
      </div>
      <div className="row wrap">
        <button className="small primary" onClick={() => setStart(local)}>▼ 再生位置から出す</button>
        <button className="small primary" onClick={() => setEnd(local)}>▼ 再生位置で消す</button>
        <button className="small" onClick={() => set({ start: 0, showLen: null })}>カット全体</button>
      </div>
      {isVideo && (
        <>
          <label>素材の頭 <TimeNum value={offset} step={1 / fps} onChange={(v) => set({ offset: q(Math.max(0, v)) }, 'loff')} /> 秒</label>
          {dur > 0 && (
            <div className="row wrap">
              <button className="small" onClick={() => set({ start: q(len - playLen), showLen: null })} title="素材の最後のコマがカットの終わりに来るように">素材の終わりをカット終わりに合わせる</button>
            </div>
          )}
          <label>
            素材が終わったら
            <select value={layer.after ?? 'hold'} onChange={(e) => set({ after: e.target.value })}>
              {Object.entries(AFTER_NAMES).map(([v, n]) => <option key={v} value={v}>{n}</option>)}
            </select>
          </label>
        </>
      )}
      <p className="muted small-text">
        {isVideo && (dur > 0 ? `素材は ${(start + playLen).toFixed(2)}秒 で終わります。` : '素材の長さは不明です。')}
        タイムラインの帯の左右の端をドラッグすると出す / 消す時刻、真ん中をドラッグすると全体が動きます(拍に吸着、Alt で吸着なし)。
      </p>
    </>
  )
}
