import { esc } from './ui.ts';

export interface PickItem { id: string; name: string; blurb: string; image?: string }
export interface PickerOpts {
  /** "Choose mode", "Choose map", "Choose car". */
  title: string;
  /** "1 / 3"; empty hides it. */
  step: string;
  items: PickItem[];
  /** Selected on open. */
  initial?: string;
  /** Extra HTML under the blurb (the car stat bars). */
  info?(item: PickItem): string;
  /** Replaces the image stage (the car turntable). */
  stage?(host: HTMLElement): { show(item: PickItem): void; dispose(): void };
}

/** Full-screen carousel: big stage, name and blurb on the left, thumbnails along the bottom. Resolves the chosen id, or null on Back/Esc. */
export function openPicker(o: PickerOpts): Promise<string | null> {
  const items = o.items;
  let i = Math.max(0, items.findIndex((it) => it.id === o.initial));

  const el = document.createElement('div');
  el.className = 'picker';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', o.title);
  el.innerHTML = `<header><h2>${esc(o.title)}</h2>${o.step ? `<span class="step">${esc(o.step)}</span>` : ''}</header>
    <div class="body">
      <section class="info"><h3></h3><p class="blurb"></p><div class="extra"></div><button data-act="choose">Select</button></section>
      <div class="stage"></div>
    </div>
    <nav class="strip" aria-label="${esc(o.title)}">
      <button class="ghost flip" data-go="-1" aria-label="Previous">‹</button>
      <div class="thumbs">${items.map((it, n) => `<button class="thumb" data-n="${n}">${it.image ? `<img src="${esc(it.image)}" alt="" />` : ''}<span>${esc(it.name)}</span></button>`).join('')}</div>
      <button class="ghost flip" data-go="1" aria-label="Next">›</button>
    </nav>
    <footer><button class="ghost" data-act="choose"><kbd>Enter</kbd> Select</button><button class="ghost" data-act="back"><kbd>Esc</kbd> Back</button><span><kbd>←</kbd><kbd>→</kbd> Browse</span></footer>`;
  document.body.append(el);
  const q = <T extends HTMLElement>(s: string) => el.querySelector<T>(s)!;
  const stageEl = q('.stage');
  const thumbs = [...el.querySelectorAll<HTMLButtonElement>('.thumb')];

  // The image stage: the name sits behind the picture, so a missing or broken image still reads as something.
  const stage = o.stage?.(stageEl) ?? (() => {
    stageEl.innerHTML = '<div class="art"><span class="fallback"></span><img alt="" /></div>';
    const img = stageEl.querySelector('img')!;
    img.onerror = () => { img.hidden = true; };
    return {
      show(it: PickItem) {
        stageEl.querySelector('.fallback')!.textContent = it.name;
        img.hidden = !it.image;
        if (it.image) img.src = it.image; else img.removeAttribute('src');
      },
      dispose() {},
    };
  })();

  const show = () => {
    const it = items[i]!;
    q('h3').textContent = it.name;
    q('.blurb').textContent = it.blurb;
    q('.extra').innerHTML = o.info?.(it) ?? '';
    thumbs.forEach((t, n) => t.setAttribute('aria-pressed', String(n === i)));
    thumbs[i]!.scrollIntoView({ block: 'nearest', inline: 'center' });
    stage.show(it);
  };
  const go = (d: number) => { i = (i + d + items.length) % items.length; show(); };
  show();
  q<HTMLButtonElement>('.info [data-act=choose]').focus();

  return new Promise((resolve) => {
    const close = (id: string | null) => {
      removeEventListener('keydown', keys, true);
      stage.dispose();
      el.remove();
      resolve(id);
    };
    // Capture phase: arrows, Enter and Esc belong to the picker while it's open, not to driving or settings.
    const keys = (e: KeyboardEvent) => {
      const act = ({ ArrowLeft: () => go(-1), ArrowRight: () => go(1), Enter: () => close(items[i]!.id), Escape: () => close(null) } as Record<string, () => void>)[e.key];
      if (!act) return;
      e.preventDefault();
      e.stopPropagation();
      act();
    };
    addEventListener('keydown', keys, true);
    el.onclick = (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b) return;
      if (b.dataset.go) go(Number(b.dataset.go));
      else if (b.dataset.n) { const n = Number(b.dataset.n); if (n === i) close(items[i]!.id); else { i = n; show(); } }
      else if (b.dataset.act === 'choose') close(items[i]!.id);
      else if (b.dataset.act === 'back') close(null);
    };
    // Swipe the stage to browse.
    let x0 = 0;
    stageEl.onpointerdown = (e) => { x0 = e.clientX; };
    stageEl.onpointerup = (e) => { const dx = e.clientX - x0; if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1); };
  });
}
