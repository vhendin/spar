import * as THREE from 'three/webgpu';
import type { RegionIndex, Roadside, SeasonState, Species, VegetationRules } from '@spar/shared';
import { ROADSIDE, RULES, SPECIES } from './defs';
import type { VergeRoad } from './verges';
import { generate, SUMMER, type Detail, type MeshData } from './generators';
import { copyReach, needsCopy, REFILL_MOVE, shownBy } from './coverage';
import { bakeImpostors, type ImpostorAtlas } from './impostors';
import type { SeeThrough } from '../seeThrough';
import { VegetationShading } from './materials';
import { STRIDE } from './placement';
import { compileRules, type CompiledLayer } from './rules';
import { CHUNK, PATCH, type PlacedLayer, type VegetationRequest, type VegetationResponse } from './worker';

/** Placement jobs running in the worker at once. */
const MAX_IN_FLIGHT = 4;
/** The fewest instances a batch makes room for. */
const MIN_CAPACITY = 64;

export interface VegetationStats {
  /** Instances handed to the GPU as meshes, and those among them drawn in full detail. */
  meshes: number;
  full: number;
  /** Trees held as flat pictures, in how many tiles. */
  impostors: number;
  tiles: number;
  loading: number;
}

function toGeometry(data: MeshData): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
  geometry.setAttribute('sway', new THREE.BufferAttribute(data.sway, 1));
  geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
  return geometry;
}

const tilt = new THREE.Matrix4();
const turn = new THREE.Quaternion();
const lean = new THREE.Quaternion();
const axis = new THREE.Vector3();
const at = new THREE.Vector3();
const scale = new THREE.Vector3();

/** All instances of one species variant at one detail level, drawn in one call. */
class Batch {
  mesh: THREE.InstancedMesh | null = null;
  wanted = 0;
  private filled = 0;
  private capacity = 0;
  private origins = new Float32Array(0);

  constructor(
    private readonly source: THREE.BufferGeometry,
    readonly material: THREE.Material,
    private readonly variation: number,
    private readonly group: THREE.Group,
    private readonly castShadow: boolean,
  ) {}

  /** Makes room for `wanted` instances and starts a new fill. */
  begin(): void {
    this.filled = 0;
    if (this.wanted <= this.capacity) return;
    this.dispose();
    this.capacity = Math.max(MIN_CAPACITY, Math.ceil(this.wanted * 1.5));
    this.origins = new Float32Array(this.capacity * 4);
    this.mesh = this.build(this.origins);
    this.group.add(this.mesh);
  }

  /** One plant far out of reach, which the shader shrinks to nothing: drawn while loading to build the shaders (see WarmUp). */
  standIn(): THREE.InstancedMesh {
    const origins = new Float32Array(MIN_CAPACITY * 4);
    origins[1] = -1e6;
    const mesh = this.build(origins);
    mesh.count = 1;
    return mesh;
  }

  private build(origins: Float32Array): THREE.InstancedMesh {
    const capacity = origins.length / 4;
    // Each batch needs its own geometry object for its per-instance attribute; the vertex
    // data itself is shared with the source.
    const geometry = new THREE.BufferGeometry();
    for (const name of ['position', 'normal', 'color', 'sway']) geometry.setAttribute(name, this.source.getAttribute(name));
    geometry.setIndex(this.source.getIndex());
    geometry.setAttribute('iOrigin', new THREE.InstancedBufferAttribute(origins, 4));
    const mesh = new THREE.InstancedMesh(geometry, this.material, capacity);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    mesh.frustumCulled = false; // instances surround the camera; the shader hides the far ones
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = this.castShadow;
    return mesh;
  }

