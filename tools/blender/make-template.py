# Builds tools/blender/map-template.blend: a tiny map showing every naming convention in docs/MAPS.md.
# Run: /Applications/Blender.app/Contents/MacOS/Blender -b -P tools/blender/make-template.py -- $PWD/tools/blender/map-template.blend $PWD/tools/blender/map-template.glb
import bpy, math, sys
args = sys.argv[sys.argv.index('--') + 1:]
bpy.ops.wm.read_factory_settings(use_empty=True)

def mat(name, rgb):
    m = bpy.data.materials.new(name); m.diffuse_color = (*rgb, 1)
    m.use_nodes = True; m.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (*rgb, 1)
    return m

def box(name, loc, size, rot_z=0, material=None):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=(0, 0, rot_z))
    o = bpy.context.object; o.name = name; o.scale = size  # left unapplied: the importer reads rotation and scale
    if material: o.data.materials.append(material)
    return o

def empty(name, loc, rot_z=0, shape='SINGLE_ARROW'):
    o = bpy.data.objects.new(name, None); o.location = loc; o.rotation_euler = (0, 0, rot_z)
    o.empty_display_type = shape; o.empty_display_size = 2; bpy.context.collection.objects.link(o)
    return o

# Ground: SOLID_ = drawn AND driven on.
bpy.ops.mesh.primitive_plane_add(size=120); g = bpy.context.object; g.name = 'SOLID_ground'; g.data.materials.append(mat('grass', (0.25, 0.4, 0.15)))
# A ramp: SOLID_ so it collides exactly as drawn.
bpy.ops.mesh.primitive_cube_add(location=(0, 30, 0)); r = bpy.context.object; r.name = 'SOLID_ramp'
r.scale = (4, 6, 1); bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
for v in r.data.vertices:
    v.co.z = 0 if v.co.y < 0 else (3 if v.co.z > 0 else 0)
r.data.materials.append(mat('wood', (0.5, 0.35, 0.2)))
# A detailed building (just drawn) with a cheap invisible box collider around it.
box('house', (-25, -20, 3), (12, 8, 6), math.radians(30), mat('brick', (0.55, 0.25, 0.2)))
box('COLBOX_house', (-25, -20, 3), (12, 8, 6), math.radians(30))
# Invisible wall around the edge: COL_ = convex hull collider, never drawn. (COLMESH_ = exact triangle collider.)
for i, (x, y, w, d) in enumerate([(0, 60, 120, 1), (0, -60, 120, 1), (60, 0, 1, 120), (-60, 0, 1, 120)]):
    box(f'COL_edge.{i:03}', (x, y, 2), (w, d, 4))
# Hazards: an invisible box. Custom property "damage" = engine damage per second, or "kill" = wreck on entry.
bpy.ops.mesh.primitive_plane_add(size=10, location=(30, 0, 0.02)); lava = bpy.context.object; lava.name = 'lava'; lava.data.materials.append(mat('lava', (1, 0.25, 0)))
h = box('HAZARD_lava', (30, 0, 1), (10, 10, 2)); h['damage'] = 30; h['cause'] = 'fire'
box('spikes', (-30, 20, 0.5), (6, 6, 1), material=mat('spikes', (0.6, 0.1, 0.1)))
h = box('HAZARD_spikes', (-30, 20, 1), (8, 8, 2)); h['kill'] = True
# 8 spawns in a ring, each facing the middle: a car faces the empty's +Y (the green arrow).
for i in range(8):
    a = i / 8 * math.tau; x, y = math.cos(a) * 16, math.sin(a) * 16
    empty(f'SPAWN.{i:02}', (x, y, 0), math.atan2(x, -y), 'ARROWS')
# Breakable props from content/config/props.json, by name. Custom properties become "group" / "stage".
for i, x in enumerate((-6, -2, 2, 6)):
    empty(f'PROP.fence.{i:02}', (x, -35, 0))
p = empty('PROP.gasPump.00', (20, -20, 0)); p['group'] = 'gas'; p['stage'] = 0
empty('CENTER', (0, 0, 0), shape='SPHERE')
empty('TAXI_PICKUP.00', (30, 30, 0), shape='CIRCLE'); empty('TAXI_PICKUP.01', (-30, 30, 0), shape='CIRCLE')
empty('TAXI_DROPOFF.00', (30, -40, 0), shape='CUBE'); empty('TAXI_DROPOFF.01', (-40, 40, 0), shape='CUBE')

bpy.ops.wm.save_as_mainfile(filepath=args[0])
if len(args) > 1:
    bpy.ops.export_scene.gltf(filepath=args[1], export_format='GLB', export_extras=True, export_apply=True)
