/**
 * 再生の時計。曲があれば Web Audio で鳴らし、その再生位置を時計にする(絵と音がずれない)。
 * 曲が無ければ performance.now で進める。
 */
import { getAudioContext } from './assets.js'

export class Player {
  constructor() {
    this.buffer = null
    this.volume = 1
    this.playing = false
    this.offset = 0 // 再生を始めた位置(秒)
    this.startedAt = 0 // その時の時計
    this.source = null
    this.gain = null
    this.rate = 1
  }

  setBuffer(buffer) {
    const was = this.playing
    const t = this.time()
    if (was) this.pause()
    this.buffer = buffer
    if (was) this.play(t)
  }

  setVolume(v) {
    this.volume = v
    if (this.gain) this.gain.gain.value = v
  }

  clock() {
    return this.buffer ? getAudioContext().currentTime : performance.now() / 1000
  }

  time() {
    if (!this.playing) return this.offset
    return this.offset + (this.clock() - this.startedAt) * this.rate
  }

  /** ユーザー操作の中から呼ぶ(iPad は音を出す許可がそこでしか取れない) */
  play(from = this.offset) {
    this.stopSource()
    this.offset = Math.max(0, from)
    if (this.buffer) {
      const ctx = getAudioContext()
      if (ctx.state === 'suspended') ctx.resume()
      this.gain = ctx.createGain()
      this.gain.gain.value = this.volume
      this.gain.connect(ctx.destination)
      if (this.offset < this.buffer.duration) {
        const src = ctx.createBufferSource()
        src.buffer = this.buffer
        src.playbackRate.value = this.rate
        src.connect(this.gain)
        src.start(0, this.offset)
        this.source = src
      }
    }
    this.startedAt = this.clock()
    this.playing = true
  }

  pause() {
    if (!this.playing) return
    this.offset = this.time()
    this.stopSource()
    this.playing = false
  }

  seek(t) {
    if (this.playing) this.play(t)
    else this.offset = Math.max(0, t)
  }

  setRate(rate) {
    const t = this.time()
    this.rate = rate
    if (this.playing) this.play(t)
    else this.offset = t
  }

  stopSource() {
    try {
      this.source?.stop()
    } catch {
      /* 止まっている */
    }
    this.source?.disconnect()
    this.gain?.disconnect()
    this.source = null
    this.gain = null
  }
}
