import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * 元に戻せる状態。set(next, mergeKey) の mergeKey が直前と同じなら1つの操作にまとめる
 * (ドラッグ中の連続した変更が、元に戻す1回で戻るように)
 */
export function useHistory(initial, limit = 200) {
  const [state, setState] = useState(() => ({ past: [], present: initial, future: [], key: null }))

  const set = useCallback(
    (next, mergeKey = null) =>
      setState((s) => {
        const value = typeof next === 'function' ? next(s.present) : next
        if (value === s.present) return s
        if (mergeKey && mergeKey === s.key) return { ...s, present: value, future: [] }
        return { past: [...s.past, s.present].slice(-limit), present: value, future: [], key: mergeKey }
      }),
    [limit],
  )
  const undo = useCallback(
    () =>
      setState((s) =>
        s.past.length === 0 ? s : { past: s.past.slice(0, -1), present: s.past[s.past.length - 1], future: [s.present, ...s.future], key: null },
      ),
    [],
  )
  const redo = useCallback(
    () => setState((s) => (s.future.length === 0 ? s : { past: [...s.past, s.present], present: s.future[0], future: s.future.slice(1), key: null })),
    [],
  )
  const reset = useCallback((value) => setState({ past: [], present: value, future: [], key: null }), [])
  /** 次の set を別の操作として積む(ドラッグの終わりに呼ぶ) */
  const seal = useCallback(() => setState((s) => (s.key ? { ...s, key: null } : s)), [])

  return { value: state.present, set, undo, redo, reset, seal, canUndo: state.past.length > 0, canRedo: state.future.length > 0 }
}

/** 再生中は fps 回/秒くらい、止まっていればすぐ、再生位置を React に知らせる */
export function usePlayerTime(player, fps = 12) {
  const [state, setState] = useState({ t: player.time(), playing: player.playing })
  useEffect(() => {
    let raf = 0
    let last = 0
    const loop = (now) => {
      if (now - last > 1000 / fps) {
        last = now
        setState((prev) => {
          const t = player.time()
          return Math.abs(t - prev.t) > 1e-6 || prev.playing !== player.playing ? { t, playing: player.playing } : prev
        })
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [player, fps])
  return state
}

/** 素材の置き場が変わったら数が増える(描き直しのきっかけ) */
export function useStoreVersion(store) {
  const [v, setV] = useState(0)
  useEffect(() => store.subscribe(() => setV((x) => x + 1)), [store])
  return v
}

export function useLatest(value) {
  const ref = useRef(value)
  ref.current = value
  return ref
}
