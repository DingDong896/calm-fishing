import * as THREE from 'three';

const _clip = new THREE.Vector4(), _q = new THREE.Vector4(), _plane = new THREE.Plane(), _up = new THREE.Vector3(0, 1, 0);
const _level = new THREE.Vector3();
const _mirror = new THREE.Matrix4(), _m = new THREE.Matrix4();
const _size = new THREE.Vector2(), _ball = new THREE.Sphere(), _eye = new THREE.Vector3();
const _bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);

/**
 * The mirror image of the world in a flat sea: the scene drawn once more from under the water,
 * into a smaller half-float texture with mip levels (blurry reflections read lower levels).
 *
 * `matrix` turns a world position into texture coordinates of that image. It always belongs to the
 * picture that is in the texture, so a picture that is a frame old still lands in the right place.
 *
 * Anything that isn't worth drawing twice can be left out with  object.userData.noReflect = true
 * (grass, pebbles, small wildlife, splashes...); sprites, single meshes
 * that are entirely under water and ones that would be a few pixels big are left out by themselves.
 * The list is refreshed every second or two.
 */
export class WaterReflection {
  /**
   * @param {object} o
   * @param {number} o.scale    size relative to the picture being drawn
   * @param {number} o.samples  MSAA samples
   * @param {number} o.every    redraw every n-th frame
   * @param {number} [o.level]  height of the mirror plane
   */
  constructor({ scale = 0.5, samples = 0, every = 1, level = 0 } = {}) {
    this.scale = scale;
    this.every = every;
    this.level = level;
    this.matrix = new THREE.Matrix4();
    this.camera = new THREE.PerspectiveCamera();
    this.camera.matrixAutoUpdate = false;
    this.target = new THREE.WebGLRenderTarget(2, 2, {
      type: THREE.HalfFloatType, samples, generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
    });
    this.ready = false;
    this._frame = 0;
    this._hidden = [];
    this._was = [];
    this._scanT = 0;
  }

  get texture() { return this.target.texture; }

  /**
   * Draw the mirror image for this camera (call before or during the main render).
   * @param {THREE.Object3D[]} hide  extra objects to leave out (the water itself)
   */
  render(renderer, scene, camera, hide) {
    if (this.ready && this._frame++ % this.every !== 0) return;
    if (camera.matrixWorld.elements[13] < this.level) return; // under water: no mirror from above

    const rt0 = renderer.getRenderTarget();
    if (rt0) _size.set(rt0.width, rt0.height); else renderer.getDrawingBufferSize(_size);
    const w = Math.max(2, Math.round(_size.x * this.scale)), h = Math.max(2, Math.round(_size.y * this.scale));
    if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);

    // mirrored camera: same view with y flipped about the water level. Flipping x as well keeps the
    // triangles the right way round; the texture matrix undoes it.
    const cam = this.camera;
    _mirror.makeScale(1, -1, 1); _mirror.elements[13] = 2 * this.level;
    _m.makeScale(-1, 1, 1);
    cam.matrixWorld.multiplyMatrices(_mirror, camera.matrixWorld).multiply(_m);
    cam.matrix.copy(cam.matrixWorld);
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
    cam.matrixWorld.decompose(cam.position, cam.quaternion, cam.scale);
    cam.near = camera.near; cam.far = camera.far; cam.fov = camera.fov; cam.aspect = camera.aspect;
    const P = cam.projectionMatrix.copy(camera.projectionMatrix);
    P.elements[8] *= -1; P.elements[12] *= -1; // an off-centre view is mirrored too
    // a little wider than the screen, so ripples at the border still find something to show
    P.elements[0] *= 0.94; P.elements[5] *= 0.94;
    this.matrix.copy(_bias).multiply(P).multiply(cam.matrixWorldInverse);

