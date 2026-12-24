/**
 * Inline, render-blocking, static (no user input). Before first paint it:
 * - turns on lite mode for low-end devices, Data Saver and slow networks
 *   (or when the student chose it in Settings): no 3D fort, no blur, no
 *   starting screen;
 * - applies focus mode and reading mode if the student turned them on;
 * - plays the starting screen once per browser session.
 */
export const PERFORMANCE_KEY = 'jt-performance';

export const introInitScript =
  `(function(){var d=document.documentElement;try{` +
  `var p=localStorage.getItem('${PERFORMANCE_KEY}');var n=navigator,c=n.connection||{};` +
  `var weak=(n.deviceMemory&&n.deviceMemory<=4)||(n.hardwareConcurrency&&n.hardwareConcurrency<=4)||c.saveData||(/^(slow-2g|2g)$/.test(c.effectiveType||''));` +
  `if(p==='"lite"'||(p!=='"full"'&&weak))d.classList.add('lite');` +
  `if(localStorage.getItem('jt-calm'))d.classList.add('calm');if(localStorage.getItem('jt-reading'))d.classList.add('reading');` +
  `var s=sessionStorage;if(s.getItem('jt-intro')||d.classList.contains('lite'))d.classList.add('intro-done');else s.setItem('jt-intro','1');` +
  `}catch(e){d.classList.add('intro-done');}})();`;
