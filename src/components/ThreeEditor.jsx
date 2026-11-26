import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'
import { DEFAULT_CAMERA, EASE_NAMES, PRIMITIVES, cameraPose, newObject3D } from '../engine/project.js'
import { applyCamera, applyTransform, makeMesh } from '../engine/threeScene.js'
import { uid } from '../engine/ids.js'
import { IMAGE_ACCEPT } from '../engine/assets.js'

const DEG = 180 / Math.PI
const r2 = (v) => Math.round(v * 100) / 100
const v3 = (v) => [r2(v.x), r2(v.y), r2(v.z)]

function rotateAround(p, c, yawDeg) {
  const a = yawDeg / DEG
  const dx = p[0] - c[0]
  const dz = p[2] - c[2]
  return [c[0] + dx * Math.cos(a) - dz * Math.sin(a), p[1], c[2] + dx * Math.sin(a) + dz * Math.cos(a)]
}

/** 今のカメラから、カット頭→終わりの2つのキーを作る簡易カメラワーク */
const PRESETS = {
  dollyIn: ['ドリーイン(寄る)', (c) => ({ ...c, pos: c.pos.map((x, i) => x + (c.target[i] - x) * 0.4) })],
  dollyOut: ['ドリーアウト(引く)', (c) => ({ ...c, pos: c.pos.map((x, i) => x - (c.target[i] - x) * 0.6) })],
  panL: ['パン 左', (c) => ({ ...c, target: rotateAround(c.target, c.pos, -20) })],
  panR: ['パン 右', (c) => ({ ...c, target: rotateAround(c.target, c.pos, 20) })],
  tiltUp: ['ティルトアップ', (c) => ({ ...c, target: [c.target[0], c.target[1] + 2.5, c.target[2]] })],
  orbitL: ['回り込み 左', (c) => ({ ...c, pos: rotateAround(c.pos, c.target, -40) })],
  orbitR: ['回り込み 右', (c) => ({ ...c, pos: rotateAround(c.pos, c.target, 40) })],
  craneUp: ['クレーンアップ', (c) => ({ ...c, pos: [c.pos[0], c.pos[1] + 2, c.pos[2]], target: [c.target[0], c.target[1] + 0.8, c.target[2]] })],
  truckR: ['トラック(横移動) 右', (c) => {
    const dx = c.target[0] - c.pos[0]
    const dz = c.target[2] - c.pos[2]
    const l = Math.hypot(dx, dz) || 1
    const side = [-dz / l * 2, 0, dx / l * 2]
    return { ...c, pos: c.pos.map((x, i) => x + side[i]), target: c.target.map((x, i) => x + side[i]) }
  }],
  zoomIn: ['ズームイン(画角)', (c) => ({ ...c, fov: Math.max(8, c.fov * 0.55) })],
}

/**
 * カットの 3D レイアウト。物体を置いて、カメラを動かしてキーを打つ。
 *   カメラで見る … 画面のドラッグがそのままカメラの操作(回す / 2本指で寄る・ずらす)
 *   全体を見る   … 外から見て配置する(撮影カメラは枠で表示)
 */
