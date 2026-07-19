// WebGL 기반 비파괴 편집 엔진. 인스턴스마다 자체 캔버스를 가진다.
// (메인 미리보기용 1개 + 매칭/내보내기용 오프스크린 인스턴스)

const VERT = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FRAG = `
precision highp float;
varying vec2 v_uv;
uniform sampler2D u_image;
uniform sampler2D u_lut;
uniform vec2 u_texel;
uniform float u_exposure;    // EV, -2..2
uniform float u_brightness;  // -1..1
uniform float u_contrast;    // -1..1
uniform float u_highlights;  // -1..1
uniform float u_shadows;     // -1..1
uniform float u_brilliance;  // -1..1
uniform float u_temperature; // -1..1
uniform float u_tint;        // -1..1
uniform float u_saturation;  // -1..1
uniform float u_sharpness;   // 0..1
uniform float u_vignette;    // 0..1
uniform float u_grain;       // 0..1
uniform float u_bypass;      // 1.0이면 원본 표시

float lum(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

vec3 applyLUT(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  float r = texture2D(u_lut, vec2((c.r * 255.0 + 0.5) / 256.0, 0.5)).r;
  float g = texture2D(u_lut, vec2((c.g * 255.0 + 0.5) / 256.0, 0.5)).g;
  float b = texture2D(u_lut, vec2((c.b * 255.0 + 0.5) / 256.0, 0.5)).b;
  return vec3(r, g, b);
}

vec3 adjust(vec2 uv) {
  vec3 c = texture2D(u_image, uv).rgb;
  // 노출
  c *= pow(2.0, u_exposure);
  // 화이트밸런스
  c.r *= 1.0 + u_temperature * 0.25;
  c.b *= 1.0 - u_temperature * 0.25;
  c.g *= 1.0 + u_tint * 0.2;
  // 밝기 / 대비
  c += u_brightness * 0.3;
  c = (c - 0.5) * (1.0 + u_contrast * 0.9) + 0.5;
  // 하이라이트 / 섀도우 / 휘도
  float L = lum(clamp(c, 0.0, 1.0));
  float mh = smoothstep(0.45, 1.0, L);
  float ms = 1.0 - smoothstep(0.0, 0.55, L);
  c += u_highlights * 0.35 * mh;
  c += u_shadows * 0.35 * ms;
  c += u_brilliance * (0.30 * (1.0 - L) * (1.0 - L) - 0.12 * L * L);
  // 채도
  float L2 = lum(clamp(c, 0.0, 1.0));
  c = mix(vec3(L2), c, 1.0 + u_saturation);
  // 레벨 + 곡선 (LUT)
  return applyLUT(c);
}

float rand(vec2 co) {
  return fract(sin(dot(co, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
  if (u_bypass > 0.5) {
    gl_FragColor = vec4(texture2D(u_image, v_uv).rgb, 1.0);
    return;
  }
  vec3 c = adjust(v_uv);
  // 선명도 (언샤프 마스크)
  if (u_sharpness > 0.001) {
    vec3 sum = adjust(v_uv + vec2(u_texel.x, 0.0))
             + adjust(v_uv - vec2(u_texel.x, 0.0))
             + adjust(v_uv + vec2(0.0, u_texel.y))
             + adjust(v_uv - vec2(0.0, u_texel.y));
    float a = u_sharpness * 0.6;
    c = c * (1.0 + 4.0 * a) - a * sum;
  }
  c = clamp(c, 0.0, 1.0);
  // 비네트
  if (u_vignette > 0.001) {
    float d = distance(v_uv, vec2(0.5)) * 1.4142;
    c *= 1.0 - u_vignette * 0.75 * smoothstep(0.45, 1.05, d);
  }
  // 필름 그레인
  if (u_grain > 0.001) {
    float n = rand(v_uv * 913.7) - 0.5;
    c += n * u_grain * 0.14;
  }
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

export const DEFAULT_PARAMS = Object.freeze({
  exposure: 0, brightness: 0, contrast: 0, highlights: 0, shadows: 0, brilliance: 0,
  temperature: 0, tint: 0, saturation: 0,
  sharpness: 0, vignette: 0, grain: 0,
});

// 슬라이더 값(-100..100 또는 0..100) → 셰이더 유니폼 스케일
const SCALE = {
  exposure: v => (v / 100) * 2,     // EV
  brightness: v => v / 100,
  contrast: v => v / 100,
  highlights: v => v / 100,
  shadows: v => v / 100,
  brilliance: v => v / 100,
  temperature: v => v / 100,
  tint: v => v / 100,
  saturation: v => v / 100,
  sharpness: v => v / 100,
  vignette: v => v / 100,
  grain: v => v / 100,
};

export class Engine {
  constructor(canvas) {
    this.canvas = canvas || document.createElement('canvas');
    const gl = this.canvas.getContext('webgl', {
      preserveDrawingBuffer: true,
      premultipliedAlpha: false,
    });
    if (!gl) throw new Error('WebGL을 사용할 수 없습니다.');
    this.gl = gl;
    this.maxTexSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);

    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw new Error('Shader error: ' + gl.getShaderInfoLog(s));
      }
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error('Program link error: ' + gl.getProgramInfoLog(prog));
    }
    gl.useProgram(prog);
    this.prog = prog;

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    this.u = {};
    for (const name of ['u_image', 'u_lut', 'u_texel', 'u_bypass',
      ...Object.keys(SCALE).map(k => 'u_' + k)]) {
      this.u[name] = gl.getUniformLocation(prog, name);
    }

    // 이미지 텍스처
    this.imageTex = this._makeTex();
    // LUT 텍스처 (256x1)
    this.lutTex = this._makeTex();
    this.setLUT(identityLUT());

    gl.uniform1i(this.u.u_image, 0);
    gl.uniform1i(this.u.u_lut, 1);

    this.params = { ...DEFAULT_PARAMS };
    this.width = 0;
    this.height = 0;
  }

  _makeTex() {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return t;
  }

  // source: HTMLImageElement | HTMLCanvasElement | ImageBitmap
  setImage(source) {
    const gl = this.gl;
    this.width = source.width;
    this.height = source.height;
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.imageTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  // lut: Uint8Array(256*4) RGBA
  setLUT(lut) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut);
    gl.activeTexture(gl.TEXTURE0);
  }

  setParams(params) {
    this.params = { ...this.params, ...params };
  }

  render(bypass = false) {
    const gl = this.gl;
    if (!this.width) return;
    gl.viewport(0, 0, this.width, this.height);
    gl.uniform2f(this.u.u_texel, 1 / this.width, 1 / this.height);
    gl.uniform1f(this.u.u_bypass, bypass ? 1 : 0);
    for (const k of Object.keys(SCALE)) {
      gl.uniform1f(this.u['u_' + k], SCALE[k](this.params[k] ?? 0));
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

export function identityLUT() {
  const lut = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    lut[i * 4] = i; lut[i * 4 + 1] = i; lut[i * 4 + 2] = i; lut[i * 4 + 3] = 255;
  }
  return lut;
}