  /**
   * Adds one placed object: six floats starting at `from` (x, y, z, size, yaw, rand). A
   * `fallen` one lies over towards that direction on the ground.
   */
  add(data: Float32Array, from: number, fallen?: [number, number]): void {
    const n = this.filled++;
    const x = data[from]!, y = data[from + 1]!, z = data[from + 2]!, size = data[from + 3]!, yaw = data[from + 4]!, rand = data[from + 5]!;
    const m = this.mesh!.instanceMatrix.array;
    const o = n * 16;
    if (fallen) {
      // Tipped over about its foot, nearly flat; each comes to rest a little differently.
      turn.setFromAxisAngle(axis.set(0, 1, 0), yaw);
      lean.setFromAxisAngle(axis.set(fallen[1], 0, -fallen[0]), (1.2 + 0.2 * ((rand * 7.31) % 1)));
      tilt.compose(at.set(x, y, z), lean.multiply(turn), scale.setScalar(size));
      for (let i = 0; i < 16; i++) m[o + i] = tilt.elements[i]!;
    } else {
      const c = Math.cos(yaw) * size, s = Math.sin(yaw) * size;
      m[o] = c; m[o + 1] = 0; m[o + 2] = -s; m[o + 3] = 0;
      m[o + 4] = 0; m[o + 5] = size; m[o + 6] = 0; m[o + 7] = 0;
      m[o + 8] = s; m[o + 9] = 0; m[o + 10] = c; m[o + 11] = 0;
      m[o + 12] = x; m[o + 13] = y; m[o + 14] = z; m[o + 15] = 1;
    }
    this.origins[n * 4] = x;
    this.origins[n * 4 + 1] = y;
    this.origins[n * 4 + 2] = z;
    this.origins[n * 4 + 3] = rand;
    // Individuals differ a little in brightness and warmth, from their own random number.
    const light = 1 + this.variation * (((rand * 9.13) % 1) * 2 - 1);
    const warm = 0.05 * (((rand * 23.7) % 1) * 2 - 1);
    const tint = this.mesh!.instanceColor!.array;
    tint[n * 3] = light * (1 + warm);
    tint[n * 3 + 1] = light;
    tint[n * 3 + 2] = light * (1 - warm);
  }

  end(): void {
    if (!this.mesh) return;
    this.mesh.count = this.filled;
    this.mesh.visible = this.filled > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
    this.mesh.geometry.getAttribute('iOrigin').needsUpdate = true;
  }

  dispose(): void {
    if (!this.mesh) return;
    this.group.remove(this.mesh);
    this.mesh.dispose();
    this.mesh = null;
    this.capacity = 0;
  }
}

interface Area {
  x: number;
  z: number;
  state: 'loading' | 'ready';
  layers: PlacedLayer[];
  impostor: THREE.Mesh | null;
  distance: number;
  /** The rules its objects were placed by (see retune), and whether it is being placed again. */
  generation: number;
  asking: boolean;
}

/** Streams and draws everything that grows or lies on the ground of one region. */
export class Vegetation {
  readonly group = new THREE.Group();
  readonly shading = new VegetationShading();
  readonly stats: VegetationStats = { meshes: 0, full: 0, impostors: 0, tiles: 0, loading: 0 };

  private readonly layers: CompiledLayer[];
  private readonly tileLayers: CompiledLayer[];
  private readonly patchLayers: CompiledLayer[];
  private readonly worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  private readonly pending = new Map<number, (r: VegetationResponse) => void>();
  private readonly tiles = new Map<string, Area>();
  private readonly patches = new Map<string, Area>();
  /** batches[layer][detail][species][variant] */
  private readonly batches: Record<Detail, Batch[][]>[] = [];
  private atlas!: ImpostorAtlas;
  private readonly atlasCell: number[][] = [];
  private impostorMaterial: THREE.Material | null = null;
  private readonly impostorRange: number;
  private readonly tileReach: number;
  private readonly patchReach: number;
  private nextId = 1;
  private inFlight = 0;
  /** Counts the changes of rules (retune); areas placed by older rules are placed again. */
  private generation = 0;
  private lastScan = new THREE.Vector3(Infinity, 0, Infinity);
  /** Where the camera was at the last refill of the mesh copies. */
  private lastFill = new THREE.Vector3(Infinity, 0, Infinity);
  /** Which chunks went into which mesh copy at the last refill: "tileX,tileZ|layer|chunk|copy". */
  private filled = new Set<string>();
  private tilesDirty = false;
  private patchesDirty = false;
  private warned = false;
  /** Every generated mesh, to be recoloured when the season turns, and the ones pictured far away. */
  private readonly sources: { species: number; variant: number; detail: Detail; picture: boolean; geometry: THREE.BufferGeometry }[] = [];
  private readonly pictures: THREE.BufferGeometry[] = [];
  private renderer!: THREE.WebGPURenderer;
  private season: SeasonState;
  /** A recolouring under way, and the season wanted after it if it changed meanwhile. */
  private recolouring = false;
  private nextSeason: SeasonState | null = null;
  /** Trees knocked over by a vehicle, by permanent name, with the way they fell. */
  private readonly felled = new Map<string, [number, number]>();

