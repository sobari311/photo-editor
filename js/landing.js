/* Landing motion — GSAP 3 + ScrollTrigger
   Paradigms: scrubbing text reveal, sticky card stacking,
   scroll scale/fade on media, hero intro timeline. */

(function () {
  'use strict';

  var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var hasGSAP = typeof window.gsap !== 'undefined';

  /* ---------- accordion: click to open (touch + keyboard friendly) ---------- */
  var panels = Array.prototype.slice.call(document.querySelectorAll('.acc-panel'));
  panels.forEach(function (panel) {
    panel.setAttribute('tabindex', '0');
    var open = function () {
      panels.forEach(function (p) { p.classList.remove('is-open'); });
      panel.classList.add('is-open');
    };
    panel.addEventListener('click', open);
    panel.addEventListener('focus', open);
    panel.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
    });
  });

  /* ---------- nav elevation ---------- */
  var nav = document.getElementById('nav');
  var onScroll = function () {
    if (!nav) return;
    nav.classList.toggle('is-stuck', window.scrollY > 40);
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  /* ---------- split manifesto into words (needed even without GSAP) ---------- */
  var manifesto = document.getElementById('manifesto');
  var words = [];
  if (manifesto) {
    var source = manifesto.textContent.trim().split(/\s+/);
    manifesto.textContent = '';
    source.forEach(function (w, i) {
      var span = document.createElement('span');
      span.className = 'word';
      span.textContent = w;
      manifesto.appendChild(span);
      if (i < source.length - 1) manifesto.appendChild(document.createTextNode(' '));
      words.push(span);
    });
  }

  if (reduced || !hasGSAP) {
    // No motion: make everything visible and stop here.
    words.forEach(function (w) { w.style.opacity = 1; });
    document.querySelectorAll('.reveal').forEach(function (el) {
      el.style.opacity = 1;
      el.style.transform = 'none';
    });
    return;
  }

  gsap.registerPlugin(ScrollTrigger);

  /* ---------- hero intro ---------- */
  var tl = gsap.timeline({ defaults: { ease: 'power3.out' } });
  tl.from('.nav', { y: -22, opacity: 0, duration: .7 })
    .from('.hero-title .line', { yPercent: 108, opacity: 0, duration: 1.05, stagger: .1 }, '-=.35')
    .from('.hero-sub', { y: 22, opacity: 0, duration: .8 }, '-=.6')
    .from('.hero-actions .btn', { y: 18, opacity: 0, duration: .65, stagger: .09 }, '-=.5')
    .from('.hero-figure-inner', {
      scale: .86, opacity: 0, rotate: -8, duration: 1.25, ease: 'power4.out'
    }, '-=1.0');

  // hero image drifts on scroll
  gsap.to('.hero-figure-inner', {
    yPercent: -12,
    ease: 'none',
    scrollTrigger: { trigger: '.hero', start: 'top top', end: 'bottom top', scrub: .6 }
  });

  /* ---------- bento reveal: scale up in, darken/fade out ---------- */
  gsap.utils.toArray('.reveal').forEach(function (el) {
    gsap.fromTo(el,
      { opacity: 0, y: 30, scale: .965 },
      {
        opacity: 1, y: 0, scale: 1, duration: .95, ease: 'power3.out',
        scrollTrigger: { trigger: el, start: 'top 88%', once: true }
      }
    );
  });

  gsap.utils.toArray('.cell-media img').forEach(function (img) {
    gsap.fromTo(img,
      { scale: 1.12 },
      {
        scale: 1, ease: 'none',
        scrollTrigger: { trigger: img, start: 'top bottom', end: 'bottom top', scrub: .8 }
      }
    );
  });

  /* ---------- scrubbing text reveal ---------- */
  if (words.length) {
    gsap.to(words, {
      opacity: 1,
      ease: 'none',
      stagger: 1,
      scrollTrigger: {
        trigger: '.manifesto-chapter',
        start: 'top 72%',
        end: 'bottom 68%',
        scrub: .5
      }
    });
  }

  /* ---------- card stacking ---------- */
  var cards = gsap.utils.toArray('.stack-card');
  cards.forEach(function (card, i) {
    // entry
    gsap.fromTo(card,
      { y: 70, opacity: 0 },
      {
        y: 0, opacity: 1, duration: .9, ease: 'power3.out',
        scrollTrigger: { trigger: card, start: 'top 90%', once: true }
      }
    );
    // the card beneath shrinks and dims as the next one lands on it
    if (i < cards.length - 1) {
      gsap.to(card, {
        scale: .93,
        filter: 'brightness(.6)',
        ease: 'none',
        scrollTrigger: {
          trigger: cards[i + 1],
          start: 'top 88%',
          end: 'top 24%',
          scrub: .6
        }
      });
    }
  });

  /* ---------- cta chapter lift ---------- */
  gsap.from('.cta-inner > *', {
    y: 34, opacity: 0, duration: .85, stagger: .1, ease: 'power3.out',
    scrollTrigger: { trigger: '.cta', start: 'top 82%', once: true }
  });

  ScrollTrigger.refresh();

  /* ---------- safety net ----------
     GSAP hides intro/reveal targets on the first frame. If requestAnimationFrame
     never ticks (background tab, throttled webview, restricted embed), those
     elements would stay invisible. Detect a dead ticker and snap to end state so
     content is always readable. Scrub-driven decoration is left untouched. */
  var rafAlive = false;
  requestAnimationFrame(function () { rafAlive = true; });
  setTimeout(function () {
    if (rafAlive) return;
    tl.progress(1);
    gsap.set('.reveal', { opacity: 1, y: 0, scale: 1 });
    gsap.set('.cta-inner > *', { opacity: 1, y: 0 });
    gsap.set('.stack-card', { opacity: 1, y: 0 });
    if (words.length) gsap.set(words, { opacity: 1 });
  }, 1500);
})();
