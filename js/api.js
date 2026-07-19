// 레퍼런스 매칭 — Claude API 모드 (브라우저 직접 호출)
// 사용자가 설정에 입력한 API 키를 사용한다.

const MODEL = 'claude-sonnet-5';
const PARAM_KEYS = [
  'exposure', 'brightness', 'contrast', 'highlights', 'shadows', 'brilliance',
  'temperature', 'tint', 'saturation', 'sharpness', 'vignette', 'grain',
];

const SCHEMA = {
  type: 'object',
  properties: {
    candidates: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          tag: { type: 'string' },
          ...Object.fromEntries(PARAM_KEYS.map(k => [k, { type: 'integer' }])),
        },
        required: ['name', 'tag', ...PARAM_KEYS],
        additionalProperties: false,
      },
    },
  },
  required: ['candidates'],
  additionalProperties: false,
};

const PROMPT = `당신은 사진 색보정 전문가입니다. 첫 번째 이미지는 사용자가 편집하려는 "원본 사진"이고, 두 번째 이미지는 사용자가 느낌을 따라가고 싶어하는 "레퍼런스 이미지"입니다.

원본 사진에 아래 슬라이더 조정만 적용해서 레퍼런스 이미지의 전체적인 무드(색감, 밝기, 대비, 톤)와 비슷하게 만들어야 합니다. 물체를 지우거나 내용을 바꾸는 것이 아니라, 전역 색보정만 가능합니다. 레퍼런스가 그림이라면 질감이 아니라 색·톤의 무드만 따라갑니다.

슬라이더 목록 (모두 정수):
- exposure: 노출, -100~100 (100 = +2EV)
- brightness: 밝기, -100~100
- contrast: 대비, -100~100
- highlights: 하이라이트, -100~100
- shadows: 섀도우, -100~100
- brilliance: 휘도(섀도우 리프트+하이라이트 압축), -100~100
- temperature: 색온도, -100(차갑게)~100(따뜻하게)
- tint: 틴트, -100(마젠타)~100(그린)
- saturation: 채도, -100~100
- sharpness: 선명도, 0~100
- vignette: 비네트, 0~100
- grain: 필름 그레인, 0~100

서로 다른 강도/성격의 후보를 정확히 3개 만드세요:
1) 레퍼런스에 최대한 충실한 매칭
2) 색감 위주 매칭 (밝기·대비는 원본에 가깝게 유지)
3) 은은한 매칭 (원본 느낌을 살리며 절반 정도만)

각 후보에 짧은 한국어 name(6자 이내)과 tag(한 줄 설명)를 붙이세요. 원본의 피사체가 부자연스러워지지 않게(예: 인물 피부톤 왜곡) 극단값은 피하세요.`;

function dataUrlToBlock(dataUrl) {
  const [head, data] = dataUrl.split(',');
  const mediaType = head.match(/data:(.*?);/)[1];
  return {
    type: 'image',
    source: { type: 'base64', media_type: mediaType, data },
  };
}

// srcDataUrl/refDataUrl: JPEG dataURL (축소본), comment: 사용자 코멘트
export async function claudeMatch({ srcDataUrl, refDataUrl, comment, apiKey }) {
  let userText = PROMPT;
  if (comment && comment.trim()) {
    userText += `\n\n사용자 코멘트(가장 우선으로 반영할 것):\n"${comment.trim()}"`;
  }

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 4000,
      output_config: { format: { type: 'json_schema', schema: SCHEMA } },
      messages: [{
        role: 'user',
        content: [
          dataUrlToBlock(srcDataUrl),
          dataUrlToBlock(refDataUrl),
          { type: 'text', text: userText },
        ],
      }],
    }),
  });

  if (!res.ok) {
    let msg = `API 오류 (${res.status})`;
    try {
      const err = await res.json();
      if (err?.error?.message) msg += `: ${err.error.message}`;
    } catch { /* ignore */ }
    if (res.status === 401) msg = 'API 키가 유효하지 않습니다. 설정에서 키를 확인해주세요.';
    throw new Error(msg);
  }

  const json = await res.json();
  if (json.stop_reason === 'refusal') {
    throw new Error('요청이 안전상의 이유로 거절되었습니다.');
  }
  const text = json.content?.find(b => b.type === 'text')?.text;
  if (!text) throw new Error('API 응답에서 결과를 찾지 못했습니다.');

  const parsed = JSON.parse(text);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(v) || 0)));
  return parsed.candidates.slice(0, 3).map((c, i) => {
    const params = {};
    for (const k of PARAM_KEYS) {
      const lo = ['sharpness', 'vignette', 'grain'].includes(k) ? 0 : -100;
      params[k] = clamp(c[k], lo, 100);
    }
    return {
      name: c.name || `후보 ${i + 1}`,
      tag: c.tag || '',
      params,
    };
  });
}
