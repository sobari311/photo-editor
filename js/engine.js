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
// 틸트 시프트 (미니어처)
uniform float u_tiltAmount;  // 0..1, 0이면 비활성
uniform float u_tiltPos;     // 0..1, 초점 중심 위치 (선형=수직 오프셋, 원형=세로 중심)
uniform float u_tiltPosX;    // 0..1, 원형 초점의 가로 중심
uniform float u_tiltWidth;   // 0..1, 초점 영역 폭
uniform float u_tiltFeather; // 0..1, 경계 부드러움
uniform float u_tiltAngle;   // radians (선형일 때만)
uniform float u_tiltShape;   // 0=선형, 1=원형
uniform float u_aspect;      // width / height
// 부분 보정 마스크 (선형/원형 그라데이션)
uniform float u_maskType;     // 0=없음, 1=선형, 2=원형
uniform float u_maskPosX;     // 0..1, 화면 좌표(왼쪽 0)
uniform float u_maskPos;      // 0..1, 화면 좌표(위 0)
uniform float u_maskAngle;    // radians (선형일 때만)
uniform float u_maskSize;     // 0..1, 선형=전환 폭, 원형=반경
uniform float u_maskFeather;  // 0..1, 경계 부드러움
uniform float u_maskInvert;   // 0 또는 1
uniform float u_mExposure;
uniform float u_mContrast;
uniform float u_mHighlights;
uniform float u_mShadows;
uniform float u_mSaturation;
uniform float u_mTemperature;
// 셀렉티브 컬러 (6색 HSL) — 밴드마다 (색조 이동, 채도, 휘도)
uniform vec3 u_sel[6];
uniform float u_selRange;   // 0..1, 밴드 폭
uniform float u_selOn;      // 전부 0이면 건너뛴다

float lum(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

vec3 applyLUT(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  float r = texture2D(u_lut, vec2((c.r * 255.0 + 0.5) / 256.0, 0.5)).r;
  float g = texture2D(u_lut, vec2((c.g * 255.0 + 0.5) / 256.0, 0.5)).g;
  float b = texture2D(u_lut, vec2((c.b * 255.0 + 0.5) / 256.0, 0.5)).b;
  return vec3(r, g, b);
}

vec3 gradeColor(vec3 c) {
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

vec3 adjust(vec2 uv) { return gradeColor(texture2D(u_image, uv).rgb); }

vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10)), d / (q.x + 1e-10), q.x);
}

vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

// 색상별 조정 — 밴드 중심은 60°씩: 빨강·노랑·초록·청록·파랑·자홍.
// 인접 밴드가 겹쳐 부드럽게 이어지도록 가중치를 그대로 더한다.
vec3 applySelective(vec3 c) {
  if (u_selOn < 0.5) return c;
  vec3 hsv = rgb2hsv(clamp(c, 0.0, 1.0));
  // 무채색은 색상이 정의되지 않으므로 건드리지 않는다 (회색이 물드는 것 방지)
  float gate = smoothstep(0.04, 0.18, hsv.y);
  if (gate < 0.001) return c;

  float halfW = mix(0.055, 0.20, u_selRange);
  float dH = 0.0, dS = 0.0, dL = 0.0;
  for (int i = 0; i < 6; i++) {
    float d = abs(hsv.x - float(i) / 6.0);
    d = min(d, 1.0 - d);                    // 색상환은 순환한다
    float w = (1.0 - smoothstep(halfW * 0.35, halfW, d)) * gate;
    dH += u_sel[i].x * w;
    dS += u_sel[i].y * w;
    dL += u_sel[i].z * w;
  }
  hsv.x = fract(hsv.x + dH);
  hsv.y = clamp(hsv.y * (1.0 + dS), 0.0, 1.0);
  hsv.z = clamp(hsv.z * (1.0 + dL * 0.7), 0.0, 1.0);
  return hsv2rgb(hsv);
}

