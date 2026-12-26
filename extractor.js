const VISION_PROVIDER = (process.env.VISION_PROVIDER || 'openrouter').trim().toLowerCase();
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const VISION_API_KEY = (process.env.VISION_API_KEY || '').trim();
const USE_GEMINI = VISION_PROVIDER === 'gemini' || Boolean(GEMINI_API_KEY);
const VISION_BASE_URL = (process.env.VISION_BASE_URL
  || (USE_GEMINI ? 'https://generativelanguage.googleapis.com/v1beta/openai' : 'https://api.openai.com/v1')
).replace(/\/+$/, '');
const VISION_MODEL = process.env.VISION_MODEL || (USE_GEMINI ? 'gemini-2.5-flash' : 'gpt-4o-mini');

const SYSTEM_PROMPT = `
You extract structured data from UAE vehicle registration cards called a Mulkiya.
Return only valid JSON. Never use markdown fences or commentary.
Do not guess. Use null when a value is not visible or is uncertain.
Arabic names and emirates may be transliterated into English, but preserve Arabic text
when it is clearly legible. Keep rawText short.
`;

const MULKIYA_PROMPT = `
Read both images of the same UAE vehicle registration card (Mulkiya). The first image
is the FRONT and the second image is the BACK. Use both sides together: the front
usually contains the owner and plate, while the back usually contains vehicle,
chassis, and registration fields. Return exactly this shape:
{
  "plate": {
    "number": string|null,
    "code": string|null,
    "emirate": string|null,
    "category": string|null
  },
  "owner": {
    "nameEn": string|null,
    "nameAr": string|null,
    "trafficFileNo": string|null
  },
  "vehicle": {
    "make": string|null,
    "model": string|null,
    "year": number|null,
    "color": string|null,
    "bodyType": string|null,
    "vin": string|null,
    "engineNo": string|null,
    "chassisNo": string|null
  },
  "registration": {
    "issueDate": string|null,
    "expiryDate": string|null,
    "registrationNo": string|null
  },
  "confidence": number|null,
  "rawText": string
}

Rules:
- Separate the plate code from the plate number.
- UAE emirates include Dubai, Abu Dhabi, Sharjah, Ajman, Umm Al Quwain,
  Fujairah, and Ras Al Khaimah.
- A VIN/chassis number should only be returned when it is legible.
- Dates should use YYYY-MM-DD when unambiguous.
- The entire response must begin with { and end with }. Do not use markdown fences,
  headings, explanations, or text outside the JSON object.
`;

const MULKIYA_VERIFY_PROMPT = (expectedSide) => `
Look at this single camera image and identify the document inside the frame.
Return exactly this JSON object:
{
  "isMulkia": boolean,
  "side": "front"|"back"|"other",
  "allCornersVisible": boolean,
  "confidence": number,
  "reason": string
}

This is a UAE vehicle registration card (Mulkiya) checker. Set isMulkia to true
when the visible document is clearly a UAE vehicle registration card, not an
Emirates ID, driving licence, bank card, passport, phone screen, paper, or random
object. The expected side is ${expectedSide}.

Classify the side by the fields that are visible, not by the card title or color:
- FRONT: owner name, traffic/plate number, plate code, or owner information.
- BACK: vehicle make/model/year, chassis or VIN, engine number, registration
  dates, or other vehicle-detail fields.
If vehicle-detail fields are visible, call it BACK even if the header says
"vehicle registration". If owner/plate fields are visible, call it FRONT.
Set side to other only when those fields cannot be read because of glare, blur,
or angle. Set allCornersVisible to true only when all four outer corners of the
physical card are visible in the image with no edge cropped out or hidden. The
saved image contains the complete camera frame but does not contain the on-screen
guide overlay, so judge only the physical card itself. A card with a visible
background margin on all four sides counts as true even if the corners are
rounded, lightly colored, or not sharply outlined. Set it false only when a
corner is visibly cut off, covered, or the card edge cannot be seen at all.
Do not guess that another card is a Mulkiya. Return only JSON, without markdown
or explanation outside it.
`;

function objectOrEmpty(value) {
  return value && typeof value === 'object' ? value : {};
}

function parseJsonContent(content) {
  if (content && typeof content === 'object' && !Array.isArray(content)) return content;
  const text = Array.isArray(content)
    ? content.map((part) => {
      if (typeof part === 'string') return part;
      return part?.text || part?.content || '';
    }).join('').trim()
    : String(content || '').trim();
  const cleaned = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new Error('The vision model did not return valid JSON.');
  }
}

