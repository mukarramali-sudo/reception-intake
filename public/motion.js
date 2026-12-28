(() => {
  const body = document.body;
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const revealSelectors = [
    '.hero-copy > *',
    '.hero-art',
    '.summary-section',
    '.stat-card',
    '.workspace-section',
    '.queue-panel',
    '.queue-record',
    '.selected-intake-panel',
    '.details-panel',
    '.selected-fact',
    '.photo-card',
    '.workflow-status-row',
    '.rhythm-section',
    '.rhythm-card',
    '.saro-footer',
    '.login-brand',
    '.login-card',
    '.login-footer',
    '.customer-brand',
    '.customer-status',
    '.customer-card',
    '.customer-timeline',
    '.timeline-row',
    '.customer-footnote',
    '.driver-topbar',
    '.driver-intro',
    '.driver-ready',
  ];

  body.classList.add('motion-enabled');

  const observer = !reduceMotion && 'IntersectionObserver' in window
    ? new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) entry.target.classList.add('motion-visible');
      });
    }, { threshold: 0.05, rootMargin: '0px 0px -5% 0px' })
    : null;

  function registerReveals() {
    const elements = document.querySelectorAll(revealSelectors.join(','));
    elements.forEach((element, index) => {
      if (!element.classList.contains('motion-reveal')) {
        element.classList.add('motion-reveal');
        element.style.setProperty('--motion-delay', `${Math.min(index % 6, 5) * 70}ms`);
        if (observer) observer.observe(element);
        else element.classList.add('motion-visible');
      }
    });
  }

  registerReveals();
  new MutationObserver(registerReveals).observe(body, { childList: true, subtree: true });

  const heroArt = document.querySelector('.hero-art');
  let frame = 0;
  window.addEventListener('scroll', () => {
    if (!heroArt || reduceMotion || frame) return;
    frame = window.requestAnimationFrame(() => {
      const offset = Math.min(window.scrollY * 0.08, 58);
      heroArt.style.transform = `translate3d(0, ${offset}px, 0)`;
      frame = 0;
    });
  }, { passive: true });

  document.addEventListener('click', (event) => {
    const link = event.target.closest?.('a');
    if (!link || reduceMotion || event.defaultPrevented) return;
    if (link.target || link.hasAttribute('download') || link.dataset.noTransition !== undefined) return;
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin || url.pathname.startsWith('/api/') || url.hash) return;
    event.preventDefault();
    body.classList.add('page-exit');
    window.setTimeout(() => { location.assign(url.href); }, 240);
  }, true);
})();