    // near plane = the water surface (Lengyel's oblique projection), just below it so shores have no gap
    _plane.setFromNormalAndCoplanarPoint(_up, _level.set(0, this.level - 0.06, 0)).applyMatrix4(cam.matrixWorldInverse);
    _clip.set(_plane.normal.x, _plane.normal.y, _plane.normal.z, _plane.constant);
    const e = P.elements;
    _q.set((Math.sign(_clip.x) + e[8]) / e[0], (Math.sign(_clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    _clip.multiplyScalar(2 / _clip.dot(_q));
    e[2] = _clip.x; e[6] = _clip.y; e[10] = _clip.z + 1; e[14] = _clip.w;
    cam.projectionMatrixInverse.copy(P).invert();

    this._hide(scene, hide, camera);
    const sm = renderer.shadowMap, auto = sm.autoUpdate, need = sm.needsUpdate;
    const mwa = scene.matrixWorldAutoUpdate, autoClear = renderer.autoClear, xr = renderer.xr.enabled;
    sm.autoUpdate = false; sm.needsUpdate = false;        // reuse the shadows that are already there
    scene.matrixWorldAutoUpdate = false;                  // matrices are up to date too
    renderer.autoClear = true; renderer.xr.enabled = false;
    try {
      renderer.setRenderTarget(this.target);
      renderer.state.buffers.depth.setMask(true);         // or the clear would skip the depth buffer
      renderer.render(scene, cam);
    } finally {
      sm.autoUpdate = auto; sm.needsUpdate = need;
      scene.matrixWorldAutoUpdate = mwa;
      renderer.autoClear = autoClear; renderer.xr.enabled = xr;
      renderer.setRenderTarget(rt0);
      this._show();
    }
    this.ready = true;
  }

  _hide(scene, extra, camera) {
    const now = performance.now();
    if (now > this._scanT) { // new things are added rarely (boats, buildings): look again now and then
      this._scanT = now + 1500;
      this._hidden.length = 0;
      _eye.setFromMatrixPosition(camera.matrixWorld);
      scene.traverseVisible((o) => { if (this._skips(o)) this._hidden.push(o); });
      for (const o of extra) this._hidden.push(o);
    }
    const L = this._hidden;
    for (let i = 0; i < L.length; i++) { this._was[i] = L[i].visible; L[i].visible = false; }
  }

  /** True for things that would add nothing to the mirror image. */
  _skips(o) {
    if (o.userData.noReflect || o.isSprite) return true;
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || o.isBatchedMesh || o.children.length || !o.frustumCulled) return false;
    const g = o.geometry;
    if (!g.boundingSphere) g.computeBoundingSphere();
    _ball.copy(g.boundingSphere).applyMatrix4(o.matrixWorld);
    if (_ball.center.y + _ball.radius < this.level - 0.3) return true;
    return _ball.radius < _ball.center.distanceTo(_eye) * 0.008;
  }

  _show() {
    const L = this._hidden;
    for (let i = L.length - 1; i >= 0; i--) L[i].visible = this._was[i];
  }

  dispose() { this.target.dispose(); this.ready = false; }
}

/**
 * A copy of the picture so far (colour and depth), taken in the middle of a frame: everything solid
 * has been drawn, the water hasn't. The water shader looks through it to show the sea bed, posts,
 * hulls and fish, knows how far away they are, and finds shore reflections in it on Medium.
 *
 * It resolves the multisampled target straight into two textures, so nothing is drawn twice.
 * Only works while drawing into a render target (post-processing on); update() returns false otherwise.
 */
export class SceneCopy {
  constructor() {
    this.target = null;
    this.broken = false; // the driver refused the copy: the water falls back to its simple look
    this._rt = null;
    this._checked = false;
  }

  get color() { return this.target?.texture ?? null; }
  get depth() { return this.target?.depthTexture ?? null; }

  update(renderer) {
    const rt = renderer.getRenderTarget();
    if (!rt || this.broken) return false;
    const gl = renderer.getContext(), state = renderer.state, props = renderer.properties;
    const src = props.get(rt);
    const from = src.__webglMultisampledFramebuffer || src.__webglFramebuffer;
    if (!from) return false;
    if (!this.target || this._rt !== rt) { this._make(gl, state, rt, from); this._rt = rt; }
    if (this.target.width !== rt.width || this.target.height !== rt.height) {
      this.target.setSize(rt.width, rt.height);
      this._checked = false;
    }
    if (props.get(this.target).__webglFramebuffer === undefined) renderer.initRenderTarget(this.target);
    const to = props.get(this.target).__webglFramebuffer;

    const w = rt.width, h = rt.height, check = !this._checked;
    if (check) while (gl.getError() !== gl.NO_ERROR) { /* clear older errors, so ours can be told apart */ }
    state.setScissorTest(false);
    // bound directly: three's cache of the read binding can be stale (binding FRAMEBUFFER also moves it)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    if (check) {
      this._checked = true;
      const e = gl.getError();
      if (e !== gl.NO_ERROR) {
        this.broken = true;
        console.warn(`Water: the picture could not be copied (GL error ${e}); using the simple water.`);
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, from);
    state.bindFramebuffer(gl.FRAMEBUFFER, from);
    renderer.setRenderTarget(rt);
    return !this.broken;
  }

  /** The depth formats of both sides must match exactly, so ask the driver what the source uses. */
  _make(gl, state, rt, from) {
    this.target?.depthTexture?.dispose();
    this.target?.dispose();
    this._checked = false;
    const depth = new THREE.DepthTexture(rt.width, rt.height, THREE.UnsignedIntType);
    state.bindFramebuffer(gl.FRAMEBUFFER, from);
    const where = rt.stencilBuffer ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT;
    const ask = (what) => gl.getFramebufferAttachmentParameter(gl.FRAMEBUFFER, where, what);
    let format = 0;
    if (ask(gl.FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE) === gl.RENDERBUFFER) {
      gl.bindRenderbuffer(gl.RENDERBUFFER, ask(gl.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME));
      format = gl.getRenderbufferParameter(gl.RENDERBUFFER, gl.RENDERBUFFER_INTERNAL_FORMAT);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    }
    if (format === gl.DEPTH24_STENCIL8) { depth.format = THREE.DepthStencilFormat; depth.type = THREE.UnsignedInt248Type; }
    else if (format === gl.DEPTH32F_STENCIL8) { depth.format = THREE.DepthStencilFormat; depth.type = THREE.FloatType; }
    else if (format === gl.DEPTH_COMPONENT32F) depth.type = THREE.FloatType;
    else if (format === gl.DEPTH_COMPONENT16) depth.type = THREE.UnsignedShortType;
    else if (!format && rt.depthTexture) { depth.format = rt.depthTexture.format; depth.type = rt.depthTexture.type; }
    this.target = new THREE.WebGLRenderTarget(rt.width, rt.height, {
      type: rt.texture.type, format: rt.texture.format, colorSpace: rt.texture.colorSpace,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      depthTexture: depth, stencilBuffer: depth.format === THREE.DepthStencilFormat, samples: 0,
    });
  }

  dispose() {
    this.target?.depthTexture?.dispose();
    this.target?.dispose();
    this.target = this._rt = null;
  }
}
