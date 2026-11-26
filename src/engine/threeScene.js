/**
 * カットの 3D レイアウト(簡易な配置 + カメラワーク)を three.js で組み立てて描く。
 * 座標は three.js のまま(Y が上、1 = 1m)。Blender へ渡すときに Z 上へ直す。
 */
import * as THREE from 'three'
import { cameraPose } from './project.js'

/* ---------------- 地形 ---------------- */

function hash(x, y, seed) {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295
}

function valueNoise(x, y, seed) {
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const fx = x - xi
  const fy = y - yi
  const s = (t) => t * t * (3 - 2 * t)
  const a = hash(xi, yi, seed)
  const b = hash(xi + 1, yi, seed)
  const c = hash(xi, yi + 1, seed)
  const d = hash(xi + 1, yi + 1, seed)
  const u = s(fx)
  const v = s(fy)
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
}

export const LANDSCAPE_RES = 64

/**
 * 地形の高さ((res+1)×(res+1)、0〜1)。同じ seed なら必ず同じ形(Blender 側にもこの値を渡す)。
 * 真ん中は少し低く平らにして、キャラを置きやすくしてある
 */
export function landscapeHeights(seed, res = LANDSCAPE_RES) {
  const n = res + 1
  const out = new Float32Array(n * n)
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = i / res
      const y = j / res
      let h = 0
      let amp = 0.5
      let freq = 3
      for (let o = 0; o < 5; o++) {
        h += amp * valueNoise(x * freq, y * freq, seed + o * 101)
        amp *= 0.5
        freq *= 2
      }
      const dx = x - 0.5
      const dy = y - 0.5
      const r = Math.min(1, Math.sqrt(dx * dx + dy * dy) / 0.35)
      out[j * n + i] = h * (0.15 + 0.85 * r * r)
    }
  }
  return out
}

function landscapeGeometry(seed) {
  const res = LANDSCAPE_RES
  const g = new THREE.PlaneGeometry(1, 1, res, res)
  g.rotateX(-Math.PI / 2)
  const h = landscapeHeights(seed, res)
  const pos = g.attributes.position
  // PlaneGeometry の並びは行(上→下)ごと。rotateX 後は z が -0.5(奥)→ +0.5
  for (let k = 0; k < pos.count; k++) pos.setY(k, h[k])
  g.computeVertexNormals()
  return g
}

/* ---------------- 物体 ---------------- */

const geomCache = new Map()
function geometry(o) {
  if (o.type === 'landscape') return landscapeGeometry(o.seed)
  if (geomCache.has(o.type)) return geomCache.get(o.type)
  let g
  switch (o.type) {
    case 'sphere':
      g = new THREE.SphereGeometry(0.5, 32, 16)
      break
    case 'cylinder':
      g = new THREE.CylinderGeometry(0.5, 0.5, 1, 32)
      break
    case 'cone':
      g = new THREE.ConeGeometry(0.5, 1, 32)
      break
    case 'plane':
      g = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)
      break
    case 'billboard':
      g = new THREE.PlaneGeometry(1, 1)
      break
    default:
      g = new THREE.BoxGeometry(1, 1, 1)
  }
  geomCache.set(o.type, g)
  return g
}

const DEG = Math.PI / 180

export function applyTransform(obj, o) {
  obj.position.set(...o.pos)
  obj.rotation.set(o.rot[0] * DEG, o.rot[1] * DEG, o.rot[2] * DEG, 'XYZ')
  obj.scale.set(...o.scale)
}

export function makeMesh(o, store) {
  let material
  if (o.type === 'billboard') {
    const img = store?.get(o.assetId)?.el
    const tex = img ? new THREE.Texture(img) : null
    if (tex) {
      tex.colorSpace = THREE.SRGBColorSpace
      tex.needsUpdate = true
    }
    material = new THREE.MeshBasicMaterial({ map: tex, color: tex ? 0xffffff : o.color, transparent: true, alphaTest: 0.02, side: THREE.DoubleSide })
  } else {
    material = new THREE.MeshStandardMaterial({ color: o.color, roughness: 0.85, metalness: 0, flatShading: o.type === 'landscape' })
  }
  const mesh = new THREE.Mesh(geometry(o), material)
  mesh.castShadow = o.type !== 'plane' && o.type !== 'landscape'
  mesh.receiveShadow = true
  mesh.userData.objId = o.id
  applyTransform(mesh, o)
  return mesh
}

