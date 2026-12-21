// 純粋なロジックの確認: node scripts/test-logic.mjs
import assert from 'node:assert/strict'
import {
  newProject, addCutAt, cutSpans, spanAt, removeCut, moveCutStart, newLayer, layerPose, layerMediaTime, layerRange, trimLayerStart, trimLayerEnd, setPose, addKey, removeKey,
  snapTime, cameraPose, newThree, parseProject, pruneAssets, transitionAt, newEffectLayer, effectAlpha, effectRange, updateCut,
  newTextLayer, textAnimState, charProgress,
} from '../src/engine/project.js'
import { writeZip, readZip } from '../src/engine/zip.js'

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

console.log(`\n${n} 件 OK`)
