import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Stage from './components/Stage.jsx'
import Timeline from './components/Timeline.jsx'
import Inspector from './components/Inspector.jsx'
import PaintEditor from './components/PaintEditor.jsx'
import ThreeEditor from './components/ThreeEditor.jsx'
import { AssetStore, AUDIO_ACCEPT, kindOf } from './engine/assets.js'
import { Player } from './engine/player.js'
import { ThreeRenderer } from './engine/threeScene.js'
import {
  addCutAt, addKey, cutName, cutSpans, layerPose, moveCutStart, newEffectLayer, newLayer, newProject, newTextLayer, newThree, parseProject,
  projectDuration, removeCut, removeKey, setPose, snapTime, spanAt, updateCut, updateLayer, usedAssetIds, layerRange, trimLayerStart, trimLayerEnd, assetUsages, assetCutTags, assetDownloadName,
} from './engine/project.js'
import { writeZip } from './engine/zip.js'
import { drawFrame, fmtTime, layerSize } from './engine/render.js'
import { packProject, unpackProject, isBundleFile } from './engine/bundle.js'
import { exportMp4, exportPng } from './engine/exportVideo.js'
import { exportBlender } from './engine/blender.js'
import { exportDavinci, extractedFolder, isAbsoluteDir } from './engine/davinci.js'
import { idbDelete, idbGet, idbPut, saveBlob, pickSaveTarget, writeSaveTarget, discardSaveTarget, canPickSaveFile, isIPadLike } from './engine/saveFile.js'
import { uid } from './engine/ids.js'
import { useHistory, usePlayerTime, useStoreVersion } from './hooks.js'

const RES_PRESETS = [
  [1920, 1080, 'FHD 1920×1080'],
  [1280, 720, 'HD 1280×720'],
  [3840, 2160, '4K 3840×2160'],
  [1080, 1920, '縦 1080×1920'],
  [1080, 1080, '正方形 1080×1080'],
]

const AUTO_PROJECT = 'auto:project'
const AUTO_IDS = 'auto:assetIds'

function cloneThree(t) {
  return { ...structuredClone(t), objects: t.objects.map((o) => ({ ...structuredClone(o), id: uid('ob') })) }
}

