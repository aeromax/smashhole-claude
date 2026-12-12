import * as THREE from 'three';

type Random = () => number;
type Artwork = {
  name: string;
  caption: string;
  ground: string;
  ink: string;
  accent: string;
  mark: 'checks' | 'bars' | 'wheel' | 'hazard' | 'plain';
};

const artwork = {
  fair: { name: 'THE PIT', caption: 'COUNTY FAIR MOTOR CLUB  •  EST. 1978', ground: '#252725', ink: '#eeead9', accent: '#d77948', mark: 'checks' },
  rebar: { name: 'REBAR', caption: 'RECOVERY & TOWING', ground: '#502d26', ink: '#f0dfc2', accent: '#dca14e', mark: 'wheel' },
  ridge: { name: 'RIDGE', caption: 'FARM & FLEET SUPPLY', ground: '#38473d', ink: '#ede5c6', accent: '#bdab65', mark: 'bars' },
  cinder: { name: 'CINDER', caption: 'MOTOR OIL  /  SINCE 1963', ground: '#cbab61', ink: '#252a26', accent: '#714633', mark: 'bars' },
  caldwell: { name: 'CALDWELL', caption: 'AUTO SALVAGE  •  WE BUY WRECKS', ground: '#dbd2b6', ink: '#2f4e53', accent: '#a74d37', mark: 'checks' },
  clover: { name: 'CLOVER', caption: 'COUNTY HARDWARE', ground: '#2f4e55', ink: '#e0dfcb', accent: '#bfb98c', mark: 'wheel' },
  race: { name: 'RACE CONTROL', caption: 'THE PIT  /  COUNTY FAIR MOTOR CLUB', ground: '#292e2c', ink: '#d8dace', accent: '#d9a557', mark: 'plain' },
  service: { name: 'PIT SERVICE', caption: 'TRACK STAFF ONLY', ground: '#cdc3a5', ink: '#3f3d34', accent: '#984d36', mark: 'bars' },
  warning: { name: 'KEEP BACK', caption: 'LIVE TRACK  /  AUTHORIZED CREW ONLY', ground: '#af8b4d', ink: '#262823', accent: '#35352a', mark: 'hazard' },
  marshal: { name: 'MARSHAL', caption: 'POST 02  /  KEEP CLEAR', ground: '#4c332b', ink: '#ddcfb1', accent: '#d4a15d', mark: 'plain' },
  turn1: { name: 'TURN 01', caption: 'THE PIT  •  EAST END', ground: '#ded6bd', ink: '#403c33', accent: '#a15842', mark: 'plain' },
  turn2: { name: 'TURN 02', caption: 'THE PIT  •  WEST END', ground: '#ded6bd', ink: '#403c33', accent: '#a15842', mark: 'plain' },
  standA: { name: 'GRANDSTAND A', caption: 'MAIN STRAIGHT  /  COUNTY FAIR MOTOR CLUB', ground: '#323934', ink: '#e6dfc8', accent: '#c89654', mark: 'checks' },
  standB: { name: 'GRANDSTAND B', caption: 'BACK STRAIGHT  /  GENERAL ADMISSION', ground: '#323934', ink: '#e6dfc8', accent: '#c89654', mark: 'checks' },
} satisfies Record<string, Artwork>;

export type Sign = {
  art: keyof typeof artwork;
  x: number;
  y: number;
  z: number;
  width: number;
  height: number;
  yaw: number;
};

const tileWidth = 512;
const tileHeight = 256;
const columns = 4;
const rows = 4;

