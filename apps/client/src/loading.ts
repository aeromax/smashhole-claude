import { comedyConfig, names, packs, pickLine } from '@smashhole/shared';

const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s)!;

/** The loading screen is static HTML in index.html (so it shows before any script runs); this drives its tip, bar and text. */
export function showLoading(step: string, frac?: number) {
  const el = $('#loading');
  if (el.classList.contains('done') || !$('#loading-tip').textContent) {
    $('#loading-title').textContent = names.name;
    $('#loading-tip').textContent = pickLine(packs.jokes.tips, comedyConfig.defaultFilth);
  }
  el.hidden = false;
  el.classList.remove('done', 'menu', 'form');
  $('#loading-step').textContent = step;
  if (frac !== undefined) $('#loading-fill').style.width = `${Math.round(Math.min(1, Math.max(0.04, frac)) * 100)}%`;
}

/** Loading is finished: swap the bar for the Single player / Multiplayer menu and wait for a pick. Offline, only single player works. */
export function chooseMode(offline: boolean) {
  const el = $('#loading'), multi = $<HTMLButtonElement>('#pick-multi');
  el.hidden = false;
  el.classList.remove('done', 'form');
  el.classList.add('menu');
  multi.disabled = offline;
  multi.title = offline ? 'The server is unreachable' : '';
  $('#pick-single').focus();
  return new Promise<'single' | 'multi'>((resolve) => {
    $('#loading-menu').onclick = (e) => {
      const pick = (e.target as HTMLElement).closest('button')?.dataset.pick;
      if (pick === 'single' || pick === 'multi') { el.classList.remove('menu'); resolve(pick); }
    };
  });
}

export function hideLoading() {
  const el = $('#loading');
  el.classList.add('done');
  setTimeout(() => { if (el.classList.contains('done')) el.hidden = true; }, 450);
}