export default function App() {
  const store = useMemo(() => new AssetStore(), [])
  const player = useMemo(() => new Player(), [])
  const three = useMemo(() => new ThreeRenderer(), [])
  const hist = useHistory(newProject())
  const project = hist.value
  const setProject = hist.set
  const storeVersion = useStoreVersion(store)

  const [selectedLayerId, setSelectedLayerId] = useState(null)
  const [paint, setPaint] = useState(null) // { cutId, layerId, reference, initial }
  const [threeCut, setThreeCut] = useState(null) // cutId
  const [snap, setSnap] = useState(true)
  const [autoKey, setAutoKey] = useState(true)
  const [loopCut, setLoopCut] = useState(false)
  const [busy, setBusy] = useState(null) // { label, done, total, abort }
  const [toast, setToast] = useState(null)
  const [settings, setSettings] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [assetsOpen, setAssetsOpen] = useState(false)
  const [restore, setRestore] = useState(null)
  const [panel, setPanel] = useState(true)

  useEffect(() => three.invalidate(), [storeVersion, three])

  const musicItem = store.get(project.music?.assetId)
  const duration = projectDuration(project, musicItem?.duration ?? 0)
  const spans = useMemo(() => cutSpans(project, duration), [project, duration])
  const { t, playing } = usePlayerTime(player, 15)
  const span = spanAt(spans, t)
  const local = span ? t - span.start : 0

  useEffect(() => {
    player.setBuffer(musicItem?.buffer ?? null)
    player.setVolume(project.music?.volume ?? 1)
  }, [musicItem, player, project.music?.volume])

  const say = useCallback((msg, ms = 3500) => {
    setToast(msg)
    window.clearTimeout(say.timer)
    say.timer = window.setTimeout(() => setToast(null), ms)
  }, [])

  // 曲 / 尺の終わりで止める、カットのループ
  const loopRef = useRef(null)
  useEffect(() => {
    let raf = 0
    const loop = () => {
      raf = requestAnimationFrame(loop)
      if (!player.playing) return
      const now = player.time()
      const L = loopRef.current
      if (L && now >= L.end) player.play(L.start)
      else if (now >= duration) {
        player.pause()
        player.seek(duration)
      }
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [player, duration])
  useEffect(() => {
    loopRef.current = loopCut && span ? { start: span.start, end: span.end } : null
  }, [loopCut, span?.cut.id, span?.start, span?.end])

  /* ---------------- 再生 ---------------- */
  const togglePlay = useCallback(() => {
    if (player.playing) player.pause()
    else player.play(player.time() >= duration - 0.01 ? 0 : player.time())
  }, [player, duration])
  const seek = useCallback((time) => player.seek(Math.max(0, Math.min(duration, time))), [player, duration])
  const step = (frames) => seek(Math.round(player.time() * project.fps + frames) / project.fps)
  const gotoCut = (dir) => {
    const cur = spanAt(spans, player.time())
    const i = cur ? cur.index + dir : 0
    if (i >= 0 && i < spans.length) seek(spans[i].start)
    else if (dir < 0) seek(0)
  }

  /** 曲を流しながら叩けば、そのタイミングでカットが足される */
  const addCutHere = useCallback(() => {
    let time = player.time()
    if (snap && !player.playing) time = snapTime(project, time)
    const { project: next, id } = addCutAt(project, time, 1 / project.fps)
    if (!id) {
      say('そこにはもうカットの頭があります')
      return
    }
    setProject(next)
    const n = cutSpans(next, duration).find((s) => s.cut.id === id)
    say(`${n ? cutName(n) : 'カット'} を ${fmtTime(time, project.fps)} に足しました`, 1500)
  }, [player, project, snap, setProject, say, duration])

  /* ---------------- 素材 ---------------- */
  const addAsset = useCallback(
    async (file) => {
      const { meta } = await store.add(file)
      setProject((p) => ({ ...p, assets: { ...p.assets, [meta.id]: meta } }))
      return meta
    },
    [store, setProject],
  )

  const loadMusic = async (file) => {
    try {
      setBusy({ label: '曲を読み込んでいます…' })
      const meta = await addAsset(file)
      setProject((p) => ({ ...p, music: { assetId: meta.id, name: meta.name, volume: p.music?.volume ?? 1 } }))
      say(`曲: ${file.name}(${meta.duration.toFixed(1)}秒)`)
    } catch (e) {
      say(e.message)
    } finally {
      setBusy(null)
    }
  }

  const cutId = span?.cut.id
  const cutOf = (id) => project.cuts.find((c) => c.id === id)

  const actions = {
    updateCut: (patch, key) => setProject((p) => updateCut(p, cutId, patch), key),
    removeCut: () => {
      setProject((p) => removeCut(p, cutId))
      hist.seal()
    },
    prevCut: () => gotoCut(-1),
    nextCut: () => gotoCut(1),
    replaceCut: async (file) => {
      try {
        setBusy({ label: '素材を読み込んでいます…' })
        const meta = await addAsset(file)
        setProject((p) => updateCut(p, cutId, { replace: { assetId: meta.id, offset: 0, fit: 'cover' } }))
      } catch (e) {
        say(e.message)
      } finally {
        setBusy(null)
      }
    },
    openThree: () => {
      if (!span.cut.three) setProject((p) => updateCut(p, cutId, { three: newThree() }))
      player.pause()
      setThreeCut(cutId)
    },
    copyThreeToNext: () => {
      const next = spans[span.index + 1]
      if (!next) return say('次のカットがありません')
      setProject((p) => updateCut(p, next.cut.id, { three: cloneThree(span.cut.three) }))
      say(`${cutName(next)} に 3D を写しました`)
    },
    addPaint: () => openPaint(cutId, null),
    openPaint: (layerId) => openPaint(cutId, layerId),
    addLayerFile: async (file) => {
      try {
        setBusy({ label: '素材を読み込んでいます…' })
        const meta = await addAsset(file)
        const kind = meta.kind === 'video' ? 'video' : 'image'
        const l = newLayer(kind, { name: file.name.replace(/\.[^.]+$/, ''), assetId: meta.id, width: meta.width, height: meta.height })
        l.base.scale = Math.min(1, project.width / (meta.width || 1), project.height / (meta.height || 1))
        setProject((p) => updateCut(p, cutId, (c) => ({ layers: [...c.layers, l] })))
        setSelectedLayerId(l.id)
      } catch (e) {
        say(e.message)
      } finally {
        setBusy(null)
      }
    },
    addEffect: (preset) => {
      const l = newEffectLayer(preset)
      l.duration = Math.min(l.duration, Math.max(1 / project.fps, span.end - span.start))
      setProject((p) => updateCut(p, cutId, (c) => ({ layers: [...c.layers, l] })))
      setSelectedLayerId(l.id)
      hist.seal()
    },
    addText: () => {
      const l = newTextLayer()
      // 再生位置から出す(カットの終わり近くなら頭から)
      const cutLen = span.end - span.start
      if (local > 0 && local < cutLen - 1) l.start = Math.round(local * project.fps) / project.fps
      setProject((p) => updateCut(p, cutId, (c) => ({ layers: [...c.layers, l] })))
      setSelectedLayerId(l.id)
      hist.seal()
    },
    selectLayer: (id) => setSelectedLayerId(id),
    updateLayer: (id, patch, key) => setProject((p) => updateLayer(p, cutId, id, patch), key),
    moveLayer: (id, dir) =>
      setProject((p) =>
        updateCut(p, cutId, (c) => {
          const ls = [...c.layers]
          const i = ls.findIndex((l) => l.id === id)
          const j = i + dir
          if (j < 0 || j >= ls.length) return {}
          ;[ls[i], ls[j]] = [ls[j], ls[i]]
          return { layers: ls }
        }),
      ),
    removeLayer: (id) => {
      setProject((p) => updateCut(p, cutId, (c) => ({ layers: c.layers.filter((l) => l.id !== id) })))
      setSelectedLayerId(null)
    },
    duplicateLayer: (id) => {
      const src = span.cut.layers.find((l) => l.id === id)
      const copy = { ...structuredClone(src), id: uid('ly'), name: src.name + ' のコピー' }
      setProject((p) => updateCut(p, cutId, (c) => ({ layers: [...c.layers, copy] })))
      setSelectedLayerId(copy.id)
    },
    copyLayerToNext: (id) => {
      const next = spans[span.index + 1]
      if (!next) return say('次のカットがありません')
      const src = span.cut.layers.find((l) => l.id === id)
      const copy = { ...structuredClone(src), id: uid('ly') }
      setProject((p) => updateCut(p, next.cut.id, (c) => ({ layers: [...c.layers, copy] })))
      say(`${cutName(next)} に写しました`)
    },
    setPose: (id, pose, key) => setProject((p) => updateLayer(p, cutId, id, (l) => setPose(l, local, pose, { fps: p.fps, autoKey })), key),
    addKey: (id) => {
      setProject((p) => updateLayer(p, cutId, id, (l) => addKey(l, local, { fps: p.fps })))
      hist.seal()
    },
    updateKey: (id, keyId, patch) => setProject((p) => updateLayer(p, cutId, id, (l) => ({ keys: l.keys.map((k) => (k.id === keyId ? { ...k, ...patch } : k)) }))),
    removeKey: (id, keyId) => setProject((p) => updateLayer(p, cutId, id, (l) => removeKey(l, keyId))),
    seekLocal: (lt) => seek(span.start + lt),
    fitLayer: (id, mode) => {
      const l = span.cut.layers.find((x) => x.id === id)
      const { w: lw, h: lh } = layerSize(project, l, store)
      const w = lw || 1
      const h = lh || 1
      const k = mode === 'cover' ? Math.max(project.width / w, project.height / h) : Math.min(project.width / w, project.height / h)
      actions.setPose(id, { x: 0, y: 0, scale: k, rot: 0 })
      hist.seal()
    },
    motionPreset: (id, kind) => {
      const cutLen = span.end - span.start
      setProject((p) =>
        updateLayer(p, cutId, id, (l) => {
          // 出ている間(from〜to)に合わせて動かす
          const { a: from, b: to } = layerRange(l, cutLen)
          const len = Math.max(0, to - from)
          const cur = layerPose(l, local)
          const size = layerSize(p, l, store)
          const w = size.w * cur.scale
          const h = size.h * cur.scale
          const key = (t, pose, ease = 'inout') => ({ id: uid('k'), t, ease, ...cur, ...pose })
          const fd = Math.min(0.5, len / 2)
          const keep = (x, y) => l.keys.filter((k) => k.t < x - 1e-6 || k.t > y + 1e-6)
          switch (kind) {
            case 'slideL':
              return { keys: [key(from, { x: -(p.width + w) / 2 }, 'out'), key(from + Math.min(len, 0.6), {})] }
            case 'slideR':
              return { keys: [key(from, { x: (p.width + w) / 2 }, 'out'), key(from + Math.min(len, 0.6), {})] }
            case 'zoomIn':
              return { keys: [key(from, {}, 'linear'), key(to, { scale: cur.scale * 1.15 })] }
            case 'panUp': {
              const range = Math.max(p.height * 0.15, (h - p.height) / 2)
              return { keys: [key(from, { y: range }, 'linear'), key(to, { y: -range })] }
            }
            case 'fadeIn':
              return { keys: [...keep(from, from + fd), key(from, { opacity: 0 }, 'linear'), key(from + fd, { opacity: cur.opacity || 1 })].sort((a, b) => a.t - b.t) }
            case 'fadeOut':
              return { keys: [...keep(to - fd, to), key(to - fd, { opacity: cur.opacity || 1 }, 'linear'), key(to, { opacity: 0 })].sort((a, b) => a.t - b.t) }
            default:
              return {}
          }
        }),
      )
      hist.seal()
    },
  }

  const onStagePose = useCallback(
    (cid, lid, lt, pose, key) => setProject((p) => updateLayer(p, cid, lid, (l) => setPose(l, lt, pose, { fps: p.fps, autoKey })), key),
    [setProject, autoKey],
  )

  /* ---------------- ペイント ---------------- */
  const openPaint = (cid, layerId) => {
    player.pause()
    const c = cutOf(cid)
    const l = c.layers.find((x) => x.id === layerId)
    const ref = document.createElement('canvas')
    ref.width = Math.min(1280, project.width)
    ref.height = Math.round((ref.width / project.width) * project.height)
    drawFrame(ref.getContext('2d'), {
      project, spans, t: player.time(), store, width: ref.width, height: ref.height, three,
      getVideo: (item) => item.el, hideLayer: layerId, transitions: false,
    })
    setPaint({ cutId: cid, layerId, reference: ref, initial: l ? store.get(l.assetId)?.el ?? null : null, title: `${cutName(spans.find((s) => s.cut.id === cid))} ${l?.name ?? '新しいペイント'}` })
  }

  const savePaint = async (blob) => {
    const { cutId: cid, layerId } = paint
    // 描くたびに別の素材にする(元に戻すで前の絵に戻せるように)
    const id = uid('as')
    const layer = cutOf(cid).layers.find((x) => x.id === layerId)
    const name = `${(layer?.name ?? 'paint').replace(/[\\/:*?"<>|]/g, '_')}.png`
    const { meta } = await store.putImageBlob(id, blob, name)
    meta.paint = true
    const l = layerId ? null : newLayer('paint', { name: `ペイント${cutOf(cid).layers.filter((x) => x.type === 'paint').length + 1}`, assetId: id, width: project.width, height: project.height })
    setProject((p) => {
      const withAsset = { ...p, assets: { ...p.assets, [id]: meta } }
      if (layerId) return updateLayer(withAsset, cid, layerId, { assetId: id })
      return updateCut(withAsset, cid, (c) => ({ layers: [...c.layers, l] }))
    })
    if (l) setSelectedLayerId(l.id)
    hist.seal()
    setPaint(null)
  }

  /* ---------------- 保存 / 開く ---------------- */
  // iPad / iPhone は .opm を知らないので、accept で絞るとファイルアプリで選べない(灰色になる)。
  // iPad では絞らずに何でも選ばせ、中身で判定する
  const projectAccept = isIPadLike() ? undefined : '.opm,.zip,application/zip'
  const fileBase = (project.title || 'OP').replace(/[\\/:*?"<>|]/g, '_')

  const saveProject = async () => {
    const log = (...a) => console.info('[OPMaker 保存]', ...a)
    log('押された', { picker: canPickSaveFile(), assets: Object.keys(project.assets).length })
    say('保存先を選んでください…', 8000)
    let target
    try {
      target = await pickSaveTarget(`${fileBase}.opm`, { askWhere: canPickSaveFile(), description: 'OP Maker プロジェクト', mime: 'application/zip', ext: 'opm' })
    } catch (e) {
      // 保存ダイアログが開けなかった: ダウンロードに落とす
      console.warn('[OPMaker 保存] 保存ダイアログが開けませんでした', e)
      target = { how: 'later', name: `${fileBase}.opm` }
    }
    log('保存先', target.how, target.name)
    if (target.how === 'cancelled') {
      say('保存をやめました(保存先を選ぶ画面が閉じられました)')
      return
    }
    try {
      setBusy({ label: '素材ごとまとめています…' })
      const { blob, missing } = await packProject(project, store, { onProgress: (d, total) => setBusy({ label: '素材ごとまとめています…', done: d, total }) })
      log('まとめた', blob.size, 'bytes', missing)
      const r = await writeSaveTarget(target, blob)
      log('書いた', r)
      say(`保存しました: ${r.name}${r.folder ? `(${r.folder})` : r.how === 'downloaded' ? '(ダウンロード)' : ''}${missing.length ? `/見つからない素材: ${missing.join(', ')}` : ''}`, 6000)
    } catch (e) {
      console.error('[OPMaker 保存] 失敗', e)
      await discardSaveTarget(target)
      say(`保存できませんでした: ${e.message}`, 8000)
    } finally {
      setBusy(null)
    }
  }

  const loadProjectFrom = async (project2, files) => {
    player.pause()
    store.clear()
    let failed = []
    for (const [id, file] of files) {
      try {
        await store.add(file, { id })
      } catch {
        failed.push(file.name)
      }
    }
    hist.reset(project2)
    setSelectedLayerId(null)
    player.seek(0)
    return failed
  }

  const openProject = async (file) => {
    try {
      setBusy({ label: '開いています…' })
      const { project: p, files } = await unpackProject(file)
      const failed = await loadProjectFrom(p, files)
      say(`開きました: ${file.name}${failed.length ? `(読めない素材: ${failed.join(', ')})` : ''}`)
    } catch (e) {
      say(e.message, 6000)
    } finally {
      setBusy(null)
    }
  }

  const newProj = () => {
    if (!window.confirm('新しいプロジェクトにしますか?(今の作業は、保存していなければ消えます)')) return
    player.pause()
    store.clear()
    hist.reset(newProject())
    player.seek(0)
  }

  /* ---------------- 自動保存(ブラウザの中。iPad でタブが落ちても戻せるように) ---------------- */
  const savedAssets = useRef(new Set())
  const autoReady = useRef(false)
  useEffect(() => {
    ;(async () => {
      try {
        const p = await idbGet(AUTO_PROJECT)
        if (p && (p.cuts?.length > 1 || Object.keys(p.assets ?? {}).length > 0)) setRestore(p)
        else autoReady.current = true
      } catch {
        autoReady.current = true
      }
    })()
  }, [])
  useEffect(() => {
    if (!autoReady.current) return
    const timer = window.setTimeout(async () => {
      try {
        const used = usedAssetIds(project)
        for (const id of used) {
          if (savedAssets.current.has(id)) continue
          const item = store.get(id)
          if (!item) continue
          await idbPut('auto:asset:' + id, item.file)
          savedAssets.current.add(id)
        }
        for (const id of [...savedAssets.current]) {
          if (used.has(id)) continue
          await idbDelete('auto:asset:' + id)
          savedAssets.current.delete(id)
        }
        await idbPut(AUTO_IDS, [...savedAssets.current])
        await idbPut(AUTO_PROJECT, project)
      } catch {
        /* 自動保存できなくても作業は続けられる */
      }
    }, 1500)
    return () => window.clearTimeout(timer)
  }, [project, store, storeVersion])

  const doRestore = async (yes) => {
    const p = restore
    setRestore(null)
    if (yes) {
      setBusy({ label: '前回の作業を戻しています…' })
      const files = new Map()
      const ids = (await idbGet(AUTO_IDS).catch(() => [])) ?? []
      for (const id of ids) {
        const f = await idbGet('auto:asset:' + id).catch(() => null)
        if (f) files.set(id, f)
      }
      try {
        await loadProjectFrom(parseProject(p), files)
        savedAssets.current = new Set(files.keys())
        say('前回の作業を戻しました')
      } catch (e) {
        say(e.message)
      }
      setBusy(null)
    } else {
      const ids = (await idbGet(AUTO_IDS).catch(() => [])) ?? []
      for (const id of ids) await idbDelete('auto:asset:' + id).catch(() => {})
      await idbDelete(AUTO_IDS).catch(() => {})
    }
    autoReady.current = true
  }

  /* ---------------- 書き出し ---------------- */
  const runExport = async (kind, opts = {}) => {
    setExportOpen(false)
    player.pause()
    const cur = spanAt(spans, player.time())
    const names = {
      mp4: [`${fileBase}${opts.range === 'cut' ? '_' + cutName(cur).split(' ')[0] : ''}.mp4`, 'video/mp4', 'mp4', '動画'],
      png: [`${fileBase}_${cutName(cur).split(' ')[0]}_${Math.round(player.time() * project.fps)}f.png`, 'image/png', 'png', '画像'],
      blender: [`${fileBase}_blender.zip`, 'application/zip', 'zip', 'Blender 用 ZIP'],
      davinci: [`${fileBase}_davinci.zip`, 'application/zip', 'zip', 'DaVinci Resolve 用 ZIP'],
    }
    const [name, mime, ext, description] = names[kind]
    let target
    try {
      target = await pickSaveTarget(name, { askWhere: canPickSaveFile(), description, mime, ext })
    } catch (e) {
      console.warn('save picker failed', e)
      target = { how: 'later', name }
    }
    if (target.how === 'cancelled') return
    const ac = new AbortController()
    try {
      let blob
      let note = ''
      if (kind === 'mp4') {
        const from = opts.range === 'cut' ? cur.start : 0
        const to = opts.range === 'cut' ? cur.end : duration
        setBusy({ label: '書き出しています…', abort: () => ac.abort() })
        const r = await exportMp4({
          project, spans, store, three, from, to, scale: opts.scale ?? 1, placeholder: opts.placeholder ?? true,
          music: musicItem?.buffer ?? null, volume: project.music?.volume ?? 1, signal: ac.signal,
          onProgress: (done, total, label) => setBusy({ label, done, total, abort: () => ac.abort() }),
        })
        blob = r.blob
        if (r.noAudio) say('このブラウザでは音声(AAC)を入れられないため、映像だけで書き出しました', 6000)
      } else if (kind === 'png') {
        blob = await exportPng({ project, spans, store, three, t: player.time(), getVideo: (item) => item.el })
      } else if (kind === 'davinci') {
        const abort = () => ac.abort()
        // 素材は「展開するフォルダ\ZIP の名前\media\…」の絶対パスで指す(Resolve は相対パスを探せない)
        const folder = extractedFolder(opts.folder, target.name ?? name)
        setBusy({ label: 'DaVinci Resolve 用にまとめています…', abort })
        const r = await exportDavinci({
          project, spans, store, three, duration, placeholder: opts.placeholder ?? true, steps: opts.steps ?? false, folder, title: fileBase, signal: ac.signal,
          onProgress: (done, total, label) => setBusy({ label, done, total, abort }),
        })
        blob = r.blob
        note = folder ? `。${folder} になるように展開してから開いてください` : '。展開するフォルダを入れていないので、Resolve で素材の再リンクが要ります'
        if (r.warnings.length) note += `(確認してほしいところが ${r.warnings.length} 件あります。README.txt を見てください)`
      } else {
        setBusy({ label: 'Blender 用にまとめています…' })
        blob = await exportBlender(project, store, duration)
      }
      const r = await writeSaveTarget(target, blob)
      say(`書き出しました: ${r.name}${note}`, note ? 10000 : 3500)
    } catch (e) {
      await discardSaveTarget(target)
      say(e.name === 'AbortError' ? '書き出しをやめました' : `書き出せませんでした: ${e.message}`, 6000)
    } finally {
      setBusy(null)
    }
  }

  /* ---------------- 素材を取り出す ---------------- */
  // 読み込んだときのファイルを、そのままの形式でダウンロードする(動画は動画、曲は曲のまま)。
  // 名前の頭にカット番号を付けて、どのカットの素材か分かるようにする
  // tag … カットを選んで取り出すときのカット番号。無ければ使っているカット全部を付ける
  const downloadAsset = async (id, tag = '') => {
    const meta = project.assets[id]
    const item = store.get(id)
    if (!meta || !item) {
      say('この素材は見つかりませんでした')
      return
    }
    const tags = tag ? [tag] : assetCutTags(project, spans).get(id) ?? []
    try {
      const r = await saveBlob(item.file, assetDownloadName(meta.name, tags))
      if (r.how !== 'cancelled') say(`ダウンロードしました: ${r.name}`)
    } catch (e) {
      say(`ダウンロードできませんでした: ${e.message}`, 6000)
    }
  }

  // ids … まとめる素材、tag … カットを選んでいるときのカット番号。
  // カットを選んでいなければ、カットごとのフォルダ(C01/、C02/、曲/)に分けて入れる。
  // 2つのカットで使っている素材は、両方のフォルダに入る
  const downloadAssetsZip = async (ids, tag = '') => {
    const tagsOf = assetCutTags(project, spans)
    const taken = new Set()
    const entries = []
    const push = (path, blob) => {
      // 同じ名前があれば「名前 (2).png」にずらす
      const dot = path.lastIndexOf('.')
      const base = dot > path.lastIndexOf('/') + 1 ? path.slice(0, dot) : path
      const ext = base === path ? '' : path.slice(dot)
      let name = path
      for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base} (${i})${ext}`
      taken.add(name.toLowerCase())
      entries.push({ name, blob })
    }
    for (const id of ids) {
      const meta = project.assets[id]
      const item = store.get(id)
      if (!meta || !item) continue
      if (tag) push(assetDownloadName(meta.name, [tag]), item.file)
      else for (const t of tagsOf.get(id) ?? ['その他']) push(`${t}/${assetDownloadName(meta.name, [t])}`, item.file)
    }
    if (!entries.length) {
      say('取り出せる素材がありません')
      return
    }
    try {
      setBusy({ label: '素材をまとめています…' })
      const blob = await writeZip(entries, { onProgress: (d, total) => setBusy({ label: '素材をまとめています…', done: d, total }) })
      const r = await saveBlob(blob, `${fileBase}${tag ? '_' + tag : ''}_素材.zip`)
      if (r.how !== 'cancelled') say(`ダウンロードしました: ${r.name}(${entries.length} 個)`)
    } catch (e) {
      say(`まとめられませんでした: ${e.message}`, 6000)
    } finally {
      setBusy(null)
    }
  }

  /* ---------------- ドロップ ---------------- */
  const onDrop = async (e) => {
    e.preventDefault()
    const files = [...(e.dataTransfer?.files ?? [])]
    for (const f of files) {
      if (isBundleFile(f)) {
        await openProject(f)
        return
      }
      const kind = kindOf(f)
      if (kind === 'audio') await loadMusic(f)
      else if (kind === 'image' || kind === 'video') await actions.addLayerFile(f)
    }
  }

  /* ---------------- キー操作 ---------------- */
  const keyRef = useRef(null)
  keyRef.current = (e) => {
    if (paint || threeCut || settings || exportOpen || assetsOpen) return
    const mod = e.ctrlKey || e.metaKey
    const k = e.key.toLowerCase()
    // 保存はどこにフォーカスがあっても効かせる(ブラウザの「ページを保存」に化けないように)
    if (mod && k === 's') {
      e.preventDefault()
      saveProject()
      return
    }
    const tag = e.target.tagName
    const type = e.target.type
    const typing = tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && !['checkbox', 'radio', 'range', 'button', 'file', 'color'].includes(type))
    if (typing) return
    // チェックボックスなどを押した後も、Space がそれを切り替えないように外す
    if (tag === 'INPUT') e.target.blur()
    if (mod && k === 'z') {
      e.preventDefault()
      if (e.shiftKey) hist.redo()
      else hist.undo()
    } else if (mod && k === 'y') {
      e.preventDefault()
      hist.redo()
    } else if (e.key === ' ') {
      e.preventDefault()
      togglePlay()
    } else if (k === 'c' || k === 'm' || e.key === 'Enter') {
      e.preventDefault()
      addCutHere()
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      if (e.shiftKey) gotoCut(-1)
      else step(-1)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      if (e.shiftKey) gotoCut(1)
      else step(1)
    } else if (e.key === 'Home') seek(0)
    else if (k === 'k' && selectedLayerId) actions.addKey(selectedLayerId)
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (selectedLayerId && span?.cut.layers.some((l) => l.id === selectedLayerId)) actions.removeLayer(selectedLayerId)
    } else if (e.key === 'Escape') setSelectedLayerId(null)
  }
  useEffect(() => {
    const h = (e) => keyRef.current(e)
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [])

  /* ---------------- タップテンポ ---------------- */
  const taps = useRef([])
  const tapTempo = () => {
    const now = performance.now()
    taps.current = [...taps.current.filter((x) => now - x < 2500), now]
    if (taps.current.length >= 3) {
      const ds = taps.current.slice(1).map((x, i) => x - taps.current[i])
      const bpm = Math.round(60000 / (ds.reduce((a, b) => a + b, 0) / ds.length))
      setProject((p) => ({ ...p, bpm }), 'bpm')
    }
  }

  const selLayer = span?.cut.layers.find((l) => l.id === selectedLayerId) ?? null
  const threeSpan = threeCut ? spans.find((s) => s.cut.id === threeCut) : null

  return (
    <div className="app" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <header className="topbar">
        <strong className="logo">OP Maker</strong>
        <input className="title" value={project.title} onChange={(e) => setProject((p) => ({ ...p, title: e.target.value }), 'title')} />
        <button onClick={newProj}>新規</button>
        <label className="button">
          開く
          <input type="file" accept={projectAccept} hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) openProject(f) }} />
        </label>
        <button onClick={saveProject} title="素材ごと1ファイル(.opm)に保存 Ctrl+S">💾 保存(.opm)</button>
        <button onClick={() => setExportOpen(true)}>📤 書き出し</button>
        <button onClick={() => setAssetsOpen(true)} title="使っている曲・動画・画像・ペイントを、元のファイルのままダウンロード">📦 素材</button>
        <button onClick={() => setSettings(true)}>⚙ 設定</button>
        <span className="grow" />
        <button onClick={hist.undo} disabled={!hist.canUndo} title="元に戻す Ctrl+Z">↶</button>
        <button onClick={hist.redo} disabled={!hist.canRedo} title="やり直す Ctrl+Shift+Z">↷</button>
        <button className="narrow-only" onClick={() => setPanel((v) => !v)}>{panel ? 'パネルを隠す' : 'パネル'}</button>
      </header>

      <main className={`main ${panel ? '' : 'no-panel'}`}>
        <Stage
          project={project}
          spans={spans}
          player={player}
          store={store}
          three={three}
          storeVersion={storeVersion}
          selectedLayerId={selectedLayerId}
          onSelectLayer={setSelectedLayerId}
          onPose={onStagePose}
          onSeal={hist.seal}
          autoKey={autoKey && (selLayer?.keys.length ?? 0) > 0}
        />
        {panel && <Inspector project={project} span={span} local={local} assets={project.assets} selectedLayerId={selectedLayerId} actions={actions} />}
      </main>

      <div className="transport">
        <button onClick={() => seek(0)} title="先頭へ (Home)">⏮</button>
        <button onClick={() => gotoCut(-1)} title="前のカット (Shift+←)">⇤</button>
        <button className="touch-only" onClick={() => step(-1)} title="1コマ戻す (←)">‹</button>
        <button className="play" onClick={togglePlay} title="再生 / 停止 (Space)">{playing ? '⏸' : '▶'}</button>
        <button className="touch-only" onClick={() => step(1)} title="1コマ送る (→)">›</button>
        <button onClick={() => gotoCut(1)} title="次のカット (Shift+→)">⇥</button>
        <span className="time num">{fmtTime(t, project.fps)}</span>
        <span className="muted num">/ {fmtTime(duration, project.fps)}</span>
        <button className="add-cut" onClick={addCutHere} title="再生位置にカットを足す (C / Enter)。再生しながら叩けば曲に合わせて切れます">＋ カット</button>
        <label className="inline"><input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} /> 拍に吸着</label>
        <label className="inline"><input type="checkbox" checked={loopCut} onChange={(e) => setLoopCut(e.target.checked)} /> カットをループ</label>
        <label className="inline"><input type="checkbox" checked={autoKey} onChange={(e) => setAutoKey(e.target.checked)} /> 自動キー</label>
        <span className="grow" />
        {project.music ? (
          <span className="muted ellipsis music-name">♪ {project.music.name}</span>
        ) : null}
        <label className="button">
          {project.music ? '曲を替える' : '♪ 曲を読み込む'}
          <input type="file" accept={AUDIO_ACCEPT} hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) loadMusic(f) }} />
        </label>
        <label className="inline">音量 <input type="range" min="0" max="1.5" step="0.05" value={project.music?.volume ?? 1} disabled={!project.music} onChange={(e) => setProject((p) => ({ ...p, music: { ...p.music, volume: +e.target.value } }), 'vol')} /></label>
      </div>

      <Timeline
        project={project}
        spans={spans}
        duration={duration}
        player={player}
        peaks={musicItem?.peaks ?? null}
        layer={selLayer}
        layerSpan={selLayer ? span : null}
        snap={snap}
        onSeek={seek}
        onSelectCut={(s) => {
          const now = player.time()
          if (now < s.start || now >= s.end) seek(s.start)
        }}
        onMoveCut={(id, time, key) => setProject((p) => moveCutStart(p, id, time, 1 / p.fps), key)}
        onMoveKey={(keyId, lt, key) => {
          const len = span.end - span.start
          setProject((p) => updateLayer(p, span.cut.id, selLayer.id, (l) => ({ keys: l.keys.map((k) => (k.id === keyId ? { ...k, t: Math.max(0, Math.min(len, lt)) } : k)).sort((a, b) => a.t - b.t) })), key)
        }}
        onMoveLayerStart={(start, key) => {
          const cutLen = span.end - span.start
          setProject((p) => updateLayer(p, span.cut.id, selLayer.id, (l) => {
            const s = Math.round(start * p.fps) / p.fps
            return { start: l.type === 'video' ? s : Math.max(0, Math.min(cutLen - 1 / p.fps, s)) }
          }), key)
        }}
        onTrimLayer={(edge, lt, key) => {
          const cutLen = span.end - span.start
          const trim = edge === 'start' ? trimLayerStart : trimLayerEnd
          setProject((p) => updateLayer(p, span.cut.id, selLayer.id, (l) => trim(l, lt, cutLen, p.fps)), key)
        }}
        onEffectLength={(len, key) => {
          const cutLen = span.end - span.start
          setProject((p) => updateLayer(p, span.cut.id, selLayer.id, { duration: Math.max(1 / p.fps, Math.min(cutLen, Math.round(len * p.fps) / p.fps)) }), key)
        }}
        onSeal={hist.seal}
      />

      {paint && (
        <PaintEditor
          width={project.width}
          height={project.height}
          initial={paint.initial}
          reference={paint.reference}
          title={paint.title}
          onSave={savePaint}
          onClose={() => setPaint(null)}
        />
      )}

      {threeSpan && threeSpan.cut.three && (
        <ThreeEditor
          three={threeSpan.cut.three}
          length={threeSpan.end - threeSpan.start}
          cutStart={threeSpan.start}
          player={player}
          store={store}
          title={`${cutName(threeSpan)} の 3D`}
          aspect={project.width / project.height}
          onChange={(next, key) => setProject((p) => updateCut(p, threeSpan.cut.id, { three: next }), key)}
          onSeal={hist.seal}
          onAddImage={async (file) => {
            try {
              return await addAsset(file)
            } catch (e) {
              say(e.message)
              return null
            }
          }}
          onClose={() => setThreeCut(null)}
        />
      )}

      {settings && <Settings project={project} setProject={setProject} hasMusic={!!musicItem} onTap={tapTempo} onClose={() => setSettings(false)} />}
      {exportOpen && <ExportDialog onRun={runExport} onClose={() => setExportOpen(false)} />}
      {assetsOpen && (
        <AssetsDialog project={project} spans={spans} initialCutId={span?.cut.id ?? 'all'} store={store} onDownload={downloadAsset} onDownloadZip={downloadAssetsZip} onDavinci={() => { setAssetsOpen(false); setExportOpen(true) }} onClose={() => setAssetsOpen(false)} />
      )}

      {restore && (
        <div className="modal-back">
          <div className="dialog">
            <h3>前回の作業が残っています</h3>
            <p>「{restore.title}」({restore.cuts?.length ?? 0} カット)を開きますか?</p>
            <div className="row">
              <button onClick={() => doRestore(false)}>捨てて新しく始める</button>
              <span className="grow" />
              <button className="primary" onClick={() => doRestore(true)}>続きを開く</button>
            </div>
          </div>
        </div>
      )}

      {busy && (
        <div className="modal-back">
          <div className="dialog">
            <p>{busy.label}</p>
            {busy.total ? (
              <>
                <progress max={busy.total} value={busy.done} />
                <div className="muted num">{Math.round((busy.done / busy.total) * 100)}%</div>
              </>
            ) : (
              <progress />
            )}
            {busy.abort && <button onClick={busy.abort}>やめる</button>}
          </div>
        </div>
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}

function Settings({ project: p, setProject, hasMusic, onTap, onClose }) {
  const set = (patch, key) => setProject((x) => ({ ...x, ...patch }), key)
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <h3>プロジェクト設定</h3>
        <label>
          解像度
          <select value={`${p.width}x${p.height}`} onChange={(e) => { const [w, h] = e.target.value.split('x').map(Number); set({ width: w, height: h }) }}>
            {RES_PRESETS.map(([w, h, n]) => <option key={n} value={`${w}x${h}`}>{n}</option>)}
            {!RES_PRESETS.some(([w, h]) => w === p.width && h === p.height) && <option value={`${p.width}x${p.height}`}>{p.width}×{p.height}</option>}
          </select>
        </label>
        <p className="muted small-text">ペイントはその時の解像度で描かれます。途中で変えると、ペイントの大きさが合わなくなることがあります。</p>
        <label>
          fps
          <select value={p.fps} onChange={(e) => set({ fps: +e.target.value })}>
            {[12, 15, 24, 25, 30, 60].map((f) => <option key={f} value={f}>{f}</option>)}
          </select>
        </label>
        <label>
          尺(秒) <input type="number" min="1" step="1" value={p.duration} disabled={hasMusic} onChange={(e) => set({ duration: Math.max(1, +e.target.value) }, 'dur')} />
          {hasMusic && <span className="muted"> 曲の長さに合わせています</span>}
        </label>
        <label>
          BPM <input type="number" min="0" step="0.1" value={p.bpm} onChange={(e) => set({ bpm: Math.max(0, +e.target.value) }, 'bpm')} />
          <button onClick={onTap}>タップで測る</button>
          <span className="muted"> 0 = 拍なし(吸着はコマ単位)</span>
        </label>
        <label>
          1拍目の位置(秒) <input type="number" step="0.01" value={p.beatOffset} onChange={(e) => set({ beatOffset: +e.target.value }, 'bo')} />
        </label>
        <div className="row">
          <span className="grow" />
          <button className="primary" onClick={onClose}>閉じる</button>
        </div>
      </div>
    </div>
  )
}

function ExportDialog({ onRun, onClose }) {
  const [range, setRange] = useState('all')
  const [scale, setScale] = useState(1)
  const [placeholder, setPlaceholder] = useState(true)
  const [folder, setFolder] = useState(() => {
    try {
      return localStorage.getItem('davinci:dir') ?? ''
    } catch {
      return ''
    }
  })
  const [steps, setSteps] = useState(false)
  const runDavinci = () => {
    try {
      localStorage.setItem('davinci:dir', folder.trim())
    } catch {
      /* 覚えられなくても書き出しはできる */
    }
    onRun('davinci', { placeholder, folder, steps })
  }
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <h3>書き出し</h3>
        <h4>🎬 MP4(曲入り)</h4>
        <div className="row wrap">
          <label className="inline"><input type="radio" checked={range === 'all'} onChange={() => setRange('all')} /> 全体</label>
          <label className="inline"><input type="radio" checked={range === 'cut'} onChange={() => setRange('cut')} /> 今のカットだけ</label>
          <select value={scale} onChange={(e) => setScale(+e.target.value)}>
            <option value={1}>原寸</option>
            <option value={0.5}>1/2(確認用・速い)</option>
          </select>
          <label className="inline"><input type="checkbox" checked={placeholder} onChange={(e) => setPlaceholder(e.target.checked)} /> 空のカットに番号を出す</label>
        </div>
        <div className="row"><button className="primary" onClick={() => onRun('mp4', { range, scale, placeholder })}>MP4 を書き出す</button></div>
        <h4>🖼 今のコマを PNG</h4>
        <p className="muted small-text">3D のレイアウトやペイントを、生成ツールなどへ渡す下絵にできます。</p>
        <div className="row"><button onClick={() => onRun('png')}>PNG を書き出す</button></div>
        <h4>🎞 DaVinci Resolve へ</h4>
        <p className="muted small-text">曲・切り抜いた動画・画像・文字・白飛び / 暗転を、並べた状態のままタイムラインにします。ZIP を下のフォルダに置いて「すべて展開」し、Resolve の「ファイル &gt; 読み込み &gt; タイムライン」で timeline.fcpxml を開きます。</p>
        <label>
          ZIP を展開するフォルダ
          <input type="text" value={folder} placeholder="例: C:\Users\…\作品フォルダ" spellCheck={false} onChange={(e) => setFolder(e.target.value)} />
        </label>
        <p className="muted small-text">
          {folder.trim() && !isAbsoluteDir(folder)
            ? 'C:\\ や / から始まるフォルダの場所を入れてください'
            : 'ZIP を置くフォルダの場所です(「すべて展開」でできる、ZIP と同じ名前のフォルダは書かなくて大丈夫)。Resolve は素材をこの場所で探すので、展開したあとは動かさないでください。空だと、Resolve で素材の再リンクが要ります。'}
        </p>
        <div className="row wrap">
          <label className="inline"><input type="checkbox" checked={steps} onChange={(e) => setSteps(e.target.checked)} /> 動きとフェードを細かいクリップに分けて入れる(Resolve で動きやフェードが出ないとき用)</label>
        </div>
        <div className="row wrap">
          <button onClick={runDavinci}>DaVinci Resolve 用 ZIP を書き出す</button>
          <label className="inline"><input type="checkbox" checked={placeholder} onChange={(e) => setPlaceholder(e.target.checked)} /> 空のカットに番号を出す</label>
        </div>
        <h4>🟧 Blender へ</h4>
        <p className="muted small-text">ZIP を展開して、Blender で build_op_scene.py を実行すると、曲・カット・2D レイヤー(キー付き)がビデオシーケンサーに、3D の配置とカメラがカットごとのシーンに組み上がります。</p>
        <div className="row"><button onClick={() => onRun('blender')}>Blender 用 ZIP を書き出す</button></div>
        <div className="row"><span className="grow" /><button onClick={onClose}>閉じる</button></div>
      </div>
    </div>
  )
}

const KIND_ICON = { audio: '♪', video: '🎞', image: '🖼' }

function fmtSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/**
 * 使っている素材の一覧。カットを選ぶと、そのカットで使っている素材だけになる。
 * 1つずつ、またはまとめて ZIP で、元のファイルのまま取り出せる
 */
function AssetsDialog({ project, spans, initialCutId, store, onDownload, onDownloadZip, onDavinci, onClose }) {
  const [cutId, setCutId] = useState(initialCutId)
  const usages = assetUsages(project, spans)
  const tagsOf = assetCutTags(project, spans)
  const sel = spans.find((s) => s.cut.id === cutId) ?? null
  const short = sel ? cutName(sel).split(' ')[0] : ''
  // カットを選んでいるときは、そのカットの中で使っているものだけ(曲はカットのものではないので出さない)
  const ids = [...(sel ? usedAssetIds({ music: null, cuts: [sel.cut] }) : usedAssetIds(project))].filter((id) => project.assets[id])
  const whereOf = (id) => (usages.get(id) ?? []).filter((w) => !sel || w.startsWith(short + ' '))
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <h3>素材</h3>
        <p className="muted small-text">読み込んだときのファイルを、そのままの形式でダウンロードします。名前の頭に使っているカットの番号が付きます(曲は「曲_」)。全体の ZIP はカットごとのフォルダに分かれます。ペイントは PNG です。</p>
        <div className="row">
          <select value={sel ? cutId : 'all'} onChange={(e) => setCutId(e.target.value)}>
            <option value="all">全体(曲も含む)</option>
            {spans.map((s) => (
              <option key={s.cut.id} value={s.cut.id}>{cutName(s)}</option>
            ))}
          </select>
          <span className="muted">{ids.length} 個</span>
        </div>
        {ids.length === 0 ? (
          <p className="muted">{sel ? 'このカットで使っている素材はありません' : 'まだ素材がありません'}</p>
        ) : (
          <ul className="asset-list">
            {ids.map((id) => {
              const meta = project.assets[id]
              const item = store.get(id)
              const where = whereOf(id)
              return (
                <li key={id}>
                  <span className="asset-icon">{meta.paint ? '🖌' : KIND_ICON[meta.kind] ?? '・'}</span>
                  <span className="asset-text">
                    <span className="ellipsis" title={`元の名前: ${meta.name}`}>{assetDownloadName(meta.name, sel ? [short] : tagsOf.get(id) ?? [])}</span>
                    <span className="muted small-text ellipsis" title={where.join(' / ')}>
                      {item ? fmtSize(item.file.size) : '見つかりません'}{where.length ? ` ・ ${where.join(' / ')}` : ''}
                    </span>
                  </span>
                  <button onClick={() => onDownload(id, short)} disabled={!item}>⬇</button>
                </li>
              )
            })}
          </ul>
        )}
        <div className="row">
          <button onClick={() => onDownloadZip(ids, short)} disabled={ids.length === 0}>{sel ? `${short} の素材を ZIP で` : '全部を ZIP で'}ダウンロード</button>
          <button onClick={onDavinci} title="並べた状態のまま DaVinci Resolve で開ける形で書き出します">DaVinci Resolve 用…</button>
          <span className="grow" />
          <button onClick={onClose}>閉じる</button>
        </div>
      </div>
    </div>
  )
}