  /** Generates every plant mesh, draws the far-tree pictures and starts the placement worker. */
  /**
   * `range` scales the distances plants change detail and disappear; `farRange` the
   * distance far-tree pictures reach.
   */
  /** With `seeThrough`, trees and rocks between the camera and the vehicle turn see-through. */
  /** Plants take the colours of `season`; setSeason changes them later. */
  /** Nothing grows on the `buildings` outlines; no trees on the verges of `roads`. */
  static async create(
    renderer: THREE.WebGPURenderer,
    index: RegionIndex,
    seed: number,
    range = 1,
    farRange = 1,
    seeThrough: SeeThrough | null = null,
    season: SeasonState = SUMMER,
    buildings: number[][][] = [],
    roads: VergeRoad[] = [],
  ): Promise<Vegetation> {
    const vegetation = new Vegetation(index, seed, range, farRange, seeThrough, season, buildings, roads);
    await vegetation.prepare(renderer);
    return vegetation;
  }

  private constructor(
    private readonly index: RegionIndex,
    private readonly seed: number,
    private readonly range: number,
    private readonly farRange: number,
    private readonly seeThrough: SeeThrough | null,
    season: SeasonState,
    private readonly buildings: number[][][],
    private readonly roads: VergeRoad[],
  ) {
    this.season = season;
    this.group.name = 'vegetation';
    this.layers = this.compile(RULES);
    this.tileLayers = this.layers.filter((l) => l.batch === 'tile');
    this.patchLayers = this.layers.filter((l) => l.batch === 'patch');
    this.impostorRange = Math.max(0, ...this.tileLayers.map((l) => l.ranges.impostor ?? 0));
    // Placed objects are wanted wherever a refill could put them in a mesh copy.
    const reach = (l: CompiledLayer): number => copyReach(l.ranges, l.ranges.low === undefined ? 'full' : 'low') + REFILL_MOVE;
    this.tileReach = Math.max(...this.tileLayers.map(reach));
    this.patchReach = this.patchLayers.length ? Math.max(...this.patchLayers.map(reach)) : 0;
  }

  private compile(rules: VegetationRules): CompiledLayer[] {
    const { range, farRange } = this;
    return compileRules(rules, SPECIES, this.index.masks.biomes).map((l) => ({
      ...l,
      ranges: {
        full: l.ranges.full * range,
        ...(l.ranges.low !== undefined ? { low: l.ranges.low * range } : {}),
        ...(l.ranges.impostor !== undefined ? { impostor: Math.max(l.ranges.impostor * farRange, (l.ranges.low ?? l.ranges.full) * range * 1.5) } : {}),
      },
    }));
  }

  /**
   * Places everything again by other chances and verges (the Forest panel): the same
   * layers and species, other numbers. What stands now stays until its replacement is
   * placed, nearest first.
   */
  retune(rules: VegetationRules, roadside: Roadside): void {
    const fresh = this.compile(rules);
    for (const layer of this.layers) layer.rules = fresh[layer.id]!.rules;
    this.generation++;
    this.post({ kind: 'layers', layers: this.layers, roadside });
    // Ask again at once rather than after the next move.
    this.lastScan.set(Infinity, 0, Infinity);
  }

