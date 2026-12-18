/**
 * Blender へ渡す ZIP を作る。
 *   op_scene.json     … Blender 向けに直した(フレーム単位の)データ
 *   build_op_scene.py … Blender で実行すると組み上がるスクリプト
 *   assets/...        … 曲・画像・動画・ペイント
 *
 * 組み上がるもの:
 *   シーン「OP_3D」 … 各カットの 3D 配置(カットごとのコレクション。カットごとに X 方向へずらして並べる)と
 *                     カメラ(キーフレーム付き)。タイムラインのマーカーにカメラを結びつけてあるので、
 *                     そのまま再生するとカットごとにカメラが切り替わる
 *   シーン「OP_Edit」… ビデオシーケンサーに 曲 / 3D(シーンストリップ) / 差し替え動画 / 2D レイヤー(位置・拡大・回転・不透明度のキー付き)
 */
import { writeZip } from './zip.js'
import { cutSpans, layerPose, sortCuts } from './project.js'
import { LANDSCAPE_RES, landscapeHeights, objectMatrix } from './threeScene.js'
import { BLENDER_SCRIPT } from './blenderScript.js'

function safeName(name) {
  return String(name ?? 'file').replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '').trim() || 'file'
}

/** Blender に渡すデータ(フレームは 1 始まり) */
export function blenderData(project, store, duration) {
  const fps = project.fps
  const f = (t) => Math.round(t * fps) + 1
  const spans = cutSpans({ ...project, cuts: sortCuts(project.cuts) }, duration)
  const files = {}
  const fileOf = (id) => {
    const meta = project.assets[id]
    if (!meta || !store.get(id)) return null
    files[id] = `assets/${id}/${safeName(meta.name)}`
    return files[id]
  }

  const cuts = spans.map((s) => {
    const c = s.cut
    const start = f(s.start)
    const end = Math.max(start + 1, f(s.end))
    const out = { number: s.number, label: c.label, memo: c.memo, start, end, color: c.color, replace: null, three: null, layers: [] }
    if (c.replace?.assetId) {
      const path = fileOf(c.replace.assetId)
      const meta = project.assets[c.replace.assetId]
      if (path) out.replace = { path, kind: meta.kind, offset_frames: Math.round((c.replace.offset ?? 0) * fps) }
    }
    if (c.three?.enabled) {
      const t = c.three
      out.three = {
        sky: t.sky,
        sun: t.sun,
        objects: t.objects.map((o) => ({
          type: o.type,
          name: o.name,
          color: o.color,
          matrix: objectMatrix(o),
          image: o.type === 'billboard' && o.assetId ? fileOf(o.assetId) : null,
          heights: o.type === 'landscape' ? Array.from(landscapeHeights(o.seed), (v) => Math.round(v * 1e4) / 1e4) : null,
          res: o.type === 'landscape' ? LANDSCAPE_RES : 0,
        })),
        camera: {
          base: t.camera.base,
          keys: [...t.camera.keys].sort((a, b) => a.t - b.t).map((k) => ({ frame: start + Math.round(k.t * fps), pos: k.pos, target: k.target, fov: k.fov, roll: k.roll ?? 0, ease: k.ease })),
        },
      }
    }
    for (const l of c.layers) {
      const path = fileOf(l.assetId)
      if (!path) continue
      const meta = project.assets[l.assetId]
      const keys = l.keys.length > 0
        ? [...l.keys].sort((a, b) => a.t - b.t).map((k) => ({ frame: start + Math.round(k.t * fps), ...layerPose({ ...l, keys: [k] }, 0), ease: k.ease }))
        : [{ frame: start, ...l.base, ease: 'linear' }]
      out.layers.push({
        name: l.name,
        type: l.type,
        kind: meta.kind,
        path,
        visible: l.visible,
        blend: l.blend,
        start_frames: Math.round((l.start ?? 0) * fps),
        show_frames: l.showLen == null ? null : Math.round(l.showLen * fps),
        offset_frames: l.type === 'video' ? Math.round((l.offset ?? 0) * fps) : 0,
        media_frames: l.type === 'video' ? Math.round((meta.duration || 0) * fps) : 0,
        after: l.after ?? 'hold',
        width: l.type === 'paint' ? project.width : l.width || meta.width,
        height: l.type === 'paint' ? project.height : l.height || meta.height,
        keys,
      })
    }
    return out
  })

  const music = project.music?.assetId ? fileOf(project.music.assetId) : null
  return {
    app: 'op-maker',
    title: project.title,
    width: project.width,
    height: project.height,
    fps,
    frame_end: Math.max(1, Math.round(duration * fps)),
    music: music ? { path: music, volume: project.music.volume ?? 1 } : null,
    cuts,
    files,
  }
}

export async function exportBlender(project, store, duration) {
  const data = blenderData(project, store, duration)
  const entries = [
    { name: 'op_scene.json', blob: new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }) },
    { name: 'build_op_scene.py', blob: new Blob([BLENDER_SCRIPT], { type: 'text/x-python' }) },
    {
      name: 'README.txt',
      blob: new Blob([
        [
          'OP Maker → Blender',
          '',
          '1. この ZIP をフォルダに展開する',
          '2. Blender(4.0 以降)を開き、Scripting タブで build_op_scene.py を開いて ▶(Run Script)',
          '   またはコマンドで: blender --python build_op_scene.py',
          '3. シーン「OP_Edit」(ビデオシーケンサー)に曲・カット・2D レイヤーが並び、',
          '   シーン「OP_3D」にカットごとの 3D 配置とカメラができます。',
          '   OP_3D はタイムラインのマーカーでカメラが切り替わります。',
          '',
          'スクリプトは自分と同じフォルダの op_scene.json と assets を読みます。',
        ].join('\r\n'),
      ], { type: 'text/plain' }),
    },
  ]
  for (const [id, path] of Object.entries(data.files)) entries.push({ name: path, blob: store.get(id).file })
  return writeZip(entries)
}
