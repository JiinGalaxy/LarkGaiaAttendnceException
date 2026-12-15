// Positions, radii and rotations are in the 1672 × 941 bridge artwork, not
// screen pixels. Each cloud patch follows its parent through scale and pan.
const layers = [
  // x, y, rx, ry, angle, wind, opacity, sunlight, seed offset, zonal current
  [944, 311, 184, 38, -.302, 31, .42, 1.14, 525, true],
  [1097, 380, 244, 26, -.29, -22, .35, .81, 51, true],
  [1211, 265, 189, 81, -.265, 60, .91, .89, 12],
  [1234, 148, 47, 22, -.234, -78, .68, .61, 140],
  [1131, 451, 65, 30, -.31, -69, .71, .56, 259],
  [838, 423, 42, 22, -.411, 84, .55, 1.18, 395],
  [1115, 79, 70, 24, -.355, 53, .47, 1.19, 99],
];

function smooth(value) {
  const x = Math.min(1, Math.max(0, value));
  return x * x * (3 - 2 * x);
}

// A repeatable, tileable density field. The power-of-two dimensions let the
// sampler wrap across the seam at each full turn of a vortex.
function createCloudField() {
  const field = new Float32Array(1024 * 256);
  let seed = 792058;
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
  }
  for (let octave = 0; octave < 7; octave++) {
    const cols = 6 << octave;
    const rows = 5 << octave;
    const amplitude = .56 * .6 ** octave;
    const grid = Float32Array.from({ length: cols * rows }, random);
    for (let y = 0; y < 256; y++) {
      const v = y * rows / 256;
      const y0 = Math.floor(v);
      const wy = smooth(v - y0);
      const a = y0 * cols;
      const b = (y0 + 1) % rows * cols;
      for (let x = 0; x < 1024; x++) {
        const u = x * cols / 1024;
        const x0 = Math.floor(u);
        const x1 = (x0 + 1) % cols;
        const wx = smooth(u - x0);
        const top = grid[a + x0] * (1 - wx) + grid[a + x1] * wx;
        const bottom = grid[b + x0] * (1 - wx) + grid[b + x1] * wx;
        field[y * 1024 + x] += (top + (bottom - top) * wy) * amplitude;
      }
    }
  }
  return field;
}

function sample(field, u, v) {
  const x = Math.floor(u), y = Math.floor(v);
  const dx = u - x, dy = v - y;
  const left = x & 1023, right = (x + 1) & 1023;
  const a = (y & 255) << 10, b = ((y + 1) & 255) << 10;
  const top = field[a + left] * (1 - dx) + field[a + right] * dx;
  const bottom = field[b + left] * (1 - dx) + field[b + right] * dx;
  return top + dy * (bottom - top);
}