  private async prepare(renderer: THREE.WebGPURenderer): Promise<void> {
    // One generated mesh per species variant and detail level, shared by every layer using it.
    const meshes = new Map<string, THREE.BufferGeometry>();
    const geometry = (species: number, variant: number, detail: Detail, picture = false): THREE.BufferGeometry => {
      const key = `${species}/${variant}/${detail}${picture ? '/picture' : ''}`;
      let g = meshes.get(key);
      if (!g) {
        meshes.set(key, (g = toGeometry(generate(SPECIES[species]!, variant, detail, this.season, picture))));
        this.sources.push({ species, variant, detail, picture, geometry: g });
      }
      return g;
    };

    this.renderer = renderer;
    const pictures = this.pictures;
    for (const layer of this.layers) {
      const perDetail: Record<Detail, Batch[][]> = { full: [], low: [] };
      const used = [...new Set(layer.rules.map((r) => r.species))];
      for (const species of used) {
        const def: Species = SPECIES[species]!;
        const { full, low } = layer.ranges;
        const options = {
          stiffness: def.wind.stiffness,
          doubleSided: def.generator !== 'boulder' && def.generator !== 'stump',
          trample: def.generator === 'grass' || def.generator === 'shrub',
        };
        // Without a further representation to hand over to, the last one shrinks away.
        const fullMaterial = this.shading.meshMaterial({ ...options, near: 0, far: full, fadeOut: low === undefined });
        const lowMaterial = low === undefined ? null : this.shading.meshMaterial({ ...options, near: full, far: low, fadeOut: layer.ranges.impostor === undefined });
        // Trees and rocks can hide the vehicle; ground cover is too low to matter.
        // Ground cover only vanishes inside the vehicle and in front of the cab's eye.
        if (this.seeThrough) for (const m of [fullMaterial, lowMaterial]) if (m) this.seeThrough.apply(m, layer.batch === 'tile');
        perDetail.full[species] = [];
        perDetail.low[species] = [];
        for (let v = 0; v < def.variants; v++) {
          // Trees and rocks throw shadows; ground cover is too small and too plentiful to bother.
          const shadow = layer.batch === 'tile';
          perDetail.full[species][v] = new Batch(geometry(species, v, 'full'), fullMaterial, def.colors.variation, this.group, shadow);
          if (lowMaterial) perDetail.low[species][v] = new Batch(geometry(species, v, 'low'), lowMaterial, def.colors.variation, this.group, shadow);
          if (layer.ranges.impostor !== undefined) {
            (this.atlasCell[species] ??= [])[v] = pictures.length;
            pictures.push(geometry(species, v, 'full', true));
          }
        }
      }
      this.batches[layer.id] = perDetail;
    }

    this.atlas = await bakeImpostors(renderer, pictures, 8);
    const pictured = this.tileLayers.find((l) => l.ranges.impostor !== undefined);
    if (pictured) {
      this.impostorMaterial = this.shading.impostorMaterial(this.atlas.texture, this.atlas.normals, this.atlas.columns, this.atlas.rows, pictured.ranges.low ?? pictured.ranges.full, pictured.ranges.impostor!);
    }

    this.worker.onmessage = (ev: MessageEvent<VegetationResponse>) => {
      const done = this.pending.get(ev.data.id);
      this.pending.delete(ev.data.id);
      done?.(ev.data);
    };
    this.post({ kind: 'init', index: this.index, layers: this.layers, seed: this.seed, buildings: this.buildings, roads: this.roads, roadside: ROADSIDE });
  }

  /**
   * Recolours every plant for another time of year and redraws the far-tree pictures. Costs
   * a moment, so call it only when the season has visibly moved on (every few days).
   */
  setSeason(season: SeasonState): void {
    this.nextSeason = season;
    if (!this.recolouring) void this.recolour();
  }

  private async recolour(): Promise<void> {
    this.recolouring = true;
    try {
      while (this.nextSeason) {
        this.season = this.nextSeason;
        this.nextSeason = null;
        // Same shapes, new colours and leaf: the vertex data is overwritten in place, and every
        // batch drawing it shares the same attributes.
        for (const { species, variant, detail, picture, geometry } of this.sources) {
          const data = generate(SPECIES[species]!, variant, detail, this.season, picture);
          for (const [name, values] of [['position', data.positions], ['normal', data.normals], ['color', data.colors]] as const) {
            const attribute = geometry.getAttribute(name) as THREE.BufferAttribute;
            if (attribute.array.length !== values.length) continue;
            (attribute.array as Float32Array).set(values);
            attribute.needsUpdate = true;
          }
        }
        if (this.impostorMaterial) {
          const atlas = await bakeImpostors(this.renderer, this.pictures, 8);
          for (const [old, fresh] of [[this.atlas.texture, atlas.texture], [this.atlas.normals, atlas.normals]] as const) {
            ((old as THREE.DataTexture).image.data as Uint8Array).set((fresh as THREE.DataTexture).image.data as Uint8Array);
            old.needsUpdate = true;
            fresh.dispose();
          }
        }
      }
    } finally {
      this.recolouring = false;
    }
  }

