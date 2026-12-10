// WebGL2 deferred 2D pixel renderer.
// Pass 1  G-buffer (MRT): albedo / normal / emission  — y-sorted sprite batch, 1 atlas
// Pass 2  Lights: additive quads, N·L + radial falloff + tile-raymarched hard shadows
// Pass 3  Bloom: emission -> quarter res -> separable blur
// Pass 4  Compose: albedo * quantized light (6 steps + 4x4 Bayer edge dither) + emission + bloom
// Pass 5  Overlay (unlit): telegraphs, trap markers, particles, HUD   Pass 6  integer nearest upscale
(function (root) {
  const WD = (root.WD = root.WD || {});
  const VW = 384, VH = 216;

  const VS_SPRITE = `#version 300 es
  layout(location=0) in vec2 aPos; layout(location=1) in vec2 aUV; layout(location=2) in vec4 aCol; layout(location=3) in vec4 aFl;
  uniform vec2 uCam; uniform vec2 uView; uniform vec2 uAtlas;
  out vec2 vUV; out vec4 vCol; out vec4 vFl;
  void main(){ vec2 p = aPos - uCam; gl_Position = vec4(p.x/uView.x*2.0-1.0, 1.0-p.y/uView.y*2.0, 0.0, 1.0);
    vUV = aUV/uAtlas; vCol = aCol; vFl = aFl; }`;

  const FS_GBUF = `#version 300 es
  precision highp float;
  uniform sampler2D uAlb; uniform sampler2D uNrm;
  in vec2 vUV; in vec4 vCol; in vec4 vFl;
  layout(location=0) out vec4 oAlb; layout(location=1) out vec4 oNrm; layout(location=2) out vec4 oEm;
  void main(){
    vec4 a = texture(uAlb, vUV); if (a.a < 0.5) discard;
    if (vFl.z > 0.5) { oAlb = vec4(0.0,0.0,0.0,vCol.a); oNrm = vec4(0.0); oEm = vec4(0.0); return; } // contact shadow
    vec4 n = texture(uNrm, vUV);
    vec3 N = n.rgb*2.0-1.0; N.x *= vFl.x;
    vec3 alb = a.rgb * vCol.rgb;
    float flash = vFl.w;
    oAlb = vec4(mix(alb, vec3(1.0), flash), 1.0);
    oNrm = vec4(N*0.5+0.5, 1.0);
    oEm = vec4(alb * n.a * vFl.y + vec3(flash*0.6), 1.0);
  }`;

  const FS_UNLIT = `#version 300 es
  precision highp float;
  uniform sampler2D uAlb; in vec2 vUV; in vec4 vCol; in vec4 vFl; out vec4 o;
  void main(){ vec4 a = texture(uAlb, vUV); if (a.a < 0.5) discard; o = vec4(mix(a.rgb*vCol.rgb, vec3(1.0), vFl.w), vCol.a); }`;

  const VS_FULL = `#version 300 es
  layout(location=0) in vec2 aPos; out vec2 vUV; void main(){ vUV = aPos*0.5+0.5; gl_Position = vec4(aPos,0.0,1.0); }`;

  const VS_LIGHT = `#version 300 es
  layout(location=0) in vec2 aPos; uniform vec2 uCam; uniform vec2 uView; uniform vec3 uLPos; uniform float uLRad;
  void main(){ vec2 p = uLPos.xy + aPos*uLRad - uCam; gl_Position = vec4(p.x/uView.x*2.0-1.0, 1.0-p.y/uView.y*2.0, 0.0, 1.0); }`;

  const FS_LIGHT = `#version 300 es
  precision highp float;
  uniform sampler2D uNrm; uniform sampler2D uOcc; uniform vec2 uCam; uniform vec2 uView;
  uniform vec3 uLPos; uniform vec3 uLCol; uniform float uLRad; uniform float uShadow;
  out vec4 o;
  void main(){
    ivec2 fc = ivec2(gl_FragCoord.xy);
    vec2 w = vec2(gl_FragCoord.x, uView.y - gl_FragCoord.y) + uCam;
    vec4 nt = texelFetch(uNrm, fc, 0);
    vec3 N = nt.a > 0.0 ? normalize(nt.rgb*2.0-1.0) : vec3(0.0,0.0,1.0);
    vec3 L = vec3(uLPos.xy - w, uLPos.z);
    float d = length(L.xy); if (d > uLRad) discard;
    float x = d/uLRad; float att = 1.0 - x*x; att = att*att;
    float ndl = max(dot(N, normalize(L)), 0.0)*0.65 + 0.35;
    float sh = 1.0;
    if (uShadow > 0.5 && texelFetch(uOcc, ivec2(floor(w/16.0)), 0).r < 0.5) {
      vec2 a = w/16.0, b = uLPos.xy/16.0; ivec2 own = ivec2(floor(a)); ivec2 lt = ivec2(floor(b));
      int steps = int(ceil(d/5.0));
      for (int i = 1; i < 64; i++) { if (i >= steps) break;
        vec2 p = mix(a, b, float(i)/float(steps)); ivec2 t = ivec2(floor(p));
        if (t != own && t != lt && texelFetch(uOcc, t, 0).r > 0.5) { sh = 0.0; break; } }
    }
    o = vec4(uLCol * att * ndl * sh, 1.0);
  }`;

  const FS_BLOOM_DOWN = `#version 300 es
  precision highp float; uniform sampler2D uSrc; uniform vec2 uTexel; in vec2 vUV; out vec4 o;
  void main(){ vec3 c = vec3(0.0); for (int y=-1;y<=2;y++) for(int x=-1;x<=2;x++) c += texture(uSrc, vUV + vec2(float(x)-0.5,float(y)-0.5)*uTexel).rgb; o = vec4(c/16.0,1.0); }`;
  const FS_BLUR = `#version 300 es
  precision highp float; uniform sampler2D uSrc; uniform vec2 uDir; in vec2 vUV; out vec4 o;
  void main(){ float w[5] = float[](0.227,0.194,0.121,0.054,0.016); vec3 c = texture(uSrc,vUV).rgb*w[0];
    for (int i=1;i<5;i++){ c += texture(uSrc, vUV+uDir*float(i)).rgb*w[i]; c += texture(uSrc, vUV-uDir*float(i)).rgb*w[i]; } o = vec4(c,1.0); }`;

  const FS_COMPOSE = `#version 300 es
  precision highp float;
  uniform sampler2D uAlb; uniform sampler2D uNrm; uniform sampler2D uEm; uniform sampler2D uLight; uniform sampler2D uBloom;
  uniform int uMode; uniform float uSteps; uniform vec3 uFog; uniform float uBloomK; uniform float uFlash; uniform vec3 uFlashCol; uniform vec2 uView;
  in vec2 vUV; out vec4 o;
  float bayer(ivec2 p){ int m[16] = int[](0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5); return float(m[(p.y&3)*4+(p.x&3)])/16.0; }
  void main(){
    ivec2 fc = ivec2(gl_FragCoord.xy);
    vec3 alb = texelFetch(uAlb, fc, 0).rgb; vec4 nt = texelFetch(uNrm, fc, 0);
    vec3 em = texelFetch(uEm, fc, 0).rgb; vec3 L = texelFetch(uLight, fc, 0).rgb;
    float lum = max(max(L.r,L.g),L.b);
    float q = floor(lum*uSteps + (bayer(fc)-0.5)*0.3 + 0.5)/uSteps;
    vec3 Lq = lum > 0.0001 ? L*(q/lum) : vec3(0.0);
    Lq = min(Lq, vec3(1.7));
    vec3 bl = texture(uBloom, vUV).rgb;
    vec3 c = alb*Lq + em + bl*uBloomK;
    if (nt.a == 0.0 && dot(alb,alb) == 0.0) c = uFog*0.15 + bl*uBloomK;
    vec2 v = vUV-0.5; c *= 1.0 - dot(v,v)*0.35;
    c = mix(c, uFlashCol, uFlash);
    if (uMode==1) c = alb; else if (uMode==2) c = nt.rgb; else if (uMode==3) c = Lq*0.6; else if (uMode==4) c = em + bl;
    o = vec4(c, 1.0);
  }`;

  const FS_BLIT = `#version 300 es
  precision highp float; uniform sampler2D uSrc; in vec2 vUV; out vec4 o; void main(){ o = vec4(texture(uSrc, vUV).rgb, 1.0); }`;

  // shape overlay (telegraphs): pixel-exact SDF evaluated at pixel centres
  const VS_SHAPE = `#version 300 es
  layout(location=0) in vec2 aPos; layout(location=1) in vec2 aCen; layout(location=2) in vec4 aCol; layout(location=3) in vec4 aP0; layout(location=4) in vec4 aP1;
  uniform vec2 uCam; uniform vec2 uView; out vec2 vCen; out vec4 vCol; out vec4 vP0; out vec4 vP1;
  void main(){ vec2 p = aPos - uCam; gl_Position = vec4(p.x/uView.x*2.0-1.0, 1.0-p.y/uView.y*2.0, 0.0, 1.0); vCen=aCen; vCol=aCol; vP0=aP0; vP1=aP1; }`;
  const FS_SHAPE = `#version 300 es
  precision highp float; uniform vec2 uCam; uniform vec2 uView; uniform float uTime;
  in vec2 vCen; in vec4 vCol; in vec4 vP0; in vec4 vP1; out vec4 o;
  void main(){
    vec2 w = floor(vec2(gl_FragCoord.x, uView.y - gl_FragCoord.y) + uCam) + 0.5;
    vec2 d = w - vCen; int type = int(vP0.x + 0.5); float fill = vP0.w; float a = 0.0; bool edge = false; bool filled = false;
    if (type == 0 || type == 1) {
      float r = length(d); float rO = vP0.y, rI = vP0.z;
      if (r > rO || r < rI) discard;
      if (type == 1) { float ang = atan(d.y, d.x) - vP1.x; ang = mod(ang + 3.14159265, 6.2831853) - 3.14159265; if (abs(ang) > vP1.y) discard;
        edge = abs(abs(ang) - vP1.y)*r < 1.0; }
      edge = edge || r > rO - 1.0 || (rI > 0.0 && r < rI + 1.0);
      filled = (r - rI) <= (rO - rI)*fill;
    } else {
      float c = cos(vP1.x), s = sin(vP1.x); vec2 q = vec2(d.x*c + d.y*s, -d.x*s + d.y*c);
      if (q.x < 0.0 || q.x > vP1.z || abs(q.y) > vP1.w) discard;
      edge = abs(q.y) > vP1.w - 1.0 || q.x > vP1.z - 1.0; filled = q.x <= vP1.z*fill;
    }
    if (edge) a = vCol.a; else if (filled) a = vCol.a*0.38; else a = vCol.a*0.12;
    if (!edge && !filled && mod(w.x + w.y + floor(uTime*12.0), 4.0) < 1.0) a *= 2.0;
    o = vec4(vCol.rgb * (edge ? 1.15 : 1.0), a);
  }`;

  function compile(gl, vs, fs) {
    const p = gl.createProgram();
    for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) + '\n' + s);
      gl.attachShader(p, sh);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); u[info.name.replace('[0]', '')] = gl.getUniformLocation(p, info.name); }
    return { p, u };
  }

  class Renderer {
    constructor(canvas) {
      this.canvas = canvas;
      const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: true });
      if (!gl) throw new Error('WebGL2를 사용할 수 없습니다');
      this.gl = gl; this.VW = VW; this.VH = VH;
      this.floatLight = !!gl.getExtension('EXT_color_buffer_float');
      this.progG = compile(gl, VS_SPRITE, FS_GBUF);
      this.progU = compile(gl, VS_SPRITE, FS_UNLIT);
      this.progL = compile(gl, VS_LIGHT, FS_LIGHT);
      this.progBD = compile(gl, VS_FULL, FS_BLOOM_DOWN);
      this.progBB = compile(gl, VS_FULL, FS_BLUR);
      this.progC = compile(gl, VS_FULL, FS_COMPOSE);
      this.progBlit = compile(gl, VS_FULL, FS_BLIT);
      this.progS = compile(gl, VS_SHAPE, FS_SHAPE);
      const A = WD.Atlas;
      this.texAlb = this.makeTex(A.W, A.H, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, A.albedo, gl.NEAREST);
      this.texNrm = this.makeTex(A.W, A.H, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, A.normal, gl.NEAREST);
      // G-buffer
      this.gAlb = this.makeTex(VW, VH, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, null, gl.NEAREST);
      this.gNrm = this.makeTex(VW, VH, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, null, gl.NEAREST);
      this.gEm = this.makeTex(VW, VH, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, null, gl.LINEAR);
      this.fbG = this.makeFB([this.gAlb, this.gNrm, this.gEm]);
      this.lightTex = this.floatLight ? this.makeTex(VW, VH, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, null, gl.NEAREST) : this.makeTex(VW, VH, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, null, gl.NEAREST);
      this.fbL = this.makeFB([this.lightTex]);
      this.bw = VW / 4; this.bh = VH / 4;
      this.bloomA = this.makeTex(this.bw, this.bh, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, null, gl.LINEAR);
      this.bloomB = this.makeTex(this.bw, this.bh, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, null, gl.LINEAR);
      this.fbBA = this.makeFB([this.bloomA]); this.fbBB = this.makeFB([this.bloomB]);
      this.sceneTex = this.makeTex(VW, VH, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, null, gl.NEAREST);
      this.fbS = this.makeFB([this.sceneTex]);
      this.occTex = null;
      // fullscreen quad
      this.vaoFull = gl.createVertexArray(); gl.bindVertexArray(this.vaoFull);
      const fb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, fb);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      // sprite batch: 12 floats / vertex
      this.MAXQ = 12000;
      this.sv = new Float32Array(this.MAXQ * 4 * 12); this.sn = 0;
      this.vaoS = gl.createVertexArray(); gl.bindVertexArray(this.vaoS);
      this.vbS = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.vbS); gl.bufferData(gl.ARRAY_BUFFER, this.sv.byteLength, gl.DYNAMIC_DRAW);
      const st = 48;
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, st, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, st, 8);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, st, 16);
      gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, st, 32);
      const idx = new Uint16Array(this.MAXQ * 6 > 65535 ? 0 : 0);
      void idx;
      const ib = new Uint32Array(this.MAXQ * 6);
      for (let i = 0; i < this.MAXQ; i++) { ib.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6); }
      this.ibS = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibS); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ib, gl.STATIC_DRAW);
      // shape batch: 14 floats / vertex
      this.MAXS = 600; this.shv = new Float32Array(this.MAXS * 4 * 16); this.shn = 0;
      this.vaoSh = gl.createVertexArray(); gl.bindVertexArray(this.vaoSh);
      this.vbSh = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.vbSh); gl.bufferData(gl.ARRAY_BUFFER, this.shv.byteLength, gl.DYNAMIC_DRAW);
      const s2 = 64;
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, s2, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, s2, 8);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, s2, 16);
      gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, s2, 32);
      gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 4, gl.FLOAT, false, s2, 48);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibS);
      gl.bindVertexArray(null);
      this.cam = [0, 0]; this.mode = 0; this.drawCalls = 0; this.lightCount = 0; this.spriteCount = 0;
      this.time = 0;
    }
    makeTex(w, h, ifmt, fmt, type, data, filter) {
      const gl = this.gl, t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, type, data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    }
    makeFB(texs) {
      const gl = this.gl, fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      texs.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
      gl.drawBuffers(texs.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('FBO incomplete');
      return fb;
    }
    setOccupancy(W, H, data) {
      const gl = this.gl;
      if (this.occTex) gl.deleteTexture(this.occTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      this.occTex = this.makeTex(W, H, gl.R8, gl.RED, gl.UNSIGNED_BYTE, data, gl.NEAREST);
      this.occW = W; this.occH = H;
    }
    // ---- sprite batch
    // quad(region, x, y, o): o = {flip, sx, sy, r,g,b,a, em, shadow, flash, w,h (override size, for 'px')}
    quad(rg, x, y, o) {
      if (this.sn >= this.MAXQ) return;
      const flip = o && o.flip ? -1 : 1;
      const sx = (o && o.sx) || 1, sy = (o && o.sy) || 1;
      const w = (o && o.w) || rg.w * sx, h = (o && o.h) || rg.h * sy;
      const ox = o && o.w ? 0 : (flip < 0 ? (rg.w - 1 - rg.ox) : rg.ox) * sx, oy = o && o.h ? 0 : rg.oy * sy;
      const x0 = Math.round(x - ox), y0 = Math.round(y - oy), x1 = x0 + w, y1 = y0 + h;
      let u0 = rg.x, u1 = rg.x + rg.w; const v0 = rg.y, v1 = rg.y + rg.h;
      if (flip < 0) { const t = u0; u0 = u1; u1 = t; }
      const r = o && o.r != null ? o.r : 1, g = o && o.g != null ? o.g : 1, b = o && o.b != null ? o.b : 1, a = o && o.a != null ? o.a : 1;
      const em = o && o.em != null ? o.em : 1, sh = o && o.shadow ? 1 : 0, fl = (o && o.flash) || 0;
      const v = this.sv; let i = this.sn * 48;
      const put = (px, py, u, vv) => { v[i++] = px; v[i++] = py; v[i++] = u; v[i++] = vv; v[i++] = r; v[i++] = g; v[i++] = b; v[i++] = a; v[i++] = flip; v[i++] = em; v[i++] = sh; v[i++] = fl; };
      put(x0, y0, u0, v0); put(x1, y0, u1, v0); put(x0, y1, u0, v1); put(x1, y1, u1, v1);
      this.sn++;
    }
    flushSprites(prog) {
      const gl = this.gl; if (!this.sn) return;
      gl.useProgram(prog.p);
      gl.uniform2f(prog.u.uCam, this.cam[0], this.cam[1]); gl.uniform2f(prog.u.uView, VW, VH); gl.uniform2f(prog.u.uAtlas, WD.Atlas.W, WD.Atlas.H);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.texAlb); gl.uniform1i(prog.u.uAlb, 0);
      if (prog.u.uNrm) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.texNrm); gl.uniform1i(prog.u.uNrm, 1); }
      gl.bindVertexArray(this.vaoS); gl.bindBuffer(gl.ARRAY_BUFFER, this.vbS);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.sv, 0, this.sn * 48);
      gl.drawElements(gl.TRIANGLES, this.sn * 6, gl.UNSIGNED_INT, 0);
      this.drawCalls++; this.spriteCount += this.sn; this.sn = 0;
    }
    // shape(type 0 ring/circle, 1 sector, 2 line) in world px
    shape(type, cx, cy, col, p) {
      if (this.shn >= this.MAXS) return;
      const ext = type === 2 ? (p.len + p.hw + 2) : p.rO + 2;
      const x0 = Math.floor(cx - ext), y0 = Math.floor(cy - ext), x1 = Math.ceil(cx + ext), y1 = Math.ceil(cy + ext);
      const v = this.shv; let i = this.shn * 64;
      const put = (x, y) => { v[i++] = x; v[i++] = y; v[i++] = cx; v[i++] = cy; v[i++] = col[0]; v[i++] = col[1]; v[i++] = col[2]; v[i++] = col[3];
        v[i++] = type; v[i++] = p.rO || 0; v[i++] = p.rI || 0; v[i++] = p.fill == null ? 1 : p.fill; v[i++] = p.dir || 0; v[i++] = p.half || 0; v[i++] = p.len || 0; v[i++] = p.hw || 0; };
      put(x0, y0); put(x1, y0); put(x0, y1); put(x1, y1); this.shn++;
    }
    flushShapes() {
      const gl = this.gl; if (!this.shn) return;
      const pr = this.progS; gl.useProgram(pr.p);
      gl.uniform2f(pr.u.uCam, this.cam[0], this.cam[1]); gl.uniform2f(pr.u.uView, VW, VH); gl.uniform1f(pr.u.uTime, this.time);
      gl.bindVertexArray(this.vaoSh); gl.bindBuffer(gl.ARRAY_BUFFER, this.vbSh);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.shv, 0, this.shn * 64);
      gl.drawElements(gl.TRIANGLES, this.shn * 6, gl.UNSIGNED_INT, 0);
      this.drawCalls++; this.shn = 0;
    }
    // ---- frame
    beginFrame(camX, camY) {
      this.cam = [Math.round(camX), Math.round(camY)]; // pixel-snapped camera: no shimmer
      this.drawCalls = 0; this.spriteCount = 0; this.lightCount = 0;
      const gl = this.gl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbG); gl.viewport(0, 0, VW, VH);
      gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]); gl.clearBufferfv(gl.COLOR, 1, [0, 0, 0, 0]); gl.clearBufferfv(gl.COLOR, 2, [0, 0, 0, 1]);
      gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
    endGBuffer() { this.flushSprites(this.progG); }
    // lights: [{x,y,z,r,col:[r,g,b],shadow}] in world px; ambient [r,g,b]
    lights(list, ambient) {
      const gl = this.gl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbL); gl.viewport(0, 0, VW, VH);
      gl.clearColor(ambient[0], ambient[1], ambient[2], 1); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
      const pr = this.progL; gl.useProgram(pr.p);
      gl.uniform2f(pr.u.uCam, this.cam[0], this.cam[1]); gl.uniform2f(pr.u.uView, VW, VH);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.gNrm); gl.uniform1i(pr.u.uNrm, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.occTex); gl.uniform1i(pr.u.uOcc, 1);
      gl.bindVertexArray(this.vaoFull);
      const cx = this.cam[0], cy = this.cam[1];
      for (const L of list) {
        // cull lights whose radius doesn't touch the view
        if (L.x + L.r < cx || L.x - L.r > cx + VW || L.y + L.r < cy || L.y - L.r > cy + VH) continue;
        gl.uniform3f(pr.u.uLPos, L.x, L.y, L.z || 20); gl.uniform3f(pr.u.uLCol, L.col[0], L.col[1], L.col[2]);
        gl.uniform1f(pr.u.uLRad, L.r); gl.uniform1f(pr.u.uShadow, L.shadow === false ? 0 : 1);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); this.drawCalls++; this.lightCount++;
      }
      gl.disable(gl.BLEND);
    }
    compose(opt) {
      const gl = this.gl;
      // bloom
      gl.disable(gl.BLEND); gl.bindVertexArray(this.vaoFull);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbBA); gl.viewport(0, 0, this.bw, this.bh);
      gl.useProgram(this.progBD.p); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.gEm);
      gl.uniform1i(this.progBD.u.uSrc, 0); gl.uniform2f(this.progBD.u.uTexel, 1 / VW, 1 / VH); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); this.drawCalls++;
      for (let k = 0; k < 2; k++) {
        gl.useProgram(this.progBB.p); gl.uniform1i(this.progBB.u.uSrc, 0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbBB); gl.bindTexture(gl.TEXTURE_2D, this.bloomA); gl.uniform2f(this.progBB.u.uDir, 1 / this.bw, 0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbBA); gl.bindTexture(gl.TEXTURE_2D, this.bloomB); gl.uniform2f(this.progBB.u.uDir, 0, 1 / this.bh); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        this.drawCalls += 2;
      }
      // compose
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbS); gl.viewport(0, 0, VW, VH);
      const pr = this.progC; gl.useProgram(pr.p);
      const bind = (u, t, unit) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(pr.u[u], unit); };
      bind('uAlb', this.gAlb, 0); bind('uNrm', this.gNrm, 1); bind('uEm', this.gEm, 2); bind('uLight', this.lightTex, 3); bind('uBloom', this.bloomA, 4);
      gl.uniform1i(pr.u.uMode, this.mode); gl.uniform1f(pr.u.uSteps, 6); gl.uniform3fv(pr.u.uFog, opt.fog || [0, 0, 0]);
      gl.uniform1f(pr.u.uBloomK, opt.bloom != null ? opt.bloom : 0.9); gl.uniform1f(pr.u.uFlash, opt.flash || 0); gl.uniform3fv(pr.u.uFlashCol, opt.flashCol || [1, 1, 1]);
      gl.uniform2f(pr.u.uView, VW, VH);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); this.drawCalls++;
      gl.activeTexture(gl.TEXTURE0);
      // overlay pass state
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }
    flushOverlay() { this.flushShapes(); this.flushSprites(this.progU); }
    present() {
      const gl = this.gl, c = this.canvas;
      const dpr = window.devicePixelRatio || 1;
      const cw = Math.floor(c.clientWidth * dpr), ch = Math.floor(c.clientHeight * dpr);
      if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
      const s = Math.max(1, Math.floor(Math.min(cw / VW, ch / VH)));
      const w = VW * s, h = VH * s; this.scale = s;
      this.viewRect = [Math.floor((cw - w) / 2), Math.floor((ch - h) / 2), w, h];
      gl.disable(gl.BLEND);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, cw, ch); gl.clearColor(0.02, 0.02, 0.03, 1); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.viewport(this.viewRect[0], ch - this.viewRect[1] - h, w, h);
      gl.useProgram(this.progBlit.p); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.sceneTex); gl.uniform1i(this.progBlit.u.uSrc, 0);
      gl.bindVertexArray(this.vaoFull); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); this.drawCalls++;
    }
  }
  WD.Renderer = Renderer; WD.VW = VW; WD.VH = VH;
})(typeof window !== 'undefined' ? window : globalThis);
