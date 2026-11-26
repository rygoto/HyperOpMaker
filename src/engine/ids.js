let counter = 0

/** 保存しても重ならない程度の短い id */
export function uid(prefix = 'id') {
  counter = (counter + 1) % 1296
  const time = Date.now().toString(36).slice(-6)
  const rand = Math.floor(Math.random() * 36 ** 4).toString(36).padStart(4, '0')
  return `${prefix}_${time}${counter.toString(36).padStart(2, '0')}${rand}`
}