  /** Call every frame with the camera position. Cheap unless the camera has moved to new ground. */
  update(camera: THREE.Vector3): void {
    this.shading.viewer.value.copy(camera);
    if (Math.abs(camera.x - this.lastScan.x) + Math.abs(camera.z - this.lastScan.z) > 16 || this.inFlight < MAX_IN_FLIGHT) {
      this.lastScan.copy(camera);
      this.scan(this.tiles, this.index.tileSize, this.impostorRange || this.tileReach, camera, 'tile');
      this.scan(this.patches, PATCH, this.patchReach, camera, 'patch');
    }

    // Refill the mesh copies after a short move, so none can lack a plant it should draw
    // before the next refill (see coverage.ts).
    const moved = Math.hypot(camera.x - this.lastFill.x, camera.z - this.lastFill.z) > REFILL_MOVE;
    if (moved) this.lastFill.copy(camera);
    if (moved || this.tilesDirty) {
      this.tilesDirty = false;
      this.fillFromTiles(this.lastFill);
    }
    if (moved || this.patchesDirty) {
      this.patchesDirty = false;
      this.fillFromPatches(this.lastFill);
    }
    this.stats.loading = this.inFlight;
  }

  /**
   * Visits every placed object within `radius` of a point that vehicles can hit (species
   * with a collider), giving its permanent name, shape, position, height and radius share,
   * and whether it is drawn on screen right now.
   */
  forEachSolid(
    x: number,
    z: number,
    radius: number,
    visit: (key: string, shape: 'trunk' | 'rock', px: number, py: number, pz: number, size: number, radiusPerHeight: number, drawn: boolean) => void,
  ): void {
    const viewer = this.shading.viewer.value;
    const size = this.index.tileSize;
    const perSide = size / CHUNK;
    for (const tile of this.tiles.values()) {
      if (tile.state !== 'ready') continue;
      if (Math.max(tile.x - x, 0, x - tile.x - size) > radius || Math.max(tile.z - z, 0, z - tile.z - size) > radius) continue;
      for (const placed of tile.layers) {
        const starts = placed.chunkStart!;
        for (let c = 0; c < perSide * perSide; c++) {
          const cx = tile.x + (c % perSide) * CHUNK, cz = tile.z + Math.floor(c / perSide) * CHUNK;
          if (Math.max(cx - x, 0, x - cx - CHUNK) > radius || Math.max(cz - z, 0, z - cz - CHUNK) > radius) continue;
          for (let k = starts[c]!; k < starts[c + 1]!; k++) {
            const collider = SPECIES[placed.species[k]!]!.collider;
            if (!collider) continue;
            const at = k * STRIDE;
            const px = placed.data[at]!, pz = placed.data[at + 2]!;
            if ((px - x) * (px - x) + (pz - z) * (pz - z) > radius * radius) continue;
            const key = Vegetation.keyOf(placed, k);
            if (this.felled.has(key)) continue;
            const py = placed.data[at + 1]!;
            // Drawn if the copy the shader picks for it holds it.
            const copy = shownBy(Math.hypot(px - viewer.x, py - viewer.y, pz - viewer.z), placed.data[at + 5]!, this.layers[placed.layer]!.ranges);
            const drawn = copy === 'impostor' ? tile.impostor !== null : copy !== null && this.filled.has(`${tile.x},${tile.z}|${placed.layer}|${c}|${copy}`);
            visit(key, collider.shape, px, py, pz, placed.data[at + 3]!, collider.radiusPerHeight, drawn);
          }
        }
      }
    }
  }

  /**
   * Visits every low plant within `radius` of a point that holds a vehicle back as it pushes
   * through (species with a drag), giving its drag per metre of height, position and height.
   */
  forEachUndergrowth(x: number, z: number, radius: number, visit: (drag: number, px: number, pz: number, size: number) => void): void {
    for (const patch of this.patches.values()) {
      if (patch.state !== 'ready') continue;
      if (Math.max(patch.x - x, 0, x - patch.x - PATCH) > radius || Math.max(patch.z - z, 0, z - patch.z - PATCH) > radius) continue;
      for (const placed of patch.layers) {
        for (let k = 0; k < placed.count; k++) {
          const drag = SPECIES[placed.species[k]!]!.drag;
          if (!drag) continue;
          const at = k * STRIDE;
          const px = placed.data[at]!, pz = placed.data[at + 2]!;
          if ((px - x) * (px - x) + (pz - z) * (pz - z) > radius * radius) continue;
          visit(drag, px, pz, placed.data[at + 3]!);
        }
      }
    }
  }

