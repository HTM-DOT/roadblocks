// Accessory lab: paste into the browser JS tool on the Vite dev server page. Read by the accessory-lab skill.
const M = await import('/src/engine/math.ts');
const { WebGL2FallbackRenderer } = await import('/src/engine/rendererWebGL2.ts');
const { RenderBatches } = await import('/src/engine/instanceBuilder.ts');
const P = await import('/src/engine/physics.ts');
const { BRICK_COLOR } = await import('/src/engine/colors.ts');
const { HAT_DEFS } = await import('/src/engine/avatar.ts');
const T = await import('/src/engine/thumbnails.ts');
const cv = document.createElement('canvas'); cv.width = 200; cv.height = 200;
const r = WebGL2FallbackRenderer.create(cv, true);
const world = new P.WorldState(); const b = new RenderBatches();
const pm = new Float32Array(16), vm = new Float32Array(16), vp = new Float32Array(16), ivp = new Float32Array(16), lv = new Float32Array(16), lp = new Float32Array(16), lvp = new Float32Array(16);
const avatar = (hat) => ({ head: 0, torso: 3, leftArm: 0, rightArm: 0, leftLeg: 11, rightLeg: 11, face: 0, hat, tshirt: 0 });
window.__shot = (hat, ang, t = 1.0, dist = 5.8, ty = 5.3, up = 0.35) => {
  world.resetPools(); world.pConnected.fill(0); world.pAlive.fill(0); world.mode = P.MODE_HUB; world.simTime = t;
  world.addBrick(0, -0.5, 0, 10, 1, 10, ...BRICK_COLOR.LIGHT_STONE_GREY, P.MAT_STUDDED, P.BF_SOLID);
  world.pConnected[0] = 1; world.pAlive[0] = 1; world.pPosX[0] = 0; world.pPosY[0] = 0.08; world.pPosZ[0] = 0; world.pYaw[0] = 0;
  world.pGrounded[0] = 1; world.pClimbing[0] = 0; world.pSquashY[0] = 1; world.pHitFlash[0] = 0; world.pToolSlot[0] = 0; world.pVelX[0] = 0; world.pVelZ[0] = 0; world.pAnimPhase[0] = 0;
  world.setPlayerAvatar(0, avatar(hat)); world.setPlayerCustomTShirt(0, null);
  const eye = [Math.sin(ang) * dist, ty + up, Math.cos(ang) * dist];
  M.mat4Perspective(pm, 40 * Math.PI / 180, 1, 0.3, 480, r.zeroToOneDepth);
  M.mat4LookAt(vm, eye[0], eye[1], eye[2], 0, ty, 0, 0, 1, 0);
  M.mat4Multiply(vp, pm, vm); M.mat4Invert(ivp, vp);
  M.mat4LookAt(lv, 45, 85, 40, 0, 4, 0, 0, 1, 0); M.mat4Ortho(lp, -64, 64, -64, 64, 4, 180, r.zeroToOneDepth); M.mat4Multiply(lvp, lp, lv);
  b.buildFromWorld(world, -1);
  r.render(vp, ivp, lvp, eye[0], eye[1], eye[2], t, b);
  return cv.toDataURL('image/jpeg', 0.9);
};
const overlay = (cols) => {
  document.querySelectorAll('#hatgrid').forEach((e) => e.remove());
  const g = document.createElement('div'); g.id = 'hatgrid';
  g.style.cssText = `position:fixed;inset:0;z-index:99999;background:#9ec5eb;display:grid;grid-template-columns:repeat(${cols},198px);gap:2px;padding:2px;font:11px sans-serif;overflow:auto`;
  document.body.appendChild(g); return g;
};
const cell = (g, src, label) => { const d = document.createElement('div'); d.innerHTML = `<img src="${src}" style="width:198px;display:block">${label}`; g.appendChild(d); };
window.__grid = (ids) => {
  const g = overlay(3);
  for (const id of ids) for (const [ang, lbl] of [[0.5, '3/4'], [Math.PI / 2, 'side'], [Math.PI, 'back']]) cell(g, window.__shot(id, ang), `#${id} ${lbl}`);
};
window.__busts = () => {
  const g = overlay(5);
  for (const h of HAT_DEFS.slice(1)) cell(g, T.renderAvatarPortrait(avatar(h.id), 'bust'), `#${h.id} ${h.name}`);
};
'lab ready: __grid([ids]), __busts(), __shot(id, angle, t)';