async function callGemini(dataUrls, prompt, maxTokens) {
  const response = await fetch(
    'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${GEMINI_API_KEY}`,
      },
      body: JSON.stringify({
        model: VISION_MODEL,
        temperature: 0,
        max_tokens: maxTokens,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              ...dataUrls.flatMap((dataUrl, index) => [
                { type: 'text', text: `MULKIYA ${index === 0 ? 'FRONT' : 'BACK'} IMAGE` },
                { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } },
              ]),
            ],
          },
        ],
      }),
    },
  );
  const body = await response.text();
  if (!response.ok) {
    const error = new Error(`Gemini vision API error (${response.status}).`);
    error.status = 502;
    error.details = body.slice(0, 500);
    throw error;
  }
  let parsed;
  try {
    const payload = JSON.parse(body);
    const message = payload.choices?.[0]?.message || {};
    const content = message.content || message.reasoning_content;
    parsed = parseJsonContent(content);
  } catch (error) {
    if (error.message === 'The vision model did not return valid JSON.') throw error;
    const parseError = new Error('Gemini did not return valid JSON.');
    parseError.status = 502;
    throw parseError;
  }
  return objectOrEmpty(parsed);
}

async function callVision(dataUrls, prompt = MULKIYA_PROMPT, maxTokens = 3000) {
  if (USE_GEMINI) {
    if (!GEMINI_API_KEY) {
      const error = new Error('GEMINI_API_KEY is not configured.');
      error.status = 503;
      throw error;
    }
    return callGemini(dataUrls, prompt, maxTokens);
  }
  if (!VISION_API_KEY) {
    const error = new Error('VISION_API_KEY is not configured.');
    error.status = 503;
    throw error;
  }

  const response = await fetch(`${VISION_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    Authorization: `Bearer ${VISION_API_KEY}`,
    },
    body: JSON.stringify({
      model: VISION_MODEL,
      temperature: 0,
      max_tokens: 1400,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
             { type: 'text', text: prompt },
            ...dataUrls.flatMap((dataUrl, index) => [
              { type: 'text', text: `MULKIYA ${index === 0 ? 'FRONT' : 'BACK'} IMAGE` },
              { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } },
            ]),
          ],
        },
      ],
    }),
  });

  const body = await response.text();
  if (!response.ok) {
    const error = new Error(`Vision API error (${response.status}).`);
    error.status = 502;
    error.details = body.slice(0, 500);
    throw error;
  }

  let parsed;
  try {
    const json = JSON.parse(body);
    const content = json.choices?.[0]?.message?.content;
    parsed = parseJsonContent(content);
  } catch {
    const error = new Error('The vision model did not return valid JSON.');
    error.status = 502;
    throw error;
  }

  return objectOrEmpty(parsed);
}

async function extractMulkia(frontDataUrl, backDataUrl) {
  const dataUrls = [frontDataUrl, backDataUrl].filter(Boolean);
  if (!dataUrls.length) {
    const error = new Error('Both Mulkiya images are required.');
    error.status = 400;
    throw error;
  }
  const raw = await callVision(dataUrls, MULKIYA_PROMPT, 3000);
  const plate = objectOrEmpty(raw.plate);
  const owner = objectOrEmpty(raw.owner);
  const vehicle = objectOrEmpty(raw.vehicle);
  const registration = objectOrEmpty(raw.registration);

  return {
    mode: 'mulkia',
    plate: {
      number: plate.number || null,
      code: plate.code || null,
      emirate: plate.emirate || null,
      category: plate.category || null,
    },
    owner: {
      nameEn: owner.nameEn || null,
      nameAr: owner.nameAr || null,
      trafficFileNo: owner.trafficFileNo || null,
    },
    vehicle: {
      make: vehicle.make || null,
      model: vehicle.model || null,
      year: vehicle.year || null,
      color: vehicle.color || null,
      bodyType: vehicle.bodyType || null,
      vin: vehicle.vin || null,
      engineNo: vehicle.engineNo || null,
      chassisNo: vehicle.chassisNo || null,
    },
    registration: {
      issueDate: registration.issueDate || null,
      expiryDate: registration.expiryDate || null,
      registrationNo: registration.registrationNo || null,
    },
    confidence: typeof raw.confidence === 'number' ? raw.confidence : null,
    rawText: typeof raw.rawText === 'string' ? raw.rawText : '',
    meta: {
      model: VISION_MODEL,
      providerBaseUrl: VISION_BASE_URL,
      provider: USE_GEMINI ? 'gemini' : VISION_PROVIDER,
      sidesRead: dataUrls.length,
    },
  };
}

async function verifyMulkia(dataUrl, expectedSide = 'front') {
  const side = expectedSide === 'back' ? 'back' : 'front';
  const raw = await callVision([dataUrl], MULKIYA_VERIFY_PROMPT(side), 350);
  const detectedSide = ['front', 'back', 'other'].includes(raw.side) ? raw.side : 'other';
  const allCornersVisible = raw.allCornersVisible === true;
  const confidence = typeof raw.confidence === 'number'
    ? Math.max(0, Math.min(1, raw.confidence))
    : null;
  return {
    // A front image must never be accepted as the back (or vice versa).
    // Unknown-side images are rejected so the same side cannot be saved twice.
    isMulkia: raw.isMulkia === true,
    allCornersVisible,
    accepted: raw.isMulkia === true && allCornersVisible && detectedSide === side,
    side: detectedSide,
    confidence,
    reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 160) : '',
  };
}

module.exports = { extractMulkia, verifyMulkia };
