(() => {
  const EMIRATE_PLATES = [
    { key: 'abu-dhabi', name: 'Abu Dhabi', code: 'AD', matches: ['abu dhabi', 'abudhabi', 'ابوظبي', 'ابو ظبي'] },
    { key: 'dubai', name: 'Dubai', code: 'DUB', matches: ['dubai', 'دبي'] },
    { key: 'sharjah', name: 'Sharjah', code: 'SHJ', matches: ['sharjah', 'shj', 'الشارقه', 'شارقه'] },
    { key: 'ajman', name: 'Ajman', code: 'AJM', matches: ['ajman', 'ajm', 'عجمان'] },
    { key: 'umm-al-quwain', name: 'Umm Al Quwain', code: 'UAQ', matches: ['umm al quwain', 'umm alquwain', 'uaq', 'ام القيوين', 'ام القوين'] },
    { key: 'fujairah', name: 'Fujairah', code: 'FUJ', matches: ['fujairah', 'fuj', 'الفجيره', 'فجيره'] },
    { key: 'ras-al-khaimah', name: 'Ras Al Khaimah', code: 'RAK', matches: ['ras al khaimah', 'ras alkhaimah', 'rak', 'راس الخيمه', 'راس الخيمة'] },
  ];

  const esc = (value) => String(value ?? '—')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');

  function normalizeLocation(value) {
    return String(value || '')
      .trim()
      .toLowerCase()
      .replace(/[\u064b-\u0652\u0640]/g, '')
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/[‐‑‒–—_/]+/g, ' ')
      .replace(/\s+/g, ' ');
  }

  function emiratePlate(value) {
    const normalized = normalizeLocation(value);
    const match = EMIRATE_PLATES.find((item) => item.matches.some((alias) => (
      normalized === alias || normalized.includes(alias)
    )));
    if (match) return match;
    return {
      key: 'generic',
      name: String(value || '').trim() || 'United Arab Emirates',
      code: normalized ? normalized.replace(/[^a-z0-9]/g, '').slice(0, 3).toUpperCase() : 'UAE',
    };
  }

  function digitsMarkup(number) {
    const digitCount = (String(number).match(/\d/g) || []).length;
    const lengthClass = digitCount > 6
      ? ' plate-digits-xlong'
      : digitCount > 5
        ? ' plate-digits-long'
        : '';
    return `<div class="plate-digits${lengthClass}">${esc(number)}</div>`;
  }

  function plateFace(key, code, number, city) {
    const codeAttr = ` data-length="${String(code).length}"`;
    const numberMarkup = digitsMarkup(number);

    if (key === 'abu-dhabi') {
      // Classic Abu Dhabi long plate: black category code over the grey
      // "AbuDhabi" script, the red calligraphic emblem beside the federal
      // name, and the vehicle number on the right.
      return `<div class="plate-face plate-face-ad">
        <span class="ad-code"${codeAttr}>${esc(code)}</span>
        <img class="ad-wordmark" src="/abu-dhabi-wordmark.png" alt="" draggable="false">
        <img class="ad-emblem" src="/abu-dhabi-emblem.png" alt="" draggable="false">
        <span class="ad-names">
          <span class="ar" lang="ar" dir="rtl">الإمارات</span>
          <span class="en">U.A.E</span>
        </span>
        ${numberMarkup}
      </div>`;
    }

    if (key === 'dubai') {
      return `<div class="plate-face">
        <div class="dxb-left">
          <span class="dxb-word"><i>D</i><i>U</i><i>B</i><i>A</i><i>I</i></span>
          <span class="dxb-code"${codeAttr}>${esc(code)}</span>
        </div>
        ${numberMarkup}
      </div>`;
    }

    if (key === 'sharjah') {
      const hasCode = code !== '—';
      return `<div class="plate-face">
        <div class="shj-code"${codeAttr}>${hasCode ? esc(code) : ''}</div>
        <div class="shj-emirate">
          <span class="ar" lang="ar" dir="rtl">الشارقة</span>
          <span class="shj-mid"><span class="en">U.A.E</span><span class="ar-inline" lang="ar" dir="rtl">ا.ع.م</span></span>
          <span class="en shj-en">SHARJAH</span>
        </div>
        ${numberMarkup}
      </div>`;
    }

    if (key === 'ajman') {
      // Ajman long plate: code letter + number on the left, UAE flag over the
      // coloured AJMAN wordmark on the right (matches the official layout).
      const digitCount = (String(number).match(/\d/g) || []).length;
      const sizeClass = digitCount > 6 ? ' ajm-number-xlong' : digitCount > 5 ? ' ajm-number-long' : '';
      return `<div class="plate-face plate-face-ajman">
        <div class="ajm-number${sizeClass}">
          <span class="ajm-code"${codeAttr}>${esc(code)}</span>
          ${numberMarkup}
        </div>
        <img class="ajm-logo" src="/ajman-flag-wordmark.png" alt="" draggable="false">
      </div>`;
    }

    if (key === 'umm-al-quwain') {
      return `<div class="plate-face">
        <div class="uaq-code"${codeAttr}>${esc(code)}</div>
        <div class="uaq-emirate">
          <span class="uae-flag"><i class="uae-flag-red"></i><span class="uae-flag-stripes"><i></i><i></i><i></i></span></span>
          <span class="ar uaq-name" lang="ar" dir="rtl"><span class="uaq-black">أم</span> <span class="uaq-red">القيوين</span></span>
        </div>
        ${numberMarkup}
      </div>`;
    }

    if (key === 'fujairah') {
      return `<div class="plate-face plate-face-modern">
        <i class="plate-inner-frame"></i>
        <div class="fuj-code"${codeAttr}>${esc(code)}</div>
        <div class="fuj-emirate">
          <span class="ar fuj-name" lang="ar" dir="rtl">الفجيرة</span>
          <span class="fuj-en">U.A.E</span>
        </div>
        ${numberMarkup}
      </div>`;
    }

    if (key === 'ras-al-khaimah') {
      // Ras Al Khaimah long plate: black Arabic calligraphy emblem on the left,
      // then the code letter and number (matches the current RAK series).
      return `<div class="plate-face plate-face-modern plate-face-rak">
        <i class="plate-inner-frame"></i>
        <img class="rak-calligraphy" src="/rak-calligraphy.png" alt="" draggable="false">
        <span class="rak-code"${codeAttr}>${esc(code)}</span>
        ${numberMarkup}
      </div>`;
    }

    return `<div class="plate-face plate-face-generic">
      <div class="gen-code"${codeAttr}>${esc(code)}</div>
      <div class="gen-emirate">
        <span class="ar" lang="ar" dir="rtl">الإمارات</span>
        <span class="en">U.A.E</span>
      </div>
      ${numberMarkup}
    </div>`;
  }

  function plateLogo(plate = {}, city = '') {
    const location = emiratePlate(plate.emirate || plate.city || city);
    const rawCode = String(plate.code ?? '').trim();
    const rawNumber = String(plate.number ?? '').trim();
    const code = rawCode || '—';
    const number = rawNumber || '—';
    const label = `${location.name} plate${code !== '—' ? ` ${code}` : ''}${number !== '—' ? ` ${number}` : ''}`;
    return `<div class="plate-logo plate-${location.key}" role="img" aria-label="${esc(label)}">
      <div class="plate-face-wrap" aria-hidden="true">${plateFace(location.key, code, number, city)}</div>
    </div>`;
  }

  window.SaroPlates = { emiratePlate, plateLogo };
})();