  isFelled(key: string): boolean {
    return this.felled.has(key);
  }

  /** Knocks a tree over for good: it lies towards (dx, dz) and is no longer solid. */
  fell(key: string, x: number, z: number, dx: number, dz: number): void {
    this.felled.set(key, [dx, dz]);
    this.tilesDirty = true;
    const size = this.index.tileSize;
    const tile = this.tiles.get(`${Math.floor(x / size)},${Math.floor(z / size)}`);
    if (tile?.state === 'ready') {
      this.dropImpostor(tile);
      this.buildImpostor(tile);
    }
  }

  private static keyOf(placed: PlacedLayer, k: number): string {
    return `${placed.layer}:${placed.cells[k * 2]}:${placed.cells[k * 2 + 1]}`;
  }

  /** A stand-in for each material plants are drawn with, to build its shaders while loading (see WarmUp). */
  standIns(): THREE.Object3D[] {
    const one = new Map<THREE.Material, THREE.Object3D>();
    for (const perDetail of this.batches) {
      for (const bySpecies of [perDetail.full, perDetail.low]) {
        for (const variants of bySpecies) for (const batch of variants ?? []) if (batch && !one.has(batch.material)) one.set(batch.material, batch.standIn());
      }
    }
    return [...one.values()];
  }

  /** The sheet of far-tree pictures on a board, for checking how they came out. */
  atlasBoard(width: number, normals = false): THREE.Mesh {
    const height = (width * this.atlas.rows) / this.atlas.columns;
    const board = new THREE.Mesh(
      new THREE.PlaneGeometry(width, height),
      new THREE.MeshBasicMaterial({ map: normals ? this.atlas.normals : this.atlas.texture, color: 0xffffff, side: THREE.DoubleSide, fog: false }),
    );
    board.add(new THREE.Mesh(new THREE.PlaneGeometry(width, height).translate(0, 0, -0.05), new THREE.MeshBasicMaterial({ color: 0x8090a0, fog: false })));
    return board;
  }

  dispose(): void {
    this.worker.terminate();
    for (const perDetail of this.batches) for (const detail of ['full', 'low'] as const) perDetail?.[detail].forEach((v) => v.forEach((b) => b.dispose()));
    for (const tile of this.tiles.values()) this.dropImpostor(tile);
    this.atlas.texture.dispose();
    this.atlas.normals.dispose();
  }

  private post(req: VegetationRequest): void {
    this.worker.postMessage(req);
  }

  /** Horizontal distance from a point to a square. */
  private static distance(camera: THREE.Vector3, x: number, z: number, size: number): number {
    return Math.hypot(Math.max(x - camera.x, 0, camera.x - x - size), Math.max(z - camera.z, 0, camera.z - z - size));
  }

  /** Requests the squares within `range` that are missing, nearest first, and forgets those far outside it. */
  private scan(areas: Map<string, Area>, size: number, range: number, camera: THREE.Vector3, kind: 'tile' | 'patch'): void {
    if (range <= 0) return;
    const limit = this.index.size;
    const first = (v: number): number => Math.max(0, Math.floor((v - range) / size));
    const last = (v: number): number => Math.min(Math.ceil(limit / size) - 1, Math.floor((v + range) / size));
    const missing: Area[] = [];
    for (let j = first(camera.z); j <= last(camera.z); j++) {
      for (let i = first(camera.x); i <= last(camera.x); i++) {
        const distance = Vegetation.distance(camera, i * size, j * size, size);
        if (distance > range) continue;
        const key = `${i},${j}`;
        const known = areas.get(key);
        if (!known) missing.push({ x: i * size, z: j * size, state: 'loading', layers: [], impostor: null, distance, generation: this.generation, asking: false });
        // Placed by rules since changed: placed again, the old objects standing meanwhile.
        else if (known.state === 'ready' && known.generation < this.generation && !known.asking) missing.push(Object.assign(known, { distance }));
      }
    }
    missing.sort((a, b) => a.distance - b.distance);
    for (const area of missing) {
      if (this.inFlight >= MAX_IN_FLIGHT) break;
      areas.set(`${area.x / size},${area.z / size}`, area);
      this.request(area, areas, kind);
    }
    const keep = range + size * 2;
    for (const [key, area] of areas) {
      if (area.state === 'ready' && Vegetation.distance(camera, area.x, area.z, size) > keep) {
        this.dropImpostor(area);
        areas.delete(key);
      }
    }
  }