export default function ThreeEditor({ three, length, cutStart, player, store, title, aspect, onChange, onSeal, onAddImage, onClose }) {
  const viewRef = useRef(null)
  const [mode, setMode] = useState('camera')
  const [gizmo, setGizmo] = useState('translate')
  const [sel, setSel] = useState(null)
  const [localT, setLocalT] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [autoKey, setAutoKey] = useState(true)
  const R = useRef(null) // three.js の道具一式
  const latest = useRef({ three, localT, autoKey, mode, onChange, onSeal })
  latest.current = { three, localT, autoKey, mode, onChange, onSeal }
  const fileRef = useRef(null)

  const pose = useMemo(() => cameraPose(three, localT), [three, localT])
  const keys = useMemo(() => [...three.camera.keys].sort((a, b) => a.t - b.t), [three.camera.keys])

  /* ---------------- 準備 ---------------- */
  useEffect(() => {
    const el = viewRef.current
    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    renderer.outputColorSpace = THREE.SRGBColorSpace
    el.appendChild(renderer.domElement)

    const scene = new THREE.Scene()
    const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1.1)
    const sun = new THREE.DirectionalLight(0xffffff, 2)
    sun.castShadow = true
    sun.shadow.mapSize.set(2048, 2048)
    Object.assign(sun.shadow.camera, { left: -25, right: 25, top: 25, bottom: -25, near: 1, far: 100 })
    scene.add(hemi, sun)
    const grid = new THREE.GridHelper(40, 40, 0x666666, 0x3a3a3a)
    grid.material.transparent = true
    grid.material.opacity = 0.5
    scene.add(grid)

    const shot = new THREE.PerspectiveCamera(40, aspect, 0.05, 2000)
    const free = new THREE.PerspectiveCamera(50, 1, 0.05, 4000)
    free.position.set(12, 10, 16)
    const helper = new THREE.CameraHelper(shot)
    scene.add(helper)

    const orbit = new OrbitControls(shot, renderer.domElement)
    orbit.enableDamping = false
    const freeOrbit = new OrbitControls(free, renderer.domElement)
    freeOrbit.target.set(0, 1, 0)
    freeOrbit.update()
    const tc = new TransformControls(shot, renderer.domElement)
    scene.add(tc.getHelper())

    const r = { renderer, scene, hemi, sun, grid, shot, free, helper, orbit, freeOrbit, tc, meshes: new Map(), quiet: false }
    R.current = r

    // カメラを動かした → キー(か基本の姿勢)に書く
    orbit.addEventListener('change', () => {
      if (r.quiet) return
      const L = latest.current
      const next = { pos: v3(shot.position), target: v3(orbit.target), fov: shot.fov, roll: cameraPose(L.three, L.localT).roll ?? 0 }
      L.onChange(writeCamera(L.three, L.localT, next, L.autoKey), 'cam-orbit')
    })
    orbit.addEventListener('end', () => latest.current.onSeal())

    tc.addEventListener('dragging-changed', (e) => {
      orbit.enabled = !e.value && latest.current.mode === 'camera'
      freeOrbit.enabled = !e.value && latest.current.mode === 'free'
      if (!e.value) latest.current.onSeal()
    })
    tc.addEventListener('objectChange', () => {
      const m = tc.object
      if (!m) return
      const L = latest.current
      const id = m.userData.objId
      const next = {
        pos: v3(m.position),
        rot: [m.rotation.x * DEG, m.rotation.y * DEG, m.rotation.z * DEG].map(r2),
        scale: v3(m.scale),
      }
      L.onChange({ ...L.three, objects: L.three.objects.map((o) => (o.id === id ? { ...o, ...next } : o)) }, 'obj-' + id)
    })

    // クリックで物体を選ぶ
    const ray = new THREE.Raycaster()
    let down = null
    const onDown = (e) => (down = [e.clientX, e.clientY])
    const onUp = (e) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5 || tc.dragging) return
      const rect = renderer.domElement.getBoundingClientRect()
      const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1)
      ray.setFromCamera(ndc, latest.current.mode === 'camera' ? shot : free)
      const hits = ray.intersectObjects([...r.meshes.values()], false)
      setSel(hits[0]?.object.userData.objId ?? null)
    }
    renderer.domElement.addEventListener('pointerdown', onDown)
    renderer.domElement.addEventListener('pointerup', onUp)

    let raf = 0
    const loop = () => {
      raf = requestAnimationFrame(loop)
      const { width, height } = el.getBoundingClientRect()
      const M = latest.current.mode
      let w = width
      let h = height
      if (M === 'camera') {
        // 撮影カメラの画角(縦横比)どおりの枠にする
        if (w / h > aspect) w = h * aspect
        else h = w / aspect
      }
      w = Math.max(2, Math.floor(w))
      h = Math.max(2, Math.floor(h))
      const c = renderer.domElement
      if (c.width !== Math.floor(w * renderer.getPixelRatio()) || c.height !== Math.floor(h * renderer.getPixelRatio())) {
        renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
        renderer.setSize(w, h)
      }
      c.style.marginLeft = `${Math.floor((width - w) / 2)}px`
      c.style.marginTop = `${Math.floor((height - h) / 2)}px`
      helper.visible = M === 'free'
      grid.visible = true
      free.aspect = w / h
      free.updateProjectionMatrix()
      helper.update()
      renderer.render(scene, M === 'camera' ? shot : free)
    }
    raf = requestAnimationFrame(loop)

    return () => {
      cancelAnimationFrame(raf)
      renderer.domElement.removeEventListener('pointerdown', onDown)
      renderer.domElement.removeEventListener('pointerup', onUp)
      tc.detach()
      tc.dispose()
      orbit.dispose()
      freeOrbit.dispose()
      for (const m of r.meshes.values()) {
        m.material.map?.dispose()
        m.material.dispose()
      }
      renderer.dispose()
      renderer.domElement.remove()
    }
  }, [aspect])

  /* ---------------- 設定 → three.js ---------------- */
  useEffect(() => {
    const r = R.current
    r.scene.background = new THREE.Color(three.sky)
    r.scene.fog = three.fog > 0 ? new THREE.Fog(three.sky, 5, 5 + 200 * (1 - three.fog)) : null
    r.hemi.color.set(three.sky)
    r.hemi.groundColor.set(three.ground)
    const d = three.sun.dir
    r.sun.position.set(d[0] * 30, d[1] * 30, d[2] * 30)
    r.sun.intensity = three.sun.intensity

    const seen = new Set()
    for (const o of three.objects) {
      seen.add(o.id)
      let m = r.meshes.get(o.id)
      const sig = `${o.type}|${o.seed}|${o.assetId}`
      if (m && m.userData.sig !== sig) {
        if (r.tc.object === m) r.tc.detach()
        r.scene.remove(m)
        m.material.dispose()
        m = null
      }
      if (!m) {
        m = makeMesh(o, store)
        m.userData.sig = sig
        r.meshes.set(o.id, m)
        r.scene.add(m)
      }
      if (!(r.tc.dragging && r.tc.object === m)) applyTransform(m, o)
      if (o.type !== 'billboard' || !o.assetId) m.material.color.set(o.color)
    }
    for (const [id, m] of r.meshes) {
      if (seen.has(id)) continue
      if (r.tc.object === m) r.tc.detach()
      r.scene.remove(m)
      m.material.dispose()
      r.meshes.delete(id)
    }
  }, [three, store])

  // 選んだ物体にギズモを付ける
  useEffect(() => {
    const r = R.current
    const m = sel ? r.meshes.get(sel) : null
    if (m) r.tc.attach(m)
    else r.tc.detach()
    r.tc.setMode(gizmo)
  }, [sel, gizmo, three])

  // 見かたの切り替え
  useEffect(() => {
    const r = R.current
    r.orbit.enabled = mode === 'camera'
    r.freeOrbit.enabled = mode === 'free'
    r.tc.camera = mode === 'camera' ? r.shot : r.free
  }, [mode])

  // 時刻・キー → 撮影カメラ
  useEffect(() => {
    const r = R.current
    r.quiet = true
    applyCamera(r.shot, pose, aspect)
    r.orbit.target.set(...pose.target)
    r.orbit.update()
    r.quiet = false
  }, [pose, aspect])

  /* ---------------- 再生 ---------------- */
  useEffect(() => {
    if (!playing) return
    let raf = 0
    const loop = () => {
      const t = player.time() - cutStart
      if (t >= length) {
        player.pause()
        player.seek(cutStart + length - 1 / 60)
        setLocalT(length)
        setPlaying(false)
        return
      }
      setLocalT(Math.max(0, t))
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [playing, player, cutStart, length])

  const togglePlay = () => {
    if (playing) {
      player.pause()
      setPlaying(false)
    } else {
      player.play(cutStart + (localT >= length - 0.01 ? 0 : localT))
      setPlaying(true)
    }
  }

  useEffect(() => () => player.pause(), [player])

  /* ---------------- 編集 ---------------- */
  const update = (patch, key) => onChange({ ...three, ...patch }, key)
  const selObj = three.objects.find((o) => o.id === sel)
  const updateObj = (patch, key = 'obj-field-' + sel) =>
    update({ objects: three.objects.map((o) => (o.id === sel ? { ...o, ...patch } : o)) }, key)

  const add = (type) => {
    if (type === 'billboard') {
      fileRef.current.click()
      return
    }
    const o = newObject3D(type)
    if (type !== 'plane' && type !== 'landscape') {
      // カメラの見ている所に置く
      o.pos = [r2(pose.target[0]), 0.5, r2(pose.target[2])]
    }
    update({ objects: [...three.objects, o] })
    onSeal()
    setSel(o.id)
  }

  const onImage = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const meta = await onAddImage(file)
    if (!meta) return
    const h = 2
    const w = meta.height ? (meta.width / meta.height) * h : h
    const o = newObject3D('billboard', { name: file.name.replace(/\.[^.]+$/, ''), assetId: meta.id, scale: [r2(w), h, 1], pos: [r2(pose.target[0]), h / 2, r2(pose.target[2])] })
    update({ objects: [...three.objects, o] })
    onSeal()
    setSel(o.id)
  }

  const removeObj = () => {
    update({ objects: three.objects.filter((o) => o.id !== sel) })
    onSeal()
    setSel(null)
  }
  const dupObj = () => {
    const o = { ...selObj, id: uid('ob'), pos: [selObj.pos[0] + 1, selObj.pos[1], selObj.pos[2]] }
    update({ objects: [...three.objects, o] })
    onSeal()
    setSel(o.id)
  }

  const setCam = (patch, key) => onChange(writeCamera(three, localT, { ...pose, ...patch }, autoKey), key)
  const addKeyHere = () => {
    onChange(writeCamera(three, localT, pose, true))
    onSeal()
  }
  const preset = (id) => {
    const end = PRESETS[id][1](pose)
    onChange({
      ...three,
      camera: {
        ...three.camera,
        keys: [
          { id: uid('ck'), t: 0, ease: 'inout', ...clonePose(pose) },
          { id: uid('ck'), t: r2(length), ease: 'inout', ...clonePose(end) },
        ],
      },
    })
    onSeal()
  }
  const clearKeys = () => {
    onChange({ ...three, camera: { base: clonePose(pose), keys: [] } })
    onSeal()
  }
  const setKey = (id, patch) => {
    onChange({ ...three, camera: { ...three.camera, keys: three.camera.keys.map((k) => (k.id === id ? { ...k, ...patch } : k)) } })
    onSeal()
  }
  const delKey = (id) => {
    const rest = three.camera.keys.filter((k) => k.id !== id)
    onChange({ ...three, camera: { base: rest.length ? three.camera.base : clonePose(pose), keys: rest } })
    onSeal()
  }

  const sunAz = Math.atan2(three.sun.dir[2], three.sun.dir[0]) * DEG
  const sunEl = Math.atan2(three.sun.dir[1], Math.hypot(three.sun.dir[0], three.sun.dir[2])) * DEG
  const setSun = (az, el) => {
    const a = az / DEG
    const e = el / DEG
    update({ sun: { ...three.sun, dir: [Math.cos(e) * Math.cos(a), Math.sin(e), Math.cos(e) * Math.sin(a)].map((v) => Math.round(v * 1000) / 1000) } }, 'sun')
  }

  return (
    <div className="modal three-editor">
      <div className="modal-bar">
        <strong>🧊 {title}</strong>
        <div className="seg">
          <button className={mode === 'camera' ? 'on' : ''} onClick={() => setMode('camera')}>🎥 カメラで見る</button>
          <button className={mode === 'free' ? 'on' : ''} onClick={() => setMode('free')}>🌐 全体を見る</button>
        </div>
        <div className="seg">
          <button className={gizmo === 'translate' ? 'on' : ''} onClick={() => setGizmo('translate')}>移動</button>
          <button className={gizmo === 'rotate' ? 'on' : ''} onClick={() => setGizmo('rotate')}>回転</button>
          <button className={gizmo === 'scale' ? 'on' : ''} onClick={() => setGizmo('scale')}>拡大</button>
        </div>
        <span className="grow" />
        <button className="primary" onClick={onClose}>閉じる</button>
      </div>
      <div className="three-body">
        <div className="three-side">
          <section>
            <h4>置く</h4>
            <div className="btn-grid">
              {Object.entries(PRIMITIVES).map(([k, name]) => (
                <button key={k} onClick={() => add(k)}>{name}</button>
              ))}
            </div>
            <input ref={fileRef} type="file" accept={IMAGE_ACCEPT} hidden onChange={onImage} />
          </section>
          <section>
            <h4>物体</h4>
            <ul className="list">
              {three.objects.map((o) => (
                <li key={o.id} className={o.id === sel ? 'on' : ''} onClick={() => setSel(o.id)}>
                  <span className="dot" style={{ background: o.color }} /> {o.name}
                </li>
              ))}
              {three.objects.length === 0 && <li className="muted">まだありません。上のボタンで置きます</li>}
            </ul>
          </section>
          {selObj && (
            <section>
              <h4>{selObj.name}</h4>
              <label>名前 <input value={selObj.name} onChange={(e) => updateObj({ name: e.target.value })} /></label>
              {selObj.type !== 'billboard' && <label>色 <input type="color" value={selObj.color} onChange={(e) => updateObj({ color: e.target.value })} /></label>}
              <Vec label="位置" v={selObj.pos} step={0.1} onChange={(pos) => updateObj({ pos })} />
              <Vec label="回転°" v={selObj.rot} step={5} onChange={(rot) => updateObj({ rot })} />
              <Vec label="大きさ" v={selObj.scale} step={0.1} onChange={(scale) => updateObj({ scale })} />
              {selObj.type === 'landscape' && (
                <label>形 <button onClick={() => updateObj({ seed: Math.floor(Math.random() * 10000) })}>🎲 作り直す</button></label>
              )}
              <div className="row">
                <button onClick={dupObj}>複製</button>
                <button className="danger" onClick={removeObj}>消す</button>
              </div>
            </section>
          )}
          <section>
            <h4>空・光</h4>
            <label>空の色 <input type="color" value={three.sky} onChange={(e) => update({ sky: e.target.value }, 'sky')} /></label>
            <label>地面の照り返し <input type="color" value={three.ground} onChange={(e) => update({ ground: e.target.value }, 'ground')} /></label>
            <label>霧 <input type="range" min="0" max="0.95" step="0.05" value={three.fog} onChange={(e) => update({ fog: +e.target.value }, 'fog')} /></label>
            <label>太陽の向き <input type="range" min="-180" max="180" value={Math.round(sunAz)} onChange={(e) => setSun(+e.target.value, sunEl)} /></label>
            <label>太陽の高さ <input type="range" min="2" max="90" value={Math.round(sunEl)} onChange={(e) => setSun(sunAz, +e.target.value)} /></label>
            <label>太陽の強さ <input type="range" min="0" max="6" step="0.1" value={three.sun.intensity} onChange={(e) => update({ sun: { ...three.sun, intensity: +e.target.value } }, 'sunI')} /></label>
          </section>
        </div>
        <div className="three-main">
          <div className="three-view" ref={viewRef} />
          <div className="three-time">
            <button onClick={togglePlay}>{playing ? '⏸' : '▶'}</button>
            <input
              type="range"
              min="0"
              max={length}
              step={1 / 48}
              value={Math.min(localT, length)}
              onChange={(e) => {
                const t = +e.target.value
                setLocalT(t)
                if (playing) player.play(cutStart + t)
              }}
            />
            <span className="num">{localT.toFixed(2)} / {length.toFixed(2)}s</span>
          </div>
          <div className="three-cam">
            <div className="row wrap">
              <label className="inline"><input type="checkbox" checked={autoKey} onChange={(e) => setAutoKey(e.target.checked)} /> 自動キー</label>
              <button onClick={addKeyHere}>◆ ここにキー</button>
              <label className="inline">画角 <input type="range" min="8" max="110" value={pose.fov} onChange={(e) => setCam({ fov: +e.target.value }, 'fov')} /> <span className="num">{Math.round(pose.fov)}°</span></label>
              <label className="inline">傾き <input type="range" min="-45" max="45" value={pose.roll ?? 0} onChange={(e) => setCam({ roll: +e.target.value }, 'roll')} /></label>
              <button onClick={() => setCam({ ...DEFAULT_CAMERA })}>カメラを戻す</button>
            </div>
            <div className="row wrap">
              <span className="muted">カメラワーク:</span>
              {Object.entries(PRESETS).map(([k, [name]]) => (
                <button key={k} className="small" onClick={() => preset(k)}>{name}</button>
              ))}
              <button className="small" onClick={clearKeys}>止め(キー消し)</button>
            </div>
            <div className="keys-row">
              {keys.map((k) => (
                <div key={k.id} className={`key-chip ${Math.abs(k.t - localT) < 1 / 48 ? 'on' : ''}`}>
                  <button className="small" onClick={() => setLocalT(k.t)}>◆ {k.t.toFixed(2)}s</button>
                  <select value={k.ease} onChange={(e) => setKey(k.id, { ease: e.target.value })}>
                    {Object.entries(EASE_NAMES).map(([v, n]) => <option key={v} value={v}>{n}</option>)}
                  </select>
                  <button className="small" onClick={() => setKey(k.id, { t: r2(localT) })} title="今の時刻へ">⇥</button>
                  <button className="small danger" onClick={() => delKey(k.id)}>✕</button>
                </div>
              ))}
              {keys.length === 0 && <span className="muted">キーなし(カメラは止まったまま)。カメラワークのボタンか「ここにキー」で動かせます</span>}
            </div>
            <p className="hint">カメラで見る: 1本指 / 左ドラッグで回す、2本指 / 右ドラッグでずらす、ピンチ / ホイールで寄る。物体はタップで選んでギズモで動かします。</p>
          </div>
        </div>
      </div>
    </div>
  )
}