// 마스크 세기 (0 = 영향 없음, 1 = 완전 적용). 좌표는 전부 화면 기준(위=0).
float maskWeight(vec2 uv) {
  vec2 p = (uv - vec2(u_maskPosX, 1.0 - u_maskPos)) * vec2(u_aspect, -1.0);
  float soft = max(0.02, u_maskFeather);
  float w;
  if (u_maskType > 1.5) {
    // 원형: 안쪽이 1, 반경을 넘어가면 0
    float r = length(p) / max(0.004, u_maskSize);
    w = 1.0 - smoothstep(1.0 - soft, 1.0, r);
  } else {
    // 선형: 중심선을 기준으로 한쪽이 1, 반대쪽이 0
    vec2 n = vec2(sin(u_maskAngle), cos(u_maskAngle));
    float s = dot(p, n) / max(0.004, u_maskSize);
    w = 1.0 - smoothstep(-soft, soft, s);
  }
  return mix(w, 1.0 - w, u_maskInvert);
}

// 마스크 영역에만 얹는 보정. 전역 보정이 끝난 색 위에 덧입힌다(라이트룸과 같은 순서).
vec3 applyMask(vec3 c, vec2 uv) {
  if (u_maskType < 0.5) return c;
  float w = maskWeight(uv);
  if (w < 0.002) return c;
  vec3 m = c;
  m *= pow(2.0, u_mExposure);
  m.r *= 1.0 + u_mTemperature * 0.25;
  m.b *= 1.0 - u_mTemperature * 0.25;
  m = (m - 0.5) * (1.0 + u_mContrast * 0.9) + 0.5;
  float L = lum(clamp(m, 0.0, 1.0));
  m += u_mHighlights * 0.35 * smoothstep(0.45, 1.0, L);
  m += u_mShadows * 0.35 * (1.0 - smoothstep(0.0, 0.55, L));
  float L2 = lum(clamp(m, 0.0, 1.0));
  m = mix(vec3(L2), m, 1.0 + u_mSaturation);
  return mix(c, clamp(m, 0.0, 1.0), w);
}

// 픽셀이 초점에서 얼마나 벗어났는지 (0 = 선명, 1 = 최대 흐림)
float tiltFactor(vec2 uv) {
  if (u_tiltAmount < 0.001) return 0.0;
  // 종횡비를 보정해 원형이 타원으로 찌그러지지 않게 한다.
  // y를 뒤집어 화면 좌표(위=0)로 맞춘다 — tiltPos/오버레이/클릭이 모두 화면
  // 기준인데 uv.y는 위가 1이라, 그대로 쓰면 초점이 상하 반전된다.
  vec2 c = (uv - vec2(0.5)) * vec2(u_aspect, -1.0);
  float d;
  if (u_tiltShape > 0.5) {
    d = length(c - vec2((u_tiltPosX - 0.5) * u_aspect, u_tiltPos - 0.5));
  } else {
    vec2 n = vec2(sin(u_tiltAngle), cos(u_tiltAngle));
    d = abs(dot(c, n) - (u_tiltPos - 0.5));
  }
  float halfW = u_tiltWidth * 0.5;
  return smoothstep(halfW, halfW + max(u_tiltFeather, 0.02), d);
}

float rand(vec2 co) {
  return fract(sin(dot(co, vec2(12.9898, 78.233))) * 43758.5453);
}

// 보겔(황금각) 디스크 샘플링 — 실제 렌즈의 착란원에 가까운 균일 분포.
// 반경은 이미지 높이 대비 비율이라 미리보기와 원본 저장의 결과가 같다.
// 픽셀마다 각도를 흔들어(jitter) 규칙적인 고스팅을 미세 노이즈로 분산시킨다.
vec3 blurRaw(vec2 uv, float f) {
  float R = f * u_tiltAmount * 0.055;
  if (R < 0.0006) return texture2D(u_image, uv).rgb;
  float jitter = rand(uv * 137.0) * 6.2831853;
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 32; i++) {
    float fi = float(i) + 0.5;
    float rr = sqrt(fi / 32.0) * R;
    float a = fi * 2.39996323 + jitter;
    vec2 off = vec2(cos(a) / u_aspect, sin(a)) * rr;
    sum += texture2D(u_image, uv + off).rgb;
  }
  return sum / 32.0;
}