  private request(area: Area, areas: Map<string, Area>, kind: 'tile' | 'patch'): void {
    const id = this.nextId++;
    const generation = this.generation;
    this.inFlight++;
    area.asking = true;
    this.pending.set(id, (reply) => {
      this.inFlight--;
      area.asking = false;
      if (area.state === 'ready') {
        // Placed again: kept as it was if that failed, or if it was dropped meanwhile, out of range.
        const size = kind === 'tile' ? this.index.tileSize : PATCH;
        if (!reply.ok || areas.get(`${area.x / size},${area.z / size}`) !== area || generation <= area.generation) return;
        if (kind === 'tile') this.dropImpostor(area);
      }
      area.generation = generation;
      if (!reply.ok) {
        // Forget it so a later scan asks again.
        for (const [key, value] of areas) if (value === area) areas.delete(key);
        if (!this.warned) {
          this.warned = true;
          console.warn('vegetation: a placement job failed and will be retried', reply.error);
        }
        return;
      }
      area.layers = reply.layers;
      area.state = 'ready';
      if (kind === 'tile') {
        this.buildImpostor(area);
        this.tilesDirty = true;
      } else {
        this.patchesDirty = true;
      }
    });
    this.post({ kind, id, x: area.x, z: area.z });
  }

  /** Flat pictures for every tree of a tile; the shader hides those close enough to be meshes. */
  private buildImpostor(tile: Area): void {
    if (!this.impostorMaterial) return;
    let count = 0;
    const pictured = tile.layers.filter((p) => this.layers[p.layer]!.ranges.impostor !== undefined);
    for (const placed of pictured) count += placed.count;
    if (count === 0) return;

    const origins = new Float32Array(count * 4);
    const info = new Float32Array(count * 4);
    let n = 0, low = Infinity, high = -Infinity;
    for (const placed of pictured) {
      for (let k = 0; k < placed.count; k++, n++) {
        const at = k * STRIDE;
        const species = placed.species[k]!;
        const cell = this.atlasCell[species]![placed.variant[k]!]!;
        const rand = placed.data[at + 5]!;
        origins.set(placed.data.subarray(at, at + 4), n * 4);
        // A felled tree has no picture: zero height.
        if (this.felled.size && this.felled.has(Vegetation.keyOf(placed, k))) origins[n * 4 + 3] = 0;
        info[n * 4] = cell % this.atlas.columns;
        info[n * 4 + 1] = Math.floor(cell / this.atlas.columns);
        info[n * 4 + 2] = rand;
        info[n * 4 + 3] = 1 + SPECIES[species]!.colors.variation * (((rand * 9.13) % 1) * 2 - 1);
        low = Math.min(low, placed.data[at + 1]!);
        high = Math.max(high, placed.data[at + 1]! + placed.data[at + 3]!);
      }
    }
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0]), 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    geometry.setAttribute('iOrigin', new THREE.InstancedBufferAttribute(origins, 4));
    geometry.setAttribute('iInfo', new THREE.InstancedBufferAttribute(info, 4));
    geometry.instanceCount = count;
    const half = this.index.tileSize / 2;
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(tile.x + half, (low + high) / 2, tile.z + half), Math.hypot(half * Math.SQRT2 + 10, (high - low) / 2));

    tile.impostor = new THREE.Mesh(geometry, this.impostorMaterial);
    tile.impostor.matrixAutoUpdate = false;
    tile.impostor.name = 'farTrees';
    this.group.add(tile.impostor);
    this.stats.impostors += count;
    this.stats.tiles++;
  }

  private dropImpostor(tile: Area): void {
    if (!tile.impostor) return;
    this.stats.impostors -= (tile.impostor.geometry as THREE.InstancedBufferGeometry).instanceCount;
    this.stats.tiles--;
    this.group.remove(tile.impostor);
    tile.impostor.geometry.dispose();
    tile.impostor = null;
  }

  /**
   * Refills the batches of some layers from stretches of placed objects. `spans` lists,
   * per layer and detail, which stretches to take.
   */
  private fill(layers: CompiledLayer[], spans: { layer: number; detail: Detail; placed: PlacedLayer; from: number; to: number }[]): void {
    const batchOf = (span: (typeof spans)[number], k: number): Batch | undefined =>
      this.batches[span.layer]![span.detail][span.placed.species[k]!]?.[span.placed.variant[k]!];
    for (const layer of layers) for (const detail of ['full', 'low'] as const) this.batches[layer.id]![detail].forEach((v) => v.forEach((b) => (b.wanted = 0)));
    for (const span of spans) for (let k = span.from; k < span.to; k++) { const b = batchOf(span, k); if (b) b.wanted++; }
    for (const layer of layers) for (const detail of ['full', 'low'] as const) this.batches[layer.id]![detail].forEach((v) => v.forEach((b) => b.begin()));
    const fallen = (placed: PlacedLayer, k: number): [number, number] | undefined =>
      this.felled.size && SPECIES[placed.species[k]!]!.collider ? this.felled.get(Vegetation.keyOf(placed, k)) : undefined;
    for (const span of spans) for (let k = span.from; k < span.to; k++) batchOf(span, k)?.add(span.placed.data, k * STRIDE, fallen(span.placed, k));
    for (const layer of layers) for (const detail of ['full', 'low'] as const) this.batches[layer.id]![detail].forEach((v) => v.forEach((b) => b.end()));
  }

  private fillFromTiles(camera: THREE.Vector3): void {
    const spans: Parameters<Vegetation['fill']>[1] = [];
    const size = this.index.tileSize;
    const perSide = size / CHUNK;
    let meshes = 0, full = 0;
    this.filled.clear();
    for (const tile of this.tiles.values()) {
      if (tile.state !== 'ready' || Vegetation.distance(camera, tile.x, tile.z, size) > this.tileReach) continue;
      for (const placed of tile.layers) {
        const { ranges } = this.layers[placed.layer]!;
        const starts = placed.chunkStart!;
        for (let c = 0; c < perSide * perSide; c++) {
          const from = starts[c]!, to = starts[c + 1]!;
          if (from === to) continue;
          const d = Vegetation.distance(camera, tile.x + (c % perSide) * CHUNK, tile.z + Math.floor(c / perSide) * CHUNK, CHUNK);
          for (const detail of ['full', 'low'] as const) {
            if (!needsCopy(d, ranges, detail)) continue;
            spans.push({ layer: placed.layer, detail, placed, from, to });
            this.filled.add(`${tile.x},${tile.z}|${placed.layer}|${c}|${detail}`);
            meshes += to - from;
            if (detail === 'full') full += to - from;
          }
        }
      }
    }
    this.fill(this.tileLayers, spans);
    this.tileStats = { meshes, full };
    this.sumStats();
  }

  private fillFromPatches(camera: THREE.Vector3): void {
    const spans: Parameters<Vegetation['fill']>[1] = [];
    let meshes = 0;
    for (const patch of this.patches.values()) {
      if (patch.state !== 'ready') continue;
      const d = Vegetation.distance(camera, patch.x, patch.z, PATCH);
      for (const placed of patch.layers) {
        if (placed.count === 0 || !needsCopy(d, this.layers[placed.layer]!.ranges, 'full')) continue;
        spans.push({ layer: placed.layer, detail: 'full', placed, from: 0, to: placed.count });
        meshes += placed.count;
      }
    }
    this.fill(this.patchLayers, spans);
    this.patchStats = { meshes, full: meshes };
    this.sumStats();
  }

  private tileStats = { meshes: 0, full: 0 };
  private patchStats = { meshes: 0, full: 0 };
  private sumStats(): void {
    this.stats.meshes = this.tileStats.meshes + this.patchStats.meshes;
    this.stats.full = this.tileStats.full + this.patchStats.full;
  }
}