function paintSign(ctx: CanvasRenderingContext2D, art: Artwork, random: Random) {
  const { ground, ink, accent, name, caption, mark } = art;
  const w = tileWidth, h = tileHeight;
  ctx.fillStyle = ground;
  ctx.fillRect(0, 0, w, h);
  const shade = ctx.createLinearGradient(0, 0, w, h);
  shade.addColorStop(0, 'rgba(255, 248, 222, 0.12)');
  shade.addColorStop(0.49, 'rgba(255, 248, 222, 0.00)');
  shade.addColorStop(1, 'rgba(22, 22, 15, 0.22)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = ink;
  ctx.lineWidth = 3;
  ctx.strokeRect(13, 13, w - 26, h - 26);
  ctx.lineWidth = 1;
  ctx.strokeStyle = accent;
  ctx.strokeRect(19, 19, w - 38, h - 38);
  ctx.fillStyle = accent;
  ctx.fillRect(34, 172, w - 68, 3);

  if (mark === 'checks' || mark === 'hazard') {
    for (let i = 0; i < 7; i++) {
      const x = 38 + i * 15;
      if (mark === 'checks') {
        ctx.fillRect(x, 40 + (i % 2) * 13, 15, 13);
        ctx.fillRect(w - x - 15, 53 - (i % 2) * 13, 15, 13);
      } else {
        ctx.beginPath();
        ctx.moveTo(x, 39);
        ctx.lineTo(x + 8, 39);
        ctx.lineTo(x + 23, 65);
        ctx.lineTo(x + 15, 65);
        ctx.closePath();
        ctx.fill();
      }
    }
  } else if (mark === 'wheel') {
    ctx.strokeStyle = accent;
    ctx.lineWidth = 4;
    for (const x of [70, 442]) {
      ctx.beginPath();
      ctx.arc(x, 52, 18, 0, Math.PI * 2);
      ctx.moveTo(x + 6, 52);
      ctx.arc(x, 52, 6, 0, Math.PI * 2);
      ctx.stroke();
      for (let spoke = 0; spoke < 6; spoke++) {
        const a = spoke * Math.PI / 3;
        ctx.beginPath();
        ctx.moveTo(x + Math.cos(a) * 7, 52 + Math.sin(a) * 7);
        ctx.lineTo(x + Math.cos(a) * 17, 52 + Math.sin(a) * 17);
        ctx.stroke();
      }
    }
  } else {
    ctx.fillRect(35, 48, 94, 3);
    ctx.fillRect(383, 48, 94, 3);
    ctx.fillRect(35, 56, 73, 2);
    ctx.fillRect(404, 56, 73, 2);
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 16px Arial, sans-serif';
  ctx.fillText('S M A S H H O L E', w / 2, 53, 188);
  ctx.font = `italic 900 ${name.length > 10 ? 76 : 108}px "Arial Black", Impact, Arial, sans-serif`;
  ctx.fillStyle = ink;
  ctx.fillText(name, w / 2 - 6, 129, w - 64);
  ctx.font = 'bold 24px Arial, sans-serif';
  ctx.fillText(caption, w / 2, 201, w - 68);
  ctx.fillStyle = '#393832';
  for (const x of [24, w - 24]) {
    for (const y of [24, h - 24]) {
      ctx.beginPath();
      ctx.arc(x, y, 4.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Layered scratches, missing enamel and runoff from the top edge.
  for (let i = 0; i < 2700; i++) {
    const x = random() * w, y = random() * h;
    const edge = Math.min(x, w - x, y, h - y);
    ctx.globalAlpha = edge < 18 ? 0.2 + random() * 0.36 : 0.03 + random() * 0.2;
    ctx.fillStyle = i % 4 ? ground : '#3c3328';
    ctx.fillRect(x, y, 0.5 + random() ** 4 * 9, 0.5 + random() ** 6 * 7);
  }
  for (let i = 0; i < 32; i++) {
    const x = random() * w, width = 0.3 + random() * 2.6, length = 10 + random() ** 3 * 110;
    const drip = ctx.createLinearGradient(0, 0, 0, length);
    drip.addColorStop(0, 'rgba(66, 42, 23, 0.25)');
    drip.addColorStop(1, 'rgba(66, 42, 23, 0)');
    ctx.fillStyle = drip;
    ctx.globalAlpha = 1;
    ctx.fillRect(x, 0, width, length);
  }
}

export function signPanels(signs: Sign[], random: Random) {
  const atlas = Object.assign(document.createElement('canvas'), { width: columns * tileWidth, height: rows * tileHeight });
  const ctx = atlas.getContext('2d')!;
  const entries = Object.entries(artwork);
  entries.forEach(([, art], i) => {
    ctx.save();
    ctx.translate(i % columns * tileWidth, Math.floor(i / columns) * tileHeight);
    paintSign(ctx, art, random);
    ctx.restore();
  });
  const map = new THREE.CanvasTexture(atlas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  const positions: number[] = [];
  const uv: number[] = [];
  const indices: number[] = [];
  signs.forEach(({ art, x, y, z, width, height, yaw }, i) => {
    const tile = entries.findIndex(([key]) => key === art);
    const left = (tile % columns * tileWidth + 1) / atlas.width;
    const right = ((tile % columns + 1) * tileWidth - 1) / atlas.width;
    const top = 1 - (Math.floor(tile / columns) * tileHeight + 1) / atlas.height;
    const bottom = 1 - ((Math.floor(tile / columns) + 1) * tileHeight - 1) / atlas.height;
    const dx = width / 2 * Math.cos(yaw);
    const dz = -width / 2 * Math.sin(yaw);
    positions.push(x - dx, y - height / 2, z - dz, x + dx, y - height / 2, z + dz,
      x + dx, y + height / 2, z + dz, x - dx, y + height / 2, z - dz);
    uv.push(left, bottom, right, bottom, right, top, left, top);
    const a = i * 4;
    indices.push(a, a + 1, a + 2, a, a + 2, a + 3);
  });
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    .setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)).setIndex(indices);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ map, roughness: 0.91 }));
  mesh.receiveShadow = true;
  return mesh;
}

export function wireTexture() {
  const canvas = Object.assign(document.createElement('canvas'), { width: 512, height: 256 });
  const ctx = canvas.getContext('2d')!;
  const pitch = 32, slope = 1;
  for (const direction of [-1, 1]) {
    for (let x = -canvas.height; x <= canvas.width + canvas.height; x += pitch) {
      ctx.beginPath();
      ctx.moveTo(x, -1);
      ctx.lineTo(x + direction * canvas.height * slope, canvas.height + 1);
      ctx.strokeStyle = 'rgba(87, 84, 73, 0.95)';
      ctx.lineWidth = 2.9;
      ctx.stroke();
      ctx.translate(0.9, 0);
      ctx.strokeStyle = 'rgba(172, 168, 150, 0.75)';
      ctx.lineWidth = 0.9;
      ctx.stroke();
      ctx.translate(-0.9, 0);
    }
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.anisotropy = 8;
  return map;
}

export function flagTexture() {
  const canvas = Object.assign(document.createElement('canvas'), { width: 256, height: 128 });
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#f3eee0';
  ctx.fillRect(0, 0, 256, 128);
  ctx.fillStyle = '#d5cbaf';
  ctx.fillRect(0, 0, 13, 128);
  ctx.fillStyle = '#44433e';
  for (let x = 0; x < 4; x++) {
    for (let y = 0; y < 4; y++) {
      if ((x + y) % 2 === 0) ctx.fillRect(13 + x * 32, y * 32, 32, 32);
    }
  }
  ctx.fillRect(158, 21, 83, 3);
  ctx.fillRect(158, 100, 83, 3);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#302f2a';
  ctx.font = '900 29px Arial, sans-serif';
  ctx.fillText('THE', 200, 53);
  ctx.fillText('PIT', 200, 86);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
}