void main() {
  if (u_bypass > 0.5) {
    gl_FragColor = vec4(texture2D(u_image, v_uv).rgb, 1.0);
    return;
  }
  float tf = tiltFactor(v_uv);
  vec3 c;
  if (tf > 0.002) {
    // 아웃포커스 영역: 흐림만 적용 (선명도는 의미가 없으므로 생략)
    c = gradeColor(blurRaw(v_uv, tf));
  } else {
    c = adjust(v_uv);
    // 선명도 (언샤프 마스크)
    if (u_sharpness > 0.001) {
      vec3 sum = adjust(v_uv + vec2(u_texel.x, 0.0))
               + adjust(v_uv - vec2(u_texel.x, 0.0))
               + adjust(v_uv + vec2(0.0, u_texel.y))
               + adjust(v_uv - vec2(0.0, u_texel.y));
      float a = u_sharpness * 0.6;
      c = c * (1.0 + 4.0 * a) - a * sum;
    }
  }
  c = clamp(c, 0.0, 1.0);
  // 색상별 조정 (전역) → 부분 보정 마스크 (국소) 순서
  c = applySelective(c);
  c = applyMask(c, v_uv);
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

// 셀렉티브 컬러 밴드 — 색상환 60°씩. 순서가 셰이더의 float(i)/6.0과 일치해야 한다.
export const SEL_BANDS = Object.freeze([
  { name: '빨강', css: '#ff3b30' },
  { name: '노랑', css: '#ffd60a' },
  { name: '초록', css: '#34c759' },
  { name: '청록', css: '#40e0d0' },
  { name: '파랑', css: '#3b6dff' },
  { name: '자홍', css: '#ff2d9b' },
]);

export const DEFAULT_PARAMS = Object.freeze({
  exposure: 0, brightness: 0, contrast: 0, highlights: 0, shadows: 0, brilliance: 0,
  temperature: 0, tint: 0, saturation: 0,
  sharpness: 0, vignette: 0, grain: 0,
  // 틸트 시프트: amount 0이면 완전 비활성
  tiltAmount: 0, tiltPos: 50, tiltPosX: 50, tiltWidth: 35, tiltFeather: 30, tiltAngle: 0, tiltShape: 0,
  // 부분 보정 마스크: maskType 0이면 완전 비활성
  maskType: 0, maskPosX: 50, maskPos: 50, maskAngle: 0, maskSize: 40, maskFeather: 50, maskInvert: 0,
  maskExposure: 0, maskContrast: 0, maskHighlights: 0, maskShadows: 0,
  maskSaturation: 0, maskTemperature: 0,
  // 셀렉티브 컬러: 6색 × (색조·채도·휘도) + 공통 범위
  ...Object.fromEntries(SEL_BANDS.flatMap((_, i) =>
    [[`sel${i}Hue`, 0], [`sel${i}Sat`, 0], [`sel${i}Lum`, 0]])),
  selRange: 50,
});

// 마스크 파라미터는 레퍼런스 매칭이 건드리지 않는다 — 매칭은 "전역 슬라이더 조합으로
// 재현 가능한 결과"만 내야 하므로, 후보 적용 시에도 사용자의 마스크는 보존한다.
export const SELECTIVE_KEYS = Object.freeze([
  ...SEL_BANDS.flatMap((_, i) => [`sel${i}Hue`, `sel${i}Sat`, `sel${i}Lum`]),
  'selRange',
]);

export const MASK_KEYS = Object.freeze([
  'maskType', 'maskPosX', 'maskPos', 'maskAngle', 'maskSize', 'maskFeather', 'maskInvert',
  'maskExposure', 'maskContrast', 'maskHighlights', 'maskShadows',
  'maskSaturation', 'maskTemperature',
]);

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
  tiltAmount: v => v / 100,
  tiltPos: v => v / 100,
  tiltPosX: v => v / 100,
  tiltWidth: v => v / 100,
  tiltFeather: v => v / 100,
  tiltAngle: v => v * Math.PI / 180,
  tiltShape: v => v,
  maskType: v => v,
  maskPosX: v => v / 100,
  maskPos: v => v / 100,
  maskAngle: v => v * Math.PI / 180,
  maskSize: v => v / 100,
  maskFeather: v => v / 100,
  maskInvert: v => v,
  maskExposure: v => (v / 100) * 2,   // EV
  maskContrast: v => v / 100,
  maskHighlights: v => v / 100,
  maskShadows: v => v / 100,
  maskSaturation: v => v / 100,
  maskTemperature: v => v / 100,
};

