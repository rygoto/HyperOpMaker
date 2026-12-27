// 純粋なロジックの確認: node scripts/test-logic.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  newProject, addCutAt, cutSpans, spanAt, removeCut, moveCutStart, newLayer, layerPose, layerMediaTime, layerRange, trimLayerStart, trimLayerEnd, setPose, addKey, removeKey,
  snapTime, cameraPose, newThree, parseProject, pruneAssets, transitionAt, newEffectLayer, effectAlpha, effectRange, updateCut,
  newTextLayer, textAnimState, charProgress,
} from '../src/engine/project.js'
import { writeZip, readZip } from '../src/engine/zip.js'
import { davinciPlan, buildFcpxml, simplifyKeys, folderUrl, mediaNamer, extractedFolder, splitFades } from '../src/engine/davinci.js'

let n = 0
const test = async (name, fn) => {
  await fn()
  n++
  console.log('ok -', name)
}

await test('カットを足すと時刻順に並び、番号が振られる', () => {
  let p = newProject()
  p = addCutAt(p, 10).project
  p = addCutAt(p, 4).project
  const s = cutSpans(p, 20)
  assert.deepEqual(s.map((x) => [x.number, x.start, x.end]), [[1, 0, 4], [2, 4, 10], [3, 10, 20]])
  assert.equal(spanAt(s, 5).number, 2)
  assert.equal(spanAt(s, 10).number, 3)
  assert.equal(addCutAt(p, 4.01).id, null, '同じ所には足さない')
})

await test('コマの途中にあるカットの頭は、近いフレームの区切りにそろう(書き出しで前のカットが1コマ残らない)', () => {
  let p = { ...newProject(), fps: 30 }
  p = addCutAt(p, 2.04).project // 61.2 コマ目
  const s = cutSpans(p, 10)
  assert.equal(s[1].start, 61 / 30)
  assert.equal(s[0].end, 61 / 30)
  assert.equal(spanAt(s, 61 / 30).number, 2, '61 コマ目はもう新しいカット')
  assert.equal(spanAt(s, 60 / 30).number, 1)
})

await test('カットを消すと前のカットが伸びる / 先頭を消すと次が 0 秒から', () => {
  let p = newProject()
  p = addCutAt(p, 5).project
  p = addCutAt(p, 8).project
  const [a, b] = p.cuts
  const q = removeCut(p, b.id)
  assert.deepEqual(cutSpans(q, 10).map((x) => [x.start, x.end]), [[0, 8], [8, 10]])
  const r = removeCut(p, a.id)
  assert.equal(cutSpans(r, 10)[0].start, 0)
  assert.equal(removeCut(removeCut(r, r.cuts[0].id), r.cuts[1].id).cuts.length, 1, '最後の1つは残る')
})

await test('カットの頭は前後のカットを越えない', () => {
  let p = newProject()
  p = addCutAt(p, 5).project
  p = addCutAt(p, 8).project
  const mid = p.cuts[1]
  assert.ok(moveCutStart(p, mid.id, 100).cuts.find((c) => c.id === mid.id).start < 8)
  assert.ok(moveCutStart(p, mid.id, -3).cuts.find((c) => c.id === mid.id).start > 0)
  assert.equal(moveCutStart(p, p.cuts[0].id, 3), p, '先頭は動かない')
})

await test('拍への吸着', () => {
  const p = { ...newProject(), bpm: 120, beatOffset: 0.1 }
  assert.equal(snapTime(p, 0.64), 0.6)
  assert.equal(snapTime({ ...p, bpm: 0 }, 0.51), 12 / 24)
})

await test('キーの補間と自動キー', () => {
  let l = newLayer('image')
  l = setPose(l, 0.5, { x: 100 })
  assert.equal(l.keys.length, 0, 'キーが無ければ base を動かす')
  assert.equal(l.base.x, 100)
  l = addKey(l, 0)
  l = setPose(l, 1, { x: 300 })
  assert.equal(l.keys.length, 2)
  l = { ...l, keys: l.keys.map((k) => ({ ...k, ease: 'linear' })) }
  assert.equal(layerPose(l, 0.5).x, 200)
  assert.equal(layerPose(l, 5).x, 300, '最後のキーより後ろは止まる')
  const shifted = setPose(l, 0.5, { x: 250 }, { autoKey: false })
  assert.deepEqual(shifted.keys.map((k) => k.x), [150, 350], '自動キーを切ると全キーがずれる')
  const one = removeKey(removeKey(l, l.keys[1].id), l.keys[0].id)
  assert.equal(one.keys.length, 0)
  assert.equal(one.base.x, 100, '最後のキーを消すとその姿勢で止まる')
})

