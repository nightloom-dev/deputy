/** The pause in the header. Its name says what a press does next, so it is no switch that is on or off. */
export function pauseButton(pause: (on: boolean) => void): void {
  const button = document.querySelector<HTMLButtonElement>('[data-pause]');
  button?.addEventListener('click', () => {
    const on = button.toggleAttribute('data-paused');
    button.title = on ? 'Resume motion' : 'Pause motion';
    button.setAttribute('aria-label', button.title);
    pause(on);
  });
}
