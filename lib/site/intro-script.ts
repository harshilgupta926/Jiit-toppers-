/**
 * Inline, render-blocking, static (no user input). Before first paint it:
 * - turns on lite mode for low-end devices, Data Saver and slow networks
 *   (or when the student chose it in Settings): no 3D fort, no blur, no
 *   starting screen;
 * - applies focus mode and reading mode if the student turned them on;
 * - plays the starting screen once per browser session, unless the student asked
 *   for less movement.
 */
export const PERFORMANCE_KEY = 'jt-performance';

/** The longest the starting screen may keep a student waiting for its pictures. */
const INTRO_WAIT_MS = 850;

export const introInitScript =
  `(function(){var d=document.documentElement;try{` +
  `var p=localStorage.getItem('${PERFORMANCE_KEY}');var n=navigator,c=n.connection||{};` +
  `var weak=(n.deviceMemory&&n.deviceMemory<=2)||(n.hardwareConcurrency&&n.hardwareConcurrency<=2)||c.saveData||(/^(slow-2g|2g)$/.test(c.effectiveType||''));` +
  `if(p==='"lite"'||(p!=='"full"'&&weak))d.classList.add('lite');` +
  `if(localStorage.getItem('jt-calm'))d.classList.add('calm');if(localStorage.getItem('jt-reading'))d.classList.add('reading');` +
  `var s=sessionStorage;if(matchMedia('(max-width: 720px)').matches||s.getItem('jt-intro')||d.classList.contains('lite')||matchMedia('(prefers-reduced-motion: reduce)').matches)d.classList.add('intro-done');` +
  // Hold the starting screen on black until its pictures are ready; on a slow line, go straight to the page.
  `else{s.setItem('jt-intro','1');d.classList.add('intro-wait');` +
  `var t=matchMedia('(max-aspect-ratio: 3/4)').matches?'-tall':'',left=3,go=function(c){d.classList.remove('intro-wait');if(c)d.classList.add(c);};` +
  `var late=setTimeout(function(){go('intro-done');},${INTRO_WAIT_MS});` +
  `['gate'+t,'door','dawn'+t].forEach(function(f){var i=new Image();i.fetchPriority='high';i.src='/intro/'+f+'.webp';` +
  `i.decode().then(function(){if(!--left){clearTimeout(late);go();}},function(){clearTimeout(late);go('intro-done');});});}` +
  `}catch(e){d.classList.add('intro-done');}})();`;