await test('動画レイヤーの出すタイミング', () => {
  const l = { ...newLayer('video'), start: 1, offset: 0.5 }
  assert.equal(layerMediaTime(l, 0.5, 4), null, '出す時刻より前は出ない')
  assert.equal(layerMediaTime(l, 1, 4), 0.5, '出た瞬間は素材の頭(offset)')
  assert.equal(layerMediaTime(l, 2, 4), 1.5)
  assert.equal(layerMediaTime(l, 10, 4), 4, '終わったら最後のコマで止める')
  assert.equal(layerMediaTime({ ...l, after: 'hide' }, 10, 4), null)
  assert.equal(layerMediaTime({ ...l, after: 'loop' }, 1 + 3.5 + 0.25, 4), 0.75)
  assert.equal(layerMediaTime({ ...newLayer('video'), start: -1 }, 0, 4), 1, 'マイナスなら途中から')
  const old = { ...newLayer('video') }
  delete old.start
  delete old.after
  assert.equal(layerMediaTime(old, 2, 0), 2, '前の版のデータ(start なし)はカットの頭から')
})

await test('レイヤーの表示時間(画像・動画とも、出す / 消す時刻を別々に変えられる)', () => {
  let l = newLayer('image')
  assert.deepEqual(layerRange(l, 4), { a: 0, b: 4 })
  l = { ...l, ...trimLayerStart(l, 1, 4, 24) }
  assert.equal(l.showLen, null, '消す時刻はカットの終わりのまま')
  l = { ...l, ...trimLayerEnd(l, 3, 4, 24) }
  assert.deepEqual(layerRange(l, 4), { a: 1, b: 3 })
  assert.equal(layerMediaTime(l, 0.9), null)
  assert.notEqual(layerMediaTime(l, 1), null)
  assert.notEqual(layerMediaTime(l, 2.95), null)
  assert.equal(layerMediaTime(l, 3), null)
  assert.deepEqual(layerRange({ ...l, ...trimLayerStart(l, 2, 4, 24) }, 4), { a: 2, b: 3 }, '出す時刻を変えても消す時刻は動かない')
  assert.ok(trimLayerStart(l, 9, 4, 24).showLen > 0, '出す時刻は消す時刻を越えない')
  assert.ok(trimLayerEnd(l, 0, 4, 24).showLen > 0)
  assert.equal(trimLayerStart(l, -1, 4, 24).start, 0)
  assert.equal(trimLayerEnd(l, 4, 4, 24).showLen, null, 'カットの終わりまで伸ばすと尺についてくる')
  const old = newLayer('image')
  delete old.start
  delete old.showLen
  assert.deepEqual(layerRange(old, 2), { a: 0, b: 2 }, '前の版のデータはカット全体')
  assert.equal(layerMediaTime(old, 1), 1)
})

await test('カメラの補間', () => {
  const t = newThree()
  t.camera.keys = [
    { id: 'a', t: 0, pos: [0, 0, 10], target: [0, 0, 0], fov: 40, ease: 'linear' },
    { id: 'b', t: 2, pos: [0, 0, 0], target: [0, 0, -10], fov: 20, ease: 'linear' },
  ]
  const m = cameraPose(t, 1)
  assert.deepEqual(m.pos, [0, 0, 5])
  assert.equal(m.fov, 30)
})

