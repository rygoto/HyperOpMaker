/* Blender で実行する組み立てスクリプト(OP Maker の Blender 書き出しに同梱) */
export const BLENDER_SCRIPT = String.raw`# OP Maker -> Blender
# Blender 4.0+ (5.x にも対応するよう、API の違いは try で吸収しています)
# 同じフォルダの op_scene.json と assets/ を読み、次のシーンを作ります。
#   OP_Edit      … ビデオシーケンサー。曲 / 各カット(3D・差し替え・仮表示) / 2D レイヤー
#   3D_C01 など … カットごとの 3D 配置とカメラ(キーフレーム付き)
import bpy, bmesh, json, os, math
from mathutils import Matrix, Vector


def find_base_dir():
    cands = []
    try:
        cands.append(os.path.dirname(os.path.abspath(__file__)))
    except NameError:
        pass
    try:
        t = bpy.context.space_data.text
        if t and t.filepath:
            cands.append(os.path.dirname(bpy.path.abspath(t.filepath)))
    except Exception:
        pass
    for t in bpy.data.texts:
        if t.filepath and t.filepath.endswith('build_op_scene.py'):
            cands.append(os.path.dirname(bpy.path.abspath(t.filepath)))
    for d in cands:
        if os.path.exists(os.path.join(d, 'op_scene.json')):
            return d
    raise RuntimeError('op_scene.json が見つかりません。ZIP を展開したフォルダの build_op_scene.py を実行してください')


BASE = find_base_dir()
with open(os.path.join(BASE, 'op_scene.json'), encoding='utf-8') as fh:
    D = json.load(fh)

FPS = D['fps']
W, H = D['width'], D['height']
FRAME_END = D['frame_end']
C = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))  # three(Y上) -> Blender(Z上)
CI = C.inverted()
PREFS = bpy.context.preferences.edit
INTERP_DEFAULT = PREFS.keyframe_new_interpolation_type


def path(p):
    return os.path.join(BASE, *p.split('/'))


def v3(p):
    return Vector((p[0], -p[2], p[1]))


def hex_rgb(h, linear=True):
    h = h.lstrip('#')
    rgb = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    if linear:
        rgb = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb]
    return rgb


def keyed(obj, prop, frame, ease='inout', index=-1):
    PREFS.keyframe_new_interpolation_type = {'linear': 'LINEAR', 'hold': 'CONSTANT'}.get(ease, 'BEZIER')
    try:
        obj.keyframe_insert(data_path=prop, frame=frame, index=index)
    finally:
        PREFS.keyframe_new_interpolation_type = INTERP_DEFAULT


def setup_scene(scene):
    scene.render.resolution_x = W
    scene.render.resolution_y = H
    scene.render.resolution_percentage = 100
    scene.render.fps = FPS
    scene.render.fps_base = 1
    scene.frame_start = 1
    scene.frame_end = FRAME_END


def material(name, color=None, image=None):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get('Principled BSDF')
    if color and bsdf:
        bsdf.inputs['Base Color'].default_value = (*hex_rgb(color), 1)
        bsdf.inputs['Roughness'].default_value = 0.85
    if image and bsdf:
        tex = m.node_tree.nodes.new('ShaderNodeTexImage')
        tex.image = bpy.data.images.load(path(image), check_existing=True)
        m.node_tree.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
        m.node_tree.links.new(tex.outputs['Alpha'], bsdf.inputs['Alpha'])
        for attr, val in (('surface_render_method', 'DITHERED'), ('blend_method', 'HASHED')):
            try:
                setattr(m, attr, val)
            except Exception:
                pass
    return m


def primitive_mesh(o):
    bm = bmesh.new()
    t = o['type']
    if t == 'sphere':
        bmesh.ops.create_uvsphere(bm, u_segments=32, v_segments=16, radius=0.5)
    elif t == 'cylinder':
        bmesh.ops.create_cone(bm, cap_ends=True, segments=32, radius1=0.5, radius2=0.5, depth=1)
    elif t == 'cone':
        bmesh.ops.create_cone(bm, cap_ends=True, segments=32, radius1=0.5, radius2=0, depth=1)
    elif t in ('plane', 'billboard'):
        bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=0.5)
        if t == 'billboard':  # three の板は XY 面(正面 +Z) -> Blender では XZ 面(正面 -Y)
            bmesh.ops.rotate(bm, verts=bm.verts, cent=(0, 0, 0), matrix=Matrix.Rotation(math.radians(90), 3, 'X'))
        uv = bm.loops.layers.uv.verify()
        for f in bm.faces:
            for l in f.loops:
                co = l.vert.co
                l[uv].uv = (co.x + 0.5, (co.z if t == 'billboard' else co.y) + 0.5)
    elif t == 'landscape':
        res = o['res']
        n = res + 1
        hs = o['heights']
        verts = []
        for j in range(n):
            for i in range(n):
                # three のローカル (x, h, z) -> Blender (x, -z, h)
                verts.append(bm.verts.new((i / res - 0.5, -(j / res - 0.5), hs[j * n + i])))
        for j in range(res):
            for i in range(res):
                a = j * n + i
                bm.faces.new((verts[a], verts[a + n], verts[a + n + 1], verts[a + 1]))
    else:
        bmesh.ops.create_cube(bm, size=1)
    me = bpy.data.meshes.new(o['name'])
    bm.to_mesh(me)
    bm.free()
    if t in ('sphere', 'cylinder', 'cone'):
        for p in me.polygons:
            p.use_smooth = True
    return me


def build_3d(cut):
    t = cut['three']
    name = '3D_C%02d' % cut['number']
    sc = bpy.data.scenes.new(name)
    setup_scene(sc)
    world = bpy.data.worlds.new(name + '_World')
    world.use_nodes = True
    bg = world.node_tree.nodes.get('Background')
    if bg:
        bg.inputs['Color'].default_value = (*hex_rgb(t['sky']), 1)
        bg.inputs['Strength'].default_value = 1.0
    sc.world = world

    sun_data = bpy.data.lights.new(name + '_Sun', 'SUN')
    sun_data.energy = (t.get('sun') or {}).get('intensity', 2.2) * 1.5
    sun = bpy.data.objects.new(name + '_Sun', sun_data)
    d = (t.get('sun') or {}).get('dir', [0.5, 1, 0.3])
    sun.rotation_euler = (-v3(d)).to_track_quat('-Z', 'Y').to_euler()
    sc.collection.objects.link(sun)

    for o in t['objects']:
        ob = bpy.data.objects.new(o['name'], primitive_mesh(o))
        ob.matrix_world = C @ Matrix(o['matrix']) @ CI
        ob.data.materials.append(material(o['name'], None if o.get('image') else o['color'], o.get('image')))
        sc.collection.objects.link(ob)

    cam_data = bpy.data.cameras.new(name + '_Cam')
    cam_data.sensor_fit = 'VERTICAL'
    cam_data.sensor_height = 24
    cam_data.clip_end = 2000
    cam = bpy.data.objects.new(name + '_Cam', cam_data)
    target = bpy.data.objects.new(name + '_CamTarget', None)
    target.empty_display_size = 0.3
    sc.collection.objects.link(cam)
    sc.collection.objects.link(target)
    con = cam.constraints.new('TRACK_TO')
    con.target = target
    con.track_axis = 'TRACK_NEGATIVE_Z'
    con.up_axis = 'UP_Y'
    sc.camera = cam

    def lens(fov):
        return 12 / math.tan(math.radians(fov) / 2)

    keys = t['camera']['keys'] or [dict(t['camera']['base'], frame=cut['start'], ease='linear')]
    for k in keys:
        cam.location = v3(k['pos'])
        target.location = v3(k['target'])
        cam_data.lens = lens(k['fov'])
        if len(keys) > 1:
            keyed(cam, 'location', k['frame'], k['ease'])
            keyed(target, 'location', k['frame'], k['ease'])
            keyed(cam_data, 'lens', k['frame'], k['ease'])
    m = sc.timeline_markers.new('C%02d' % cut['number'], frame=cut['start'])
    m.camera = cam
    return sc, cam


def strips_of(se):
    s = getattr(se, 'strips', None)
    return s if s is not None else se.sequences


def set_range(strip, start, end):
    for a, b in (('frame_final_start', 'frame_final_end'), ('left_handle', 'right_handle')):
        try:
            setattr(strip, a, start)
            setattr(strip, b, end)
            return
        except Exception:
            continue


def new_effect(strips, name, kind, channel, start, end):
    try:
        return strips.new_effect(name=name, type=kind, channel=channel, frame_start=start, frame_end=end)
    except TypeError:
        return strips.new_effect(name=name, type=kind, channel=channel, frame_start=start, length=end - start)


BLEND = {'multiply': 'MULTIPLY', 'screen': 'SCREEN', 'lighter': 'ADD', 'overlay': 'OVERLAY', 'darken': 'DARKEN', 'lighten': 'LIGHTEN'}


def build_edit():
    sc = bpy.data.scenes.new('OP_Edit')
    setup_scene(sc)
    se = sc.sequence_editor_create()
    strips = strips_of(se)

    if D.get('music'):
        snd = strips.new_sound('Music', path(D['music']['path']), 1, 1)
        snd.volume = D['music'].get('volume', 1)
        set_range(snd, 1, FRAME_END + 1)

    for cut in D['cuts']:
        tag = 'C%02d' % cut['number']
        s, e = cut['start'], cut['end']
        sc.timeline_markers.new(tag + ((' ' + cut['label']) if cut['label'] else ''), frame=s)
        base = None
        if cut.get('replace'):
            r = cut['replace']
            if r['kind'] == 'video':
                base = strips.new_movie(tag + '_movie', path(r['path']), 2, s - r['offset_frames'], fit_method='FILL')
            else:
                base = strips.new_image(tag + '_image', path(r['path']), 2, s, fit_method='FILL')
        elif cut.get('three'):
            sc3d, cam = build_3d(cut)
            base = strips.new_scene(tag + '_3D', sc3d, 2, 1)
            base.scene_camera = cam
        else:
            base = new_effect(strips, tag + '_color', 'COLOR', 2, s, e)
            base.color = hex_rgb('#202126', False)
            try:
                txt = new_effect(strips, tag + '_text', 'TEXT', 3, s, e)
                txt.text = tag + ((' ' + cut['label']) if cut['label'] else '')
                txt.font_size = H * 0.12
                txt.location = (0.5, 0.5)
                txt.align_x = 'CENTER'
                txt.align_y = 'CENTER'
            except Exception:
                pass
        if base is not None:
            set_range(base, s, e)

        for i, l in enumerate(cut['layers']):
            ch = 4 + i
            # start_frames: カットの頭から何コマで出すか / show_frames: 出してから何コマで消すか(None はカットの終わりまで)
            # offset_frames: 素材の何コマ目から使うか
            sf = s + l.get('start_frames', 0)
            a, b = max(s, sf), e
            if l.get('show_frames') is not None:
                b = min(e, sf + l['show_frames'])
            if l['kind'] == 'video':
                if l.get('after') == 'hide' and l.get('media_frames', 0) > 0:
                    b = min(b, sf + l['media_frames'] - l.get('offset_frames', 0))
                if b <= a:
                    continue
                st = strips.new_movie(tag + '_' + l['name'], path(l['path']), ch, sf - l.get('offset_frames', 0), fit_method='ORIGINAL')
                set_range(st, a, b)
            else:
                if b <= a:
                    continue
                st = strips.new_image(tag + '_' + l['name'], path(l['path']), ch, a, fit_method='ORIGINAL')
                set_range(st, a, b)
            st.blend_type = BLEND.get(l.get('blend'), 'ALPHA_OVER')
            st.mute = not l['visible']
            many = len(l['keys']) > 1
            for k in l['keys']:
                tr = st.transform
                tr.offset_x = k['x']
                tr.offset_y = -k['y']
                tr.scale_x = tr.scale_y = k['scale']
                tr.rotation = -math.radians(k['rot'])
                st.blend_alpha = k['opacity']
                if many:
                    for p in ('offset_x', 'offset_y', 'scale_x', 'scale_y', 'rotation'):
                        keyed(tr, p, k['frame'], k['ease'])
                    keyed(st, 'blend_alpha', k['frame'], k['ease'])
    return sc


edit = build_edit()
if bpy.context.window:
    bpy.context.window.scene = edit
print('OP Maker: %d カットを組み立てました' % len(D['cuts']))
`
