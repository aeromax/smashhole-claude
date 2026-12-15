import { NodeIO } from '@gltf-transform/core';
import { expect, test } from 'vitest';
import { MapDefSchema } from '../../packages/shared/src/schemas.ts';
import { convert } from './import-map.ts';

// map-template.glb is the Blender export of map-template.blend (make-template.py), so this runs real exporter output.
test('Blender template converts to a valid map', async () => {
  const doc = await new NodeIO().read(new URL('map-template.glb', import.meta.url).pathname);
  const map = MapDefSchema.parse(convert(doc, 'template', { name: 'Kept', modes: ['free-roam', 'taxi'] }).map);
  expect(map.name).toBe('Kept');
  expect(map.modes).toEqual(['free-roam', 'taxi']);
  // Blender (16, 0), +Y arrow facing the middle -> same position and heading as Suburbia's ring spawns.
  expect(map.spawns).toHaveLength(8);
  expect(map.spawns[0]).toEqual({ position: [16, 1, 0], yaw: -1.57 });
  expect(map.spawns[2]).toEqual({ position: [0, 1, -16], yaw: 0 });
  // COLBOX_house: 12 x 8 x 6, turned 30 degrees, Blender y = -20 -> z = 20.
  expect(map.blocks).toEqual([{ center: [-25, 3, 20], half: [6, 3, 4], rot: [0, 0.52, 0], visible: false, color: '#888888', solid: true, friction: 0.8 }]);
  expect(map.props.filter((p) => p.type === 'fence')).toHaveLength(4);
  expect(map.props.find((p) => p.type === 'gasPump')).toMatchObject({ position: [20, 0, 20], group: 'gas', stage: 0 });
  expect(map.trimeshes).toHaveLength(2); // SOLID_ ground and ramp
  expect(map.hulls).toHaveLength(4); // COL_ edge walls
  expect(map.hazards).toEqual([
    { center: [30, 1, 0], half: [5, 1, 5], rot: [0, 0, 0], damage: 30, kill: false, cause: 'fire' },
    { center: [-30, 1, -20], half: [4, 1, 4], rot: [0, 0, 0], damage: 0, kill: true, cause: 'crash' },
  ]);
  expect(map.taxi?.pickups).toHaveLength(2);
});

test('unknown prop types are rejected', async () => {
  const doc = await new NodeIO().read(new URL('map-template.glb', import.meta.url).pathname);
  doc.getRoot().listNodes().find((n) => n.getName().startsWith('PROP.fence'))!.setName('PROP.fense.00');
  expect(() => convert(doc, 'template')).toThrow(/no prop type "fense"/);
});

test('cone props import', async () => {
  const doc = await new NodeIO().read(new URL('map-template.glb', import.meta.url).pathname);
  doc.getRoot().listNodes().find((n) => n.getName().startsWith('PROP.fence'))!.setName('PROP.cone.00');
  expect(convert(doc, 'template').map.props.filter((p) => p.type === 'cone')).toHaveLength(1);
});
