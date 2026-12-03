// The Forest panel (F3, then Y): how much of each layer and species grows, and how far trees
// keep from roads, tracks and paths, changed while looking at it. The forest round the vehicle
// is placed again as the sliders move. Kept in this browser only; on the dev server "Save to
// defs" writes it into defs/biomes.json and defs/roadside.json.

import type { Roadside, VegetationRules } from '@spar/shared';
import { closeButton } from './ui/dom';
import { MOST, MOST_VERGE, noTweaks, storeTweaks, tuneRoadside, tuneRules, type ForestTweaks } from './vegetation/tweaks';
import { vergeOf } from './vegetation/verges';

const LAYER_TITLES: Record<string, string> = {
  trees: 'Trees',
  rocks: 'Rocks',
  debris: 'Stumps and slash',
  shrubs: 'Shrubs',
  ground: 'Grass, sedge and reed',
};

/** The verge sliders, each shown in metres for a common kind of way in its group. */
const VERGE_SLIDERS: [group: string, title: string, shownBy: string][] = [
  ['roads', 'Roads', 'tertiary'],
  ['tracks', 'Tracks', 'track'],
  ['paths', 'Paths', 'path'],
];

type Kind = keyof ForestTweaks;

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
  private readonly sliders: { kind: Kind; name: string; input: HTMLInputElement; value: HTMLSpanElement; text: (v: number) => string }[] = [];
  private readonly note: HTMLParagraphElement;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly rules: VegetationRules,
    private readonly roadside: Roadside,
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
    const times = (v: number): string => `${v.toFixed(2)}×`;
    const slider = (kind: Kind, name: string, title: string, text = times): void => {
      const row = document.createElement('div');
      row.className = 'row';
      const caption = document.createElement('span');
      caption.className = 'name';
      caption.textContent = title;
      const input = Object.assign(document.createElement('input'), { type: 'range', min: '0', max: String(kind === 'verges' ? MOST_VERGE : MOST), step: '0.05' });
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
      this.sliders.push({ kind, name, input, value, text });
    };

    label('By layer');
    for (const layer of rules.layers) slider('layers', layer.name, LAYER_TITLES[layer.name] ?? layer.name);
    label('Trees kept back from');
    for (const [group, title, kind] of VERGE_SLIDERS) {
      const metres = vergeOf(roadside, kind);
      slider('verges', group, title, (v) => `${(metres * v).toFixed(1)} m`);
    }
    const about = document.createElement('p');
    about.className = 'hint';
    about.textContent = `From the edge of a tertiary road, a track, a footpath; the others in each group grow and shrink with them. Only young trees out to ${roadside.young}× as far.`;
    root.append(about);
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
      s.value.textContent = s.text(v);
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

  /** Writes the chances and verges into defs/ (dev server only) and loads the page again by them. */
  private async save(): Promise<void> {
    const kept = this.tweaks;
    const biomes = tuneRules(this.rules, kept, true).rules.map((r) => r.biomes);
    const roadside = tuneRoadside(this.roadside, kept, true);
    // Forgotten here before the file changes: the dev server may load the page again at once,
    // and the new defs must not be multiplied a second time.
    storeTweaks(noTweaks());
    this.actions.keepPlace();
    this.show('Saving…');
    try {
      const res = await fetch('/__spar/forest', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ biomes, roadside }) });
      if (!res.ok) throw new Error(await res.text());
    } catch (err) {
      storeTweaks(kept);
      this.show(`Not saved: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    this.show('Saved to defs/. Loading again…');
    this.actions.reload();
  }
}