const clonePose = (p) => ({ pos: [...p.pos], target: [...p.target], fov: p.fov, roll: p.roll ?? 0 })

/** カメラの姿勢を書く: キーが無ければ基本の姿勢、あれば(自動キーなら)その時刻のキー */
function writeCamera(three, t, pose, autoKey) {
  const cam = three.camera
  const p = clonePose(pose)
  if (cam.keys.length === 0 && !autoKey) return { ...three, camera: { ...cam, base: p } }
  if (cam.keys.length === 0) return { ...three, camera: { ...cam, base: p } }
  const hit = cam.keys.find((k) => Math.abs(k.t - t) < 1 / 48)
  if (hit) return { ...three, camera: { ...cam, keys: cam.keys.map((k) => (k === hit ? { ...k, ...p } : k)) } }
  if (!autoKey) {
    // キーはあるが自動キーを切っている: 全部のキーを同じだけずらす
    const cur = cameraPose(three, t)
    const d = p.pos.map((x, i) => x - cur.pos[i])
    const dt = p.target.map((x, i) => x - cur.target[i])
    return {
      ...three,
      camera: {
        ...cam,
        keys: cam.keys.map((k) => ({ ...k, pos: k.pos.map((x, i) => x + d[i]), target: k.target.map((x, i) => x + dt[i]), fov: k.fov + (p.fov - cur.fov) })),
      },
    }
  }
  return { ...three, camera: { ...cam, keys: [...cam.keys, { id: uid('ck'), t: r2(t), ease: 'inout', ...p }] } }
}

function Vec({ label, v, step, onChange }) {
  return (
    <div className="vec">
      <span>{label}</span>
      {[0, 1, 2].map((i) => (
        <input
          key={i}
          type="number"
          step={step}
          value={r2(v[i])}
          onChange={(e) => {
            const next = [...v]
            next[i] = +e.target.value
            onChange(next)
          }}
        />
      ))}
    </div>
  )
}