await test('エフェクト: カット頭は色から明け、カット尻は色に飛ぶ。尻のものはカットの尺が変わっても尻にくっつく', () => {
  const head = { ...newEffectLayer('whiteHead'), duration: 1, curve: 'linear' }
  assert.equal(effectAlpha(head, 0, 4), 1)
  assert.equal(effectAlpha(head, 0.5, 4), 0.5)
  assert.equal(effectAlpha(head, 1, 4), 0)
  assert.equal(effectAlpha(head, 3, 4), 0)
  const tail = { ...newEffectLayer('whiteTail'), duration: 1, curve: 'linear' }
  assert.equal(effectAlpha(tail, 2.9, 4), 0)
  assert.equal(effectAlpha(tail, 3.5, 4), 0.5)
  assert.ok(effectAlpha(tail, 3.99, 4) > 0.98)
  assert.equal(effectAlpha(tail, 5.5, 6), 0.5, '尺が 6秒になっても尻の 1秒にかかる')
  assert.deepEqual(effectRange({ ...tail, duration: 9 }, 2), { a: 0, b: 2 }, '長さはカットの尺に収める')
  assert.equal(effectAlpha({ ...head, strength: 0.5 }, 0, 4), 0.5)
})

await test('エフェクト: 古いファイルの白フェード / 白フラッシュはエフェクトレイヤーに直して読む', () => {
  let p = newProject()
  p = addCutAt(p, 4).project
  p = addCutAt(p, 6).project
  p = updateCut(p, p.cuts[1].id, { transition: { type: 'white', duration: 1 } })
  p = updateCut(p, p.cuts[2].id, { transition: { type: 'flash', duration: 0.5 } })
  const back = parseProject(JSON.stringify(p))
  assert.equal(back.cuts[1].transition, null)
  assert.equal(back.cuts[0].layers[0].anchor, 'tail')
  assert.equal(back.cuts[0].layers[0].duration, 0.5)
  assert.equal(back.cuts[1].layers[0].anchor, 'head')
  assert.equal(back.cuts[2].layers[0].dir, 'out')
  assert.equal(back.cuts[2].layers[0].duration, 0.5)
})

await test('画面転換: オーバーラップは境目から前のカットを下に敷く / 短いカットでは長さを詰める', () => {
  let p = newProject()
  p = addCutAt(p, 4).project
  p = addCutAt(p, 4.5).project
  p = updateCut(p, p.cuts[1].id, { transition: { type: 'dissolve', duration: 2 } })
  const s = cutSpans(p, 10)
  const tr = transitionAt(s, 4.1)
  assert.equal(tr.under.span.number, 1)
  assert.ok(tr.under.alpha > 0 && tr.under.alpha < 1)
  assert.equal(transitionAt(s, 4.6), null, 'C02 は 0.5秒なので、そこで終わる')
  assert.equal(transitionAt(s, 1), null)
})

await test('プロジェクトの読み直しと未使用素材の掃除', () => {
  let p = newProject()
  p.assets = { a: { id: 'a', name: 'x.png' }, b: { id: 'b', name: 'y.png' } }
  p.cuts[0].layers = [{ ...newLayer('image'), assetId: 'a' }]
  const pr = pruneAssets(p)
  assert.deepEqual(Object.keys(pr.assets), ['a'])
  const back = parseProject(JSON.stringify(pr))
  assert.equal(back.cuts[0].layers[0].assetId, 'a')
  assert.throws(() => parseProject('{"app":"other"}'))
})

await test('無圧縮 ZIP の往復(日本語の名前)', async () => {
  const blob = await writeZip([
    { name: 'project.json', blob: new Blob(['{"a":1}']) },
    { name: 'assets/x/絵.png', blob: new Blob([new Uint8Array([1, 2, 3])]) },
  ])
  const m = await readZip(blob)
  assert.equal(await m.get('project.json').text(), '{"a":1}')
  assert.deepEqual([...new Uint8Array(await m.get('assets/x/絵.png').arrayBuffer())], [1, 2, 3])
})


await test('文字レイヤー: 出す時刻から出し方、消す時刻に向けて消し方がかかる', () => {
  const l = { ...newTextLayer('山田'), start: 1, showLen: 3, inAnim: 'fade', inDur: 0.5, outAnim: 'type', outDur: 1 }
  assert.equal(textAnimState(l, 0.9, 10), null, '出る前')
  assert.deepEqual(textAnimState(l, 1.25, 10), { anim: 'fade', p: 0.5, out: false })
  assert.deepEqual(textAnimState(l, 2, 10), { anim: 'none', p: 1, out: false })
  assert.deepEqual(textAnimState(l, 3.5, 10), { anim: 'type', p: 0.5, out: true })
  assert.equal(textAnimState(l, 4, 10), null, '消えた後')
  const whole = { ...l, start: 0, showLen: null }
  assert.equal(textAnimState(whole, 5.5, 6).p, 0.5, 'カット全体なら、カットの終わりに向けて消える')
  const none = { ...l, inAnim: 'none', outAnim: 'none' }
  assert.deepEqual(textAnimState(none, 1, 10), { anim: 'none', p: 1, out: false })
})