function createLayer(doc, field, [cx, cy, rx, ry, tilt, wind, opacity, light, offset, jet]) {
  const co = Math.cos(tilt), si = Math.sin(tilt);
  const w = Math.ceil(Math.abs(co * rx) + Math.abs(si * ry)) + 2;
  const h = Math.ceil(Math.abs(si * rx) + Math.abs(co * ry)) + 2;
  const canvas = doc.createElement('canvas');
  canvas.width = 2 * w;
  canvas.height = 2 * h;
  const ctx = canvas.getContext?.('2d');
  if (!ctx) return null;
  Object.assign(canvas.style, {
    left: (cx - w) * 100 / 1672 + '%',
    top: (cy - h) * 100 / 941 + '%',
    width: canvas.width * 100 / 1672 + '%',
    height: canvas.height * 100 / 941 + '%',
  });
  const stride = canvas.width;
  const frame = ctx.createImageData(stride, canvas.height);
  const out = frame.data;
  const size = stride * canvas.height;
  const indices = new Int32Array(size);
  const elevation = new Float32Array(size), radius = new Float32Array(size);
  const along = new Float32Array(size), across = new Float32Array(size);
  const mask = new Float32Array(size), wall = new Float32Array(size);
  let count = 0;
  // Project the curved cloud layer once. Only visit the visible pixels per frame.
  for (let y = 1; y < canvas.height - 1; y++) {
    for (let x = 1; x < stride - 1; x++) {
      const u = (co * (x - w) + si * (y - h)) / rx;
      const v = (co * (y - h) - si * (x - w)) / ry + (jet ? -.31 : .085) * u * u;
      const r = Math.hypot(u, v);
      if (r >= 1) continue;
      const i = y * stride + x;
      indices[count++] = i;
      radius[i] = r;
      mask[i] = smooth((1 - r) / (jet ? .52 : .43)) * opacity;
      if (jet) {
        along[i] = offset + u * 370 + v * 36;
        across[i] = 106 * v + 13 * Math.sin(11 * u + offset);
        wall[i] = 1 - v * v;
      } else {
        along[i] = offset + Math.atan2(v, u) * 1024 / (2 * Math.PI) - 490 * Math.log(1 + 2.6 * r);
        across[i] = 153 * r + offset * .3;
        wall[i] = Math.exp(-Math.pow((r - .26) / .135, 2));
      }
    }
  }

  function draw(seconds) {
    const phase = seconds * wind;
    const shear = Math.sin(seconds * .59 + offset) * 23;
    for (let k = 0; k < count; k++) {
      const i = indices[k], r = radius[i];
      const u = along[i] - phase + shear * r;
      const v = across[i];
      const billow = sample(field, u + 389 + phase * .23, v * .75 + 73);
      const cloud = sample(field, u + billow * 41, v + billow * 21);
      const crest = sample(field, u * 2 + phase * .12 + cloud * 26, v * 2.8 + cloud * 16 + offset);
      const swirl = sample(field, u - 311 - phase * .26, v * 1.65 + cloud * 11);
      const wisps = sample(field, u * 3 + phase * .19 + crest * 25, v * 4.8 + swirl * 21 + cloud * 11);
      const body = .5 * cloud + .24 * swirl + .23 * crest + .12 * wisps;
      elevation[i] = jet ? body + .1 * wall[i] :
        (.96 * body + .12 * wall[i] + .042) * smooth(r / .16) - .29 * (1 - smooth(r / .145));
    }
    // The light stays above and to the left as cloud crests turn beneath it.
    for (let k = 0; k < count; k++) {
      const i = indices[k], j = i * 4;
      const z = elevation[i];
      const slope = (elevation[i + 1] - elevation[i - 1]) * .4 +
        (elevation[i + stride] - elevation[i - stride]) * .6;
      const intensity = .415 + z * 1.1 + Math.min(.22, Math.max(-.22, slope * .81));
      const shade = intensity > .82 ? .82 + .22 * (intensity - .82) : Math.max(0, intensity);
      const sun = light * shade;
      out[j] = 17 + 171 * sun;
      out[j + 1] = 43 + 165 * sun;
      out[j + 2] = 76 + 155 * sun;
      out[j + 3] = 255 * mask[i] * (jet ? .34 + .66 * smooth(.47 + z * 1.6) : .85 + .15 * shade);
    }
    ctx.putImageData(frame, 0, 0);
  }
  return { canvas, draw };
}

const staticScene = { setPlaying() {}, destroy() {} };

// Start on a still frame so the saved motion preference can be applied first.
export function createBridgeWeather(container) {
  const doc = container?.ownerDocument;
  const win = doc?.defaultView;
  if (!win?.requestAnimationFrame || !win.cancelAnimationFrame || !container.append) return staticScene;

  const patches = [];
  try {
    const field = createCloudField();
    for (const layer of layers) {
      const patch = createLayer(doc, field, layer);
      if (!patch) return staticScene;
      patch.draw(0);
      patches.push(patch);
    }
  } catch {
    // Graphics initialization must never block login or attendance controls.
    return staticScene;
  }
  for (const patch of patches) container.append(patch.canvas);

  let playing = false, visible = true, destroyed = false;
  let seconds = 0, lastTime = null, request = null;
  function advance(now) {
    request = null;
    if (destroyed || !container.isConnected) return;
    if (lastTime === null) lastTime = now;
    const dt = now - lastTime;
    if (dt >= 1000 / 30 - 1) {
      seconds += Math.min(dt, 100) / 1000;
      lastTime = now;
      for (const patch of patches) patch.draw(seconds);
    }
    sync();
  }

  function sync() {
    if (playing && visible && !doc.hidden && !destroyed) {
      if (request === null) request = win.requestAnimationFrame(advance);
    } else {
      if (request !== null) win.cancelAnimationFrame(request);
      request = lastTime = null;
    }
  }

  const observer = win.IntersectionObserver && new win.IntersectionObserver(entries => {
    visible = entries.at(-1).isIntersecting;
    sync();
  });
  observer?.observe(container);
  doc.addEventListener('visibilitychange', sync);
  return {
    setPlaying(value) {
      playing = value;
      sync();
    },
    destroy() {
      destroyed = true;
      sync();
      observer?.disconnect();
      doc.removeEventListener('visibilitychange', sync);
      for (const patch of patches) patch.canvas.remove();
      patches.length = 0;
    },
  };
}
