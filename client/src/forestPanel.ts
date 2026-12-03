// The Forest panel (F3, then Y): how much of each layer and species grows, changed while
// looking at it. The forest round the vehicle is placed again as the sliders move. Kept in
// this browser only; on the dev server "Save to defs" writes it into defs/biomes.json.

import type { VegetationRules } from '@spar/shared';
import { closeButton } from './ui/dom';
import { MOST, noTweaks, storeTweaks, tuneRules, type ForestTweaks } from './vegetation/tweaks';

const LAYER_TITLES: Record<string, string> = {
  trees: 'Trees',
  rocks: 'Rocks',
  debris: 'Stumps and slash',
  shrubs: 'Shrubs',
  ground: 'Grass, sedge and reed',
};

/** Milliseconds a slider rests before the forest is placed again. */
const SETTLE = 250;

export interface ForestPanelActions {
  /** Place the forest again by these multipliers. */
  change(t: ForestTweaks): void;
  /** Keep where the vehicle is for the next load of the page, then load it again. */
  keepPlace(): void;
  reload(): void;
}

export class ForestPanel {
  private tweaks: ForestTweaks;
  private readonly sliders: { kind: 'layers' | 'species'; name: string; input: HTMLInputElement; value: HTMLSpanElement }[] = [];
  private readonly note: HTMLParagraphElement;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly rules: VegetationRules,
    /** Species titles by name, for the labels. */
    titles: Map<string, string>,
    tweaks: ForestTweaks,
    private readonly actions: ForestPanelActions,
  ) {
    this.tweaks = tweaks;
    root.innerHTML = '';
    const title = document.createElement('h2');
    title.textContent = 'Forest';
    root.append(title);
    closeButton(root, () => this.toggle());

    const label = (text: string): void => {
      const div = document.createElement('div');
      div.className = 'label';
      div.textContent = text;
      root.append(div);
    };
    const slider = (kind: 'layers' | 'species', name: string, text: string): void => {
      const row = document.createElement('div');
      row.className = 'row';
      const caption = document.createElement('span');
      caption.className = 'name';
      caption.textContent = text;
      const input = Object.assign(document.createElement('input'), { type: 'range', min: '0', max: String(MOST), step: '0.05' });
      const value = document.createElement('span');
      value.className = 'value';
      row.append(caption, input, value);
      root.append(row);
      input.addEventListener('input', () => {
        const v = Number(input.value);
        if (v === 1) delete this.tweaks[kind][name];
        else this.tweaks[kind][name] = v;
        this.show();
        this.settle();
      });
      input.addEventListener('change', () => input.blur());
      this.sliders.push({ kind, name, input, value });
    };

    label('By layer');
    for (const layer of rules.layers) slider('layers', layer.name, LAYER_TITLES[layer.name] ?? layer.name);
    label('By species');
    const species = [...new Set(rules.rules.map((r) => r.species))].sort((a, b) => (titles.get(a) ?? a).localeCompare(titles.get(b) ?? b));
    for (const name of species) slider('species', name, (titles.get(name) ?? name).replace(/\s*\(.*\)$/, ''));

    const buttons = document.createElement('div');
    buttons.className = 'row buttons';
    const reset = document.createElement('button');
    reset.textContent = 'All back to 1×';
    reset.addEventListener('click', () => {
      reset.blur();
      this.tweaks = noTweaks();
      this.show();
      this.settle(true);
    });
    buttons.append(reset);
    if (import.meta.env.DEV) {
      const save = document.createElement('button');
      save.textContent = 'Save to defs';
      save.addEventListener('click', () => {
        save.blur();
        void this.save();
      });
      buttons.append(save);
    }
    root.append(buttons);

    this.note = document.createElement('p');
    this.note.className = 'hint';
    root.append(this.note);
    this.show();
    // Keys typed in the panel must not drive the vehicle; Y and Escape still close it.
    root.addEventListener('keydown', (e) => {
      if (e.code !== 'KeyY' && e.code !== 'Escape') e.stopPropagation();
    });
  }

  get open(): boolean {
    return this.root.style.display === 'block';
  }

  toggle(): void {
    this.root.style.display = this.open ? 'none' : 'block';
    (document.activeElement as HTMLElement | null)?.blur();
  }

  private show(message?: string): void {
    for (const s of this.sliders) {
      const v = this.tweaks[s.kind][s.name] ?? 1;
      s.input.value = String(v);
      s.value.textContent = `${v.toFixed(2)}×`;
      s.value.classList.toggle('changed', v !== 1);
    }
    this.note.textContent =
      message ??
      `Layer and species multiply. A cell holds one object at most, so past a point more adds nothing. Kept in this browser only${import.meta.env.DEV ? ' until saved' : ''}. Y or Esc closes.`;
  }

  /** Places the forest again once the sliders rest, and keeps the values. */
  private settle(now = false): void {
    if (this.timer) clearTimeout(this.timer);
    const apply = (): void => {
      this.timer = null;
      storeTweaks(this.tweaks);
      this.actions.change(this.tweaks);
    };
    if (now) apply();
    else this.timer = setTimeout(apply, SETTLE);
  }

  /** Writes the chances into defs/biomes.json (dev server only) and loads the page again by them. */
  private async save(): Promise<void> {
    const kept = this.tweaks;
    const biomes = tuneRules(this.rules, kept, true).rules.map((r) => r.biomes);
    // Forgotten here before the file changes: the dev server may load the page again at once,
    // and the new defs must not be multiplied a second time.
    storeTweaks(noTweaks());
    this.actions.keepPlace();
    this.show('Saving…');
    try {
      const res = await fetch('/__spar/forest', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ biomes }) });
      if (!res.ok) throw new Error(await res.text());
    } catch (err) {
      storeTweaks(kept);
      this.show(`Not saved: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    this.show('Saved to defs/biomes.json. Loading again…');
    this.actions.reload();
  }
}