await test('文字レイヤー: 1文字ずつの見え方', () => {
  assert.deepEqual([0, 1, 2, 3].map((i) => charProgress('type', 0.5, i, 4)), [1, 1, 0, 0])
  assert.deepEqual([0, 1, 2, 3].map((i) => charProgress('type', 0.5, i, 4, true)), [1, 1, 0, 0], '消えるときは後ろから')
  assert.equal(charProgress('chars', 0, 0, 10), 0)
  assert.equal(charProgress('chars', 1, 9, 10), 1)
  assert.ok(charProgress('chars', 0.3, 0, 10) > charProgress('chars', 0.3, 5, 10), '頭の文字から出る')
  assert.ok(charProgress('chars', 0.7, 0, 10, true) < charProgress('chars', 0.7, 9, 10, true), '消えるときは頭の文字から')
})

await test('文字レイヤーは保存して開いても設定が残り、素材を持たない', () => {
  const p = newProject()
  p.cuts[0].layers.push({ ...newTextLayer('監督\n田中'), size: 40, inAnim: 'chars' })
  const q = parseProject(JSON.stringify(p))
  const l = q.cuts[0].layers[0]
  assert.equal(l.type, 'text')
  assert.equal(l.text, '監督\n田中')
  assert.equal(l.size, 40)
  assert.equal(l.inAnim, 'chars')
  assert.equal(l.outAnim, 'fade', '足りない項目は既定値')
  assert.deepEqual(Object.keys(pruneAssets(q).assets), [])
})

/** 試しのプロジェクト(3カット、2つ目はオーバーラップで入る) */
function davinciSample() {
  let p = { ...newProject(), fps: 24 }
  p = addCutAt(p, 2).project
  p = addCutAt(p, 5).project
  const [c1, c2] = p.cuts
  const pic = { ...newLayer('image', { assetId: 'pic', width: 400, height: 200 }), start: 0.5, showLen: 1 }
  pic.keys = [{ id: 'a', t: 0.5, x: 0, y: 0, scale: 1, rot: 0, opacity: 1, ease: 'linear' }, { id: 'b', t: 1.5, x: 108, y: 54, scale: 2, rot: 30, opacity: 1, ease: 'linear' }]
  p = updateCut(p, c1.id, { label: '頭 & <尾>', replace: { assetId: 'mov', offset: 3 }, layers: [pic, newEffectLayer('whiteTail')] })
  p = updateCut(p, c2.id, { transition: { type: 'dissolve', duration: 0.5 }, layers: [{ ...newTextLayer('あいう'), inAnim: 'type', inDur: 1, outAnim: 'fade', outDur: 0.5 }] })
  const items = { mov: { kind: 'video', width: 1280, height: 720, duration: 20 }, pic: { kind: 'image', width: 400, height: 200 } }
  const spans = cutSpans(p, 8)
  return { p, spans, clips: davinciPlan(p, spans, { get: (id) => items[id] ?? null }) }
}

await test('DaVinci: 動画は「どこから」の秒から、使う長さだけ切り抜く', () => {
  const { clips } = davinciSample()
  const v = clips.find((c) => c.media.type === 'video')
  assert.deepEqual([v.track, v.from, v.to], [0, 0, 60], 'オーバーラップの 0.5 秒ぶん後ろに延びる')
  assert.equal(v.media.times.length, 60)
  assert.equal(v.media.times[0], 3)
  assert.ok(Math.abs(v.media.times[24] - 4) < 1e-9)
})

