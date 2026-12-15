import { AFTER_NAMES, EASE_NAMES, CUT_COLORS, TRANSITION_DEFAULT_DURATION, TRANSITION_NAMES, cutName, layerPose } from '../engine/project.js'
import { fmtTime } from '../engine/render.js'
import { VISUAL_ACCEPT } from '../engine/assets.js'
import { useRef } from 'react'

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
        </div>
        <ul className="list layers">
          {cut.layers.map((l, i) => (
            <li key={l.id} className={l.id === selectedLayerId ? 'on' : ''} onClick={() => a.selectLayer(l.id)}>
              <button className="icon" onClick={(e) => { e.stopPropagation(); a.updateLayer(l.id, { visible: !l.visible }) }}>{l.visible ? '👁' : '—'}</button>
              <span className="grow ellipsis">{l.type === 'paint' ? '🖌' : l.type === 'video' ? '🎞' : '🖼'} {l.name}</span>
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

const TRANSITION_HINT = {
  white: '境目でいちばん白くなります。長さは境目の前後に半分ずつ。',
  black: '境目で真っ暗になります。長さは境目の前後に半分ずつ。',
  flash: '境目でパッと白くなり、このカットが白から戻ってきます。',
  dissolve: '境目から、前のカットの上にこのカットがじわっと重なります。',
}

/** 前のカットからこのカットへの画面転換 */
function TransitionPanel({ project, span, actions: a }) {
  const tr = span.cut.transition
  const first = span.index === 0
  const fps = project.fps
  const setType = (type) => {
    if (!type) return a.updateCut({ transition: null })
    // 種類を変えたら、その種類のふつうの長さにする(長さを変えていたらそのまま)
    const keep = tr && tr.duration !== TRANSITION_DEFAULT_DURATION[tr.type]
    a.updateCut({ transition: { type, duration: keep ? tr.duration : TRANSITION_DEFAULT_DURATION[type] } })
  }
  const setLen = (v) => a.updateCut({ transition: { ...tr, duration: Math.max(1 / fps, Math.round(v * fps) / fps) } }, 'tr-len-' + span.cut.id)
  return (
    <section>
      <h4>{first ? '曲の頭の出し方' : '前のカットからのつなぎ'}</h4>
      <div className="row wrap">
        <button className={`small ${!tr ? 'primary' : ''}`} onClick={() => setType(null)}>カット(そのまま)</button>
        {Object.entries(TRANSITION_NAMES)
          .filter(([v]) => !(first && v === 'dissolve'))
          .map(([v, n]) => (
            <button key={v} className={`small ${tr?.type === v ? 'primary' : ''}`} onClick={() => setType(v)}>{n}</button>
          ))}
      </div>
      {tr && (
        <>
          <label>
            長さ <Num value={r3(tr.duration)} step={1 / fps} min={1 / fps} onChange={setLen} /> 秒
            <span className="muted"> ({Math.round(tr.duration * fps)}コマ)</span>
          </label>
          <p className="muted small-text">{TRANSITION_HINT[tr.type]}{first && (tr.type === 'white' || tr.type === 'black') ? '(先頭のカットなので、後ろ半分だけ使います)' : ''}</p>
        </>
      )}
    </section>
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

      {layer.type === 'video' && <VideoTiming project={project} layer={layer} local={local} len={len} asset={asset} actions={a} />}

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
        <button className="small" onClick={() => a.fitLayer(layer.id, 'cover')}>画面いっぱい</button>
        <button className="small" onClick={() => a.fitLayer(layer.id, 'contain')}>収める</button>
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
    </section>
  )
}

/** 動画レイヤーの出すタイミング(タイトルの透過動画などを、カットの途中から出す) */
function VideoTiming({ project, layer, local, len, asset, actions: a }) {
  const fps = project.fps
  const q = (v) => Math.round(v * fps) / fps
  const start = layer.start ?? 0
  const offset = layer.offset ?? 0
  const dur = asset?.duration ?? 0
  const playLen = Math.max(0, dur - offset)
  const end = start + playLen
  const set = (patch, key) => a.updateLayer(layer.id, patch, key)
  return (
    <>
      <h5>出すタイミング</h5>
      <div className="pose-grid">
        <label>出す時刻 <Num value={r3(start)} step={1 / fps} onChange={(v) => set({ start: q(v) }, 'lstart')} /> 秒</label>
        <label>素材の頭 <Num value={r3(offset)} step={1 / fps} min={0} onChange={(v) => set({ offset: q(Math.max(0, v)) }, 'loff')} /> 秒</label>
      </div>
      <div className="row wrap">
        <button className="small primary" onClick={() => set({ start: q(local) })}>▼ 再生位置から出す</button>
        <button className="small" onClick={() => set({ start: 0 })}>カットの頭から</button>
        {dur > 0 && <button className="small" onClick={() => set({ start: q(len - playLen) })} title="素材の最後のコマがカットの終わりに来るように">カット終わりに合わせる</button>}
      </div>
      <label>
        終わったら
        <select value={layer.after ?? 'hold'} onChange={(e) => set({ after: e.target.value })}>
          {Object.entries(AFTER_NAMES).map(([v, n]) => <option key={v} value={v}>{n}</option>)}
        </select>
      </label>
      <p className="muted small-text">
        カットの頭から {start.toFixed(2)}秒 に出て、{dur > 0 ? `${end.toFixed(2)}秒 で素材が終わります` : '素材の長さは不明です'}(カット {len.toFixed(2)}秒)。
        タイムラインの帯をドラッグしても動かせます(拍に吸着、Alt で吸着なし)。
      </p>
    </>
  )
}
