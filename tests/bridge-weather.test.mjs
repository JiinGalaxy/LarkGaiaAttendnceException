import assert from 'node:assert/strict';
import test from 'node:test';
import { createBridgeWeather } from '../bridge-weather.mjs';

// Provide the browser boundaries only. All cloud geometry and RGBA values come
// from the same renderer used in the extension.
function scene() {
  const doc = new EventTarget();
  const frames = new Map();
  const canvases = new Set();
  let nextFrame = 0;
  let notify;
  doc.defaultView = {
    requestAnimationFrame(callback) { frames.set(++nextFrame, callback); return nextFrame; },
    cancelAnimationFrame(id) { frames.delete(id); },
    IntersectionObserver: class {
      constructor(callback) { notify = callback; }
      observe() {}
      disconnect() { notify = undefined; }
    },
  };
  doc.createElement = () => ({
    style: {},
    remove() { canvases.delete(this); },
    getContext() {
      return {
        createImageData: (width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
        putImageData: frame => { this.pixels = Buffer.from(frame.data); },
      };
    },
  });
  const container = { ownerDocument: doc, isConnected: true, append: canvas => canvases.add(canvas) };
  return {
    doc, container, frames, canvases,
    visible(value) { notify?.([{ isIntersecting: value }]); },
    hide(value) { doc.hidden = value; doc.dispatchEvent(new Event('visibilitychange')); },
    tick(time) {
      const callbacks = [...frames.values()];
      frames.clear();
      for (const callback of callbacks) callback(time);
    },
  };
}

test('storms and jet streams move independently without painting over the spacecraft', () => {
  const sky = scene();
  const weather = createBridgeWeather(sky.container);
  const before = [...sky.canvases].map(canvas => canvas.pixels);
  assert.equal(before.length, 7, 'five vortices and two cloud bands');
  assert.equal(sky.frames.size, 0, 'static until the workbench enables motion');
  weather.setPlaying(true);
  weather.setPlaying(true);
  assert.equal(sky.frames.size, 1);
  sky.tick(0);
  sky.tick(50);
  for (const [index, canvas] of [...sky.canvases].entries()) {
    const { pixels, width, height, style } = canvas;
    assert.ok(!pixels.equals(before[index]), 'layer ' + index + ' should evolve');
    const top = parseFloat(style.top) * 9.41;
    const left = parseFloat(style.left) * 16.72;
    let visible = 0;
    for (let i = 0; i < width * height; i++) {
      if (!pixels[4 * i + 3]) continue;
      visible++;
      const x = left + i % width;
      const y = top + Math.floor(i / width);
      assert.ok(y < 480 || x < 840 || x > 1020, 'no clouds on the bridge antenna');
    }
    assert.ok(visible > 0);
  }
  weather.destroy();
});

test('pausing cancels animation, resume preserves the cloud pattern, and destroy is final', () => {
  const sky = scene();
  const weather = createBridgeWeather(sky.container);
  weather.setPlaying(true);
  sky.tick(5);
  sky.tick(55);
  weather.setPlaying(false);
  assert.equal(sky.frames.size, 0);
  const layer = [...sky.canvases][0];
  const paused = layer.pixels;
  weather.setPlaying(true);
  sky.tick(60000);
  assert.ok(paused.equals(layer.pixels), 'no time jump after resume');
  sky.tick(60050);
  assert.ok(!paused.equals(layer.pixels));
  weather.destroy();
  weather.destroy();
  weather.setPlaying(true);
  sky.hide(false);
  sky.visible(true);
  assert.equal(sky.frames.size, 0);
  assert.equal(sky.canvases.size, 0);
});

test('offscreen scenes and hidden documents both suspend animation without overriding a manual pause', () => {
  const sky = scene();
  const weather = createBridgeWeather(sky.container);
  weather.setPlaying(true);
  sky.visible(false);
  assert.equal(sky.frames.size, 0);
  sky.hide(true);
  sky.visible(true);
  assert.equal(sky.frames.size, 0);
  sky.hide(false);
  assert.equal(sky.frames.size, 1);
  sky.hide(true);
  assert.equal(sky.frames.size, 0);
  weather.setPlaying(false);
  sky.hide(false);
  assert.equal(sky.frames.size, 0);
  weather.destroy();
});

test('missing canvas support leaves the static scene usable', () => {
  const sky = scene();
  sky.doc.createElement = () => ({ getContext: () => null });
  for (const container of [null, {}, sky.container]) {
    const weather = createBridgeWeather(container);
    weather.setPlaying(true);
    weather.destroy();
  }
  assert.equal(sky.canvases.size, 0);
  assert.equal(sky.frames.size, 0);
});

test('a canvas initialization failure keeps the static background and no partial storm layers', () => {
  const sky = scene();
  const canvas = sky.doc.createElement;
  let count = 0;
  sky.doc.createElement = name => ++count === 2
    ? { getContext() { throw new Error('Canvas unavailable'); } }
    : canvas(name);
  const weather = createBridgeWeather(sky.container);
  weather.setPlaying(true);
  assert.equal(sky.canvases.size, 0);
  assert.equal(sky.frames.size, 0);
  weather.destroy();
});