await test('DaVinci: 画像・白飛び・文字が、出ている時間だけ上のトラックに並ぶ', () => {
  const { clips } = davinciSample()
  const pic = clips.find((c) => c.media.key === 'image:pic')
  assert.deepEqual([pic.track, pic.from, pic.to], [1, 12, 36])
  const fx = clips.find((c) => c.media.type === 'solid')
  assert.equal(fx.track, 2)
  assert.equal(fx.to, 48, '白飛びはカットの尻まで')
  assert.ok(fx.poses.at(-1).opacity > 0.95)
  const text = clips.filter((c) => c.media.type === 'text')
  assert.deepEqual(text.map((c) => [c.track, c.from, c.to]), [[4, 48, 120]], '出し方があっても1クリップ')
  assert.ok(text[0].poses.every((q) => q.opacity === 1), 'フェードは付けない')
  // オーバーラップで入るカットは、前のカットより上のトラックで不透明度が上がる
  const base = clips.find((c) => c.media.type === 'placeholder' && c.from >= 48)
  assert.equal(base.track, 3)
  assert.equal(base.from, 49, '不透明度 0 の最初のコマは落とす')
  assert.ok(Math.abs(base.poses[2].opacity - 0.125) < 1e-9)
  assert.equal(base.poses.at(-1).opacity, 1)
  // 同じトラックでクリップが重ならない
  for (const a of clips) for (const b of clips) if (a !== b && a.track === b.track) assert.ok(a.to <= b.from || b.to <= a.from)
})

await test('DaVinci: キーは誤差の範囲で減らし、動かなければ1つ', () => {
  assert.deepEqual(simplifyKeys([[1], [1], [1]], 0.1), [0])
  assert.deepEqual(simplifyKeys([[0], [1], [2], [3]], 0.1), [0, 3])
  assert.deepEqual(simplifyKeys([[0], [0], [0], [5]], 0.1), [0, 2, 3], '止めからの切り替えは直前にキーが残る')
})

await test('DaVinci: FCPXML の時刻・位置・拡大・回転', () => {
  const { p, clips } = davinciSample()
  const nameOf = mediaNamer()
  const sizes = { video: [1280, 720], image: [400, 200] }
  const made = new Map()
  const withFile = splitFades(clips).map((c) => {
    const [w, h] = sizes[c.media.type] ?? [1920, 1080]
    if (!made.has(c.media.key)) made.set(c.media.key, { name: nameOf('x', '', 'png'), w, h, disp: c.disp ? undefined : { w, h }, video: c.media.type === 'video', frames: c.to - c.from })
    return { ...c, file: made.get(c.media.key) }
  })
  const xml = buildFcpxml({ title: 'a', width: p.width, height: p.height, fps: 24, total: 192, clips: withFile, music: { name: 'm.wav', seconds: 8, volume: 0.5, channels: 2, rate: 48000 }, root: folderUrl('D:\\OP\\曲 1') })
  assert.ok(xml.includes('頭 &amp; &lt;尾&gt;'))
  assert.ok(xml.includes('src="file:///D:/OP/%E6%9B%B2%201/media/x.png"'))
  assert.ok(xml.includes('amount="-6.0206dB"'))
  if (process.env.FCPXML_OUT) fs.writeFileSync(process.env.FCPXML_OUT, xml) // Resolve で開いて確かめる用
  // 400×200 は枠に収めると 4.8 倍。等倍に戻す 1/4.8 から、2 倍の 2/4.8 へ
  const lane = (n) => new RegExp(`<spine lane="${n}" offset="0s">([\\s\\S]*?)</spine>`).exec(xml)[1]
  const pic = /<video [\s\S]*?<\/video>/.exec(lane(2))[0]
  assert.ok(pic.includes('offset="12/24s" start="0s" duration="24/24s"'))
  assert.ok(pic.includes('scale="0.20833 0.20833"'))
  assert.match(pic, /name="position".*?time="23\/24s" value="9\.58\d* -4\.79\d*"/, '高さの % で、下は負')
  assert.match(pic, /name="rotation".*?time="23\/24s" value="-28\.75"/, '時計回りは負')
  // トラックごとに 0 秒からすき間なくつながる(Resolve に段を詰めさせない)
  for (const n of [1, 2, 3, 4, 5]) {
    let at = 0
    for (const m of lane(n).matchAll(/^<(?:video|asset-clip|gap) [^>]*?offset="(\d+)[^"]*"[^>]*?duration="(\d+)/gm)) {
      assert.equal(+m[1], at)
      at += +m[2]
    }
    assert.ok(at > 0)
  }
  // 不透明度のキーは Resolve が読まないので使わない。フェードはディゾルブに
  assert.ok(!xml.includes('name="amount"'))
  assert.match(lane(3), /<transition name="Cross Dissolve" offset="37\/24s" duration="10\/24s">.*\n<video [^>]*offset="37\/24s"/, '白飛びは濃くなっていく')
  assert.ok(!/adjust-blend/.test(lane(3)))
  // Resolve は素材の名前をクリップ名に使う
  assert.match(xml, /<asset [^>]*name="C01 頭 &amp; &lt;尾&gt;"/)
  assert.match(lane(-1), /srcEnable="audio"/)
})

