import { Journey } from '../ride/journey.ts';
import { pauseButton } from '../ride/pause.ts';

const journey = new Journey(document.querySelector<HTMLElement>('[data-journey]')!, document.querySelector('[data-clock]'));

for (const link of document.querySelectorAll('[data-skip]')) {
  link.addEventListener('click', (event) => {
    event.preventDefault();
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: journey.arrival, behavior: calm ? 'auto' : 'smooth' });
    // Whoever came with the keyboard goes on reading from there.
    document.getElementById('arrival')?.focus({ preventScroll: true });
  });
}

pauseButton((on) => { journey.paused = on; });

if (import.meta.env.DEV) Object.assign(window, { journey });