// 셰이더 유니폼 이름이 파라미터 이름과 다른 경우 (mask* → u_m*)
const UNIFORM_NAME = {
  maskExposure: 'u_mExposure', maskContrast: 'u_mContrast',
  maskHighlights: 'u_mHighlights', maskShadows: 'u_mShadows',
  maskSaturation: 'u_mSaturation', maskTemperature: 'u_mTemperature',
};
const uniformFor = k => UNIFORM_NAME[k] || ('u_' + k);

export class Engine {
  constructor(canvas) {
    this.canvas = canvas || document.createElement('canvas');
    // 컨텍스트 복구 시 다시 올려야 하므로 마지막 입력을 들고 있는다
    this._source = null;
    this._lut = identityLUT();
    this._sel = new Float32Array(SEL_BANDS.length * 3);
    this.params = { ...DEFAULT_PARAMS };
    this.width = 0;
    this.height = 0;
    this._setupGL();

    // 모바일 사파리는 탭을 백그라운드로 보내거나 메모리가 부족하면 WebGL 컨텍스트를
    // 회수한다. 기본 동작은 영구 손실(=흰 화면)이므로 막아두고, 복구 신호가 오면
    // 프로그램·텍스처를 다시 만들고 마지막 이미지를 재업로드한다.
    this.canvas.addEventListener('webglcontextlost', e => e.preventDefault());
    this.canvas.addEventListener('webglcontextrestored', () => {
      this._setupGL();
      if (this._source) this.setImage(this._source);
      this.setLUT(this._lut);
      this.render();
    });
  }

  _setupGL() {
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
    for (const name of ['u_image', 'u_lut', 'u_texel', 'u_bypass', 'u_aspect',
      'u_sel[0]', 'u_selRange', 'u_selOn',
      ...Object.keys(SCALE).map(uniformFor)]) {
      this.u[name] = gl.getUniformLocation(prog, name);
    }

    // 이미지 텍스처
    this.imageTex = this._makeTex();
    // LUT 텍스처 (256x1)
    this.lutTex = this._makeTex();
    this.setLUT(this._lut);

    gl.uniform1i(this.u.u_image, 0);
    gl.uniform1i(this.u.u_lut, 1);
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
    this._source = source;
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
    this._lut = lut;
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
    if (!this.width || gl.isContextLost()) return;
    gl.viewport(0, 0, this.width, this.height);
    gl.uniform2f(this.u.u_texel, 1 / this.width, 1 / this.height);
    gl.uniform1f(this.u.u_bypass, bypass ? 1 : 0);
    gl.uniform1f(this.u.u_aspect, this.width / this.height);
    for (const k of Object.keys(SCALE)) {
      gl.uniform1f(this.u[uniformFor(k)], SCALE[k](this.params[k] ?? 0));
    }
    // 셀렉티브 컬러는 배열 유니폼이라 따로 채운다
    let selOn = 0;
    for (let i = 0; i < SEL_BANDS.length; i++) {
      const h = (this.params[`sel${i}Hue`] ?? 0) / 100;
      const s = (this.params[`sel${i}Sat`] ?? 0) / 100;
      const l = (this.params[`sel${i}Lum`] ?? 0) / 100;
      this._sel[i * 3] = h * (30 / 360);  // ±30° 까지 이동
      this._sel[i * 3 + 1] = s;
      this._sel[i * 3 + 2] = l;
      if (h || s || l) selOn = 1;
    }
    gl.uniform3fv(this.u['u_sel[0]'], this._sel);
    gl.uniform1f(this.u.u_selOn, selOn);
    gl.uniform1f(this.u.u_selRange, (this.params.selRange ?? 50) / 100);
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