await test('DaVinci: フェードはディゾルブ、ほかの不透明度の変化は切り分け', () => {
  const clip = (from, ops, track = 0) => ({ track, from, to: from + ops.length, poses: ops.map((opacity) => ({ x: 0, y: 0, scale: 1, rot: 0, opacity })) })
  const [a] = splitFades([clip(10, [0.1, 0.5, 0.9, 1, 1, 0.8, 0.4, 0.1])])
  assert.deepEqual([a.from, a.to, a.amount, a.fadeIn, a.fadeOut], [10, 18, 1, 3, 3])
  // 白から明ける: 最初から濃く、だんだん消える
  const [w] = splitFades([clip(0, [1, 0.75, 0.5, 0.25])])
  assert.deepEqual([w.amount, w.fadeIn, w.fadeOut], [1, 0, 3])
  // 隣とくっついているときは1コマ空ける
  const [x, y] = splitFades([clip(0, [1, 0.75, 0.5, 0.25]), clip(4, [1, 1])])
  assert.deepEqual([x.to, x.fadeOut, y.from], [3, 2, 4])
  // 途中で薄くなるもの、0 から始まらないものは切り分ける
  const dip = splitFades([clip(5, [1, 1, 0.5, 0.5, 1])])
  assert.deepEqual(dip.map((c) => [c.from, c.to, c.inF, c.amount]), [[5, 7, 0, 1], [7, 9, 2, 0.5], [9, 10, 4, 1]])
  const all = splitFades([clip(0, [0.1, 0.5, 0.9, 1, 1])], { steps: true })
  assert.deepEqual(all.map((c) => c.amount), [0.1, 0.5, 0.9, 1])
  assert.ok(all.every((c) => !c.fadeIn && !c.fadeOut))
})

await test('DaVinci: 「すべて展開」でできる ZIP と同じ名前のフォルダを指す', () => {
  assert.equal(extractedFolder('C:\\作品\\', 'op_davinci.zip'), 'C:\\作品\\op_davinci')
  assert.equal(extractedFolder('"C:\\作品"', 'op.zip'), 'C:\\作品\\op')
  assert.equal(extractedFolder('/Users/a', 'op.zip'), '/Users/a/op')
  assert.equal(extractedFolder('作品', 'op.zip'), '', '絶対パスでなければ使わない')
})

await test('DaVinci: 12fps は 24fps のタイムラインに直し、フォルダは空なら空のまま', () => {
  const file = { name: 'a.png', w: 1920, h: 1080 }
  const clip = { track: 0, from: 3, to: 6, name: 'x', blend: 'multiply', disp: { w: 1920, h: 1080 }, file, poses: Array(3).fill({ x: 0, y: 0, scale: 1, rot: 0, opacity: 1 }) }
  const xml = buildFcpxml({ title: 'a', width: 1920, height: 1080, fps: 12, total: 12, clips: [clip], music: null, root: 'file:///x' })
  assert.ok(xml.includes('frameDuration="1/24s"'))
  assert.ok(xml.includes('offset="6/24s" start="0s" duration="6/24s"'))
  assert.ok(xml.includes('mode="4"'))
  assert.equal(folderUrl('  '), '')
  assert.equal(folderUrl('/Users/a b/x/'), 'file:///Users/a%20b/x')
})

console.log(`\n${n} 件 OK`)