/** three の設定から Scene を組む。返す dispose で片付ける */
export function buildScene(three, store) {
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(three.sky)
  if (three.fog > 0) scene.fog = new THREE.Fog(three.sky, 5, 5 + 200 * (1 - three.fog))

  const hemi = new THREE.HemisphereLight(three.sky, three.ground, 1.1)
  scene.add(hemi)
  const sun = new THREE.DirectionalLight(0xffffff, three.sun?.intensity ?? 2)
  const d = three.sun?.dir ?? [0.5, 1, 0.3]
  sun.position.set(d[0] * 30, d[1] * 30, d[2] * 30)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  const sc = sun.shadow.camera
  sc.left = sc.bottom = -25
  sc.right = sc.top = 25
  sc.near = 1
  sc.far = 100
  scene.add(sun)

  const meshes = new Map()
  for (const o of three.objects) {
    const m = makeMesh(o, store)
    meshes.set(o.id, m)
    scene.add(m)
  }

  return {
    scene,
    meshes,
    dispose() {
      scene.traverse((obj) => {
        if (obj.isMesh) {
          if (obj.geometry && ![...geomCache.values()].includes(obj.geometry)) obj.geometry.dispose()
          obj.material.map?.dispose()
          obj.material.dispose()
        }
      })
    },
  }
}

export function applyCamera(camera, pose, aspect) {
  camera.fov = pose.fov
  camera.aspect = aspect
  camera.position.set(...pose.pos)
  camera.up.set(0, 1, 0)
  camera.lookAt(...pose.target)
  if (pose.roll) camera.rotateZ(-pose.roll * DEG)
  camera.updateProjectionMatrix()
}

/**
 * 再生・書き出しで使う、カットの 3D を絵にする係。
 * WebGL のコンテキストは1つだけ作って使い回す(iPad は数に限りがある)
 */
export class ThreeRenderer {
  constructor() {
    this.canvas = document.createElement('canvas')
    this.renderer = null
    this.camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.05, 2000)
    this.cache = new Map() // three(設定オブジェクト) → built
    this.storeVersion = 0
  }

  ensure() {
    if (this.renderer) return true
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, preserveDrawingBuffer: true })
      this.renderer.shadowMap.enabled = true
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
      this.renderer.outputColorSpace = THREE.SRGBColorSpace
      return true
    } catch {
      return false
    }
  }

  built(three, store) {
    let b = this.cache.get(three)
    if (b && b.version === this.storeVersion) return b
    if (b) b.dispose()
    b = buildScene(three, store)
    b.version = this.storeVersion
    this.cache.set(three, b)
    // 使わなくなった古い設定は捨てる(編集のたびに新しいオブジェクトになるので)
    if (this.cache.size > 24) {
      const [oldKey, old] = this.cache.entries().next().value
      old.dispose()
      this.cache.delete(oldKey)
    }
    return b
  }

  /** 素材(看板の画像など)が入れ替わったら作り直させる */
  invalidate() {
    this.storeVersion++
  }

  /** カット頭から local 秒の 3D を width×height で描いた canvas(描けなければ null) */
  render(three, local, width, height, store) {
    if (!this.ensure()) return null
    const r = this.renderer
    if (this.canvas.width !== width || this.canvas.height !== height) r.setSize(width, height, false)
    const { scene } = this.built(three, store)
    applyCamera(this.camera, cameraPose(three, local), width / height)
    r.render(scene, this.camera)
    return this.canvas
  }
}

/** Blender などへ渡すため、物体ごとのワールド行列(three の座標系、行優先 4x4) */
export function objectMatrix(o) {
  const obj = new THREE.Object3D()
  applyTransform(obj, o)
  obj.updateMatrix()
  const e = obj.matrix.elements // 列優先
  return [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((c) => e[c * 4 + r]))
}
