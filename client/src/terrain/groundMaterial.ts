// Ground shading from the region masks: land cover, roads, wetness and canopy decide the
// colour, the slope adds bare rock, and noise breaks up flat areas. Snow lies above a line
// that follows the season, longest on north-facing slopes. Lakes, pools and streams are
// drawn as water: the sky mirrored at low angles, ripples running with the wind, sparkles
// of sun, light shallows and darker depths, foam at the shore and white water on steep streams.
// Natural ground is never flat underfoot: hummocks, roots and tufts, finer than the height
// model, tilt the light it catches and darken its hollows (shading only, by land cover).

import * as THREE from 'three/webgpu';
import {
  Fn, If, cameraPosition, cameraViewMatrix, clamp, dot, float, floor, fract, int, ivec2, max, mix, mx_noise_float, normalWorldGeometry as normalWorld,
  positionLocal, positionWorld,
  pow, reflect, select, smoothstep, texture, time, uniform, uniformArray, uv, vec2, vec3, vec4,
} from 'three/tsl';
import { cloudShadow } from '../sky/clouds';
import type { GroundClasses, RegionIndex } from '@spar/shared';
import groundDefs from '../../../defs/ground.json';
import { NOISE_CELLS, noiseTexture } from './noiseTexture';
import { ROAD_STEPS } from './roadField';

const ICE = (groundDefs as unknown as GroundClasses).ice;
/** Holes broken through the ice that are drawn at once. */
export const ICE_HOLES = 8;

/** Views switched with the M key: the finished ground, then each raw mask. */
export const GROUND_VIEWS = ['shaded', 'biome mask', 'surface mask', 'wetness mask', 'canopy mask', 'slope'] as const;

// Colours by class name, so they survive a renumbering of ids. sRGB.
const BIOME_COLORS: Record<string, number> = {
  unknown: 0x556b3a,
  forest: 0x3a4d2c,
  wetland: 0x77703e,
  bare_rock: 0x7a7a76,
  scree: 0x8a8780,
  heath: 0x7b774f,
  grassland: 0x76904a,
  farmland: 0x9c9c58,
  water: 0x2b4759,
  scrub: 0x55693c,
  built_up: 0x6f7d48,
  sand: 0xbfb189,
  // Fresh clear-cut: churned soil, dead brash and pale stumps; regrowth: young grass and shrubs.
  clearcut: 0x6e5d43,
  regrowth: 0x66723f,
};
/**
 * Vegetated ground in autumn colours (bilberry and dwarf birch turning red on the heaths,
 * sedges going orange in the bogs) and withered from late autumn until spring greens it.
 * Classes left out keep their summer colour. sRGB.
 */
const AUTUMN_BIOME_COLORS: Record<string, number> = {
  unknown: 0x6a6436,
  forest: 0x4a4228,
  wetland: 0x8f6c38,
  heath: 0x8c5434,
  grassland: 0x8c8a48,
  farmland: 0x9a9254,
  scrub: 0x7c5c32,
  built_up: 0x7a7a4a,
  regrowth: 0x7e6236,
};
const DORMANT_BIOME_COLORS: Record<string, number> = {
  unknown: 0x5e5642,
  forest: 0x403c2c,
  wetland: 0x857552,
  heath: 0x6a5c46,
  grassland: 0x8a7f58,
  farmland: 0x8f8560,
  scrub: 0x5a5140,
  built_up: 0x76705a,
  regrowth: 0x6a5e44,
};
const SURFACE_COLORS: Record<string, number> = {
  none: 0x000000,
  asphalt: 0x38383a,
  gravel: 0x978e7b,
  dirt: 0x6a563d,
  trail: 0x7c6b4d,
  boardwalk: 0x93846b,
  stream: 0x2b4759,
  pool: 0x4a6170,
};
// Water in roads' place shines; everything else on that layer is matt.
const SURFACE_ROUGHNESS: Record<string, number> = { stream: 0.25, pool: 0.15 };
/**
 * Drawn from their lines (see roadField): how softly each surface's edge blends into the ground
 * either side of it, and how ragged the noise makes it, metres. Made roads are sharp; trails,
 * dirt and stream banks worn into the ground and blended.
 */
const SURFACE_SOFTNESS: Record<string, number> = { asphalt: 0.04, gravel: 0.12, dirt: 0.35, trail: 0.4, boardwalk: 0.02, stream: 0.3, pool: 0.3 };
const SURFACE_RAGGED: Record<string, number> = { asphalt: 0.03, gravel: 0.12, dirt: 0.3, trail: 0.3, boardwalk: 0, stream: 0.35 };
/** Surfaces on the road layer that are water. */
const SURFACE_WATER: Record<string, number> = { stream: 1, pool: 1 };
// Loud colours for the raw mask views.
const BIOME_KEY: Record<string, number> = {
  unknown: 0xff00ff, forest: 0x1e6b1e, wetland: 0x8a5a2b, bare_rock: 0x808080, scree: 0xb0b0b0, heath: 0xb59a3c,
  grassland: 0x8fd14f, farmland: 0xe6d96a, water: 0x2f6fe0, scrub: 0x4fa37a, built_up: 0xd66a6a, sand: 0xf0e0a0,
  clearcut: 0xff8c1a, regrowth: 0xb8ff3c,
};
/**
 * How uneven the ground of each land cover is to look at, 0 smooth to about 1 (hummocks a
 * quarter of a metre high a few metres apart, roots and tufts between them). Shading only.
 */
const BIOME_RELIEF: Record<string, number> = {
  unknown: 0.5, forest: 1, wetland: 0.9, bare_rock: 0.5, scree: 0.9, heath: 0.75, grassland: 0.4, farmland: 0.15,
  water: 0, scrub: 0.8, built_up: 0.2, sand: 0.3, clearcut: 1.2, regrowth: 0.9,
};
/** Hummocks: metres high, and metres across a noise cell; then roots and tufts, and the finest grain. */
const RELIEF = [
  { height: 0.22, cell: 2.6 },
  { height: 0.07, cell: 0.8 },
  { height: 0.02, cell: 0.28 },
] as const;
/** Metres from the camera over which the relief fades out (further, it would only shimmer). */
const RELIEF_NEAR = 35;
const RELIEF_FAR = 160;
/** How much darker the deepest hollow is, and lighter the highest top, as a share. */
const HOLLOW_SHADE = 0.22;

const SURFACE_KEY: Record<string, number> = {
  none: 0x202020, asphalt: 0xffffff, gravel: 0xffc34d, dirt: 0xc46a2b, trail: 0xff5fa2, boardwalk: 0x5fd0ff,
  stream: 0x2f6fe0, pool: 0x1ad1c4,
};

/**
 * Where the snow lies down to through the year in these fells, metres, January first: down to
 * the forest in winter, only the highest north-facing hollows in late summer.
 */
const SNOW_LINE = [650, 650, 680, 800, 950, 1080, 1170, 1190, 1160, 950, 760, 650];
export const snowLine = (month: number): number => SNOW_LINE[((month % 12) + 12) % 12]!;

type Classes = RegionIndex['masks']['biomes'];

/**
 * The finished ground, or for the parts benchmark (?bench=parts) the same without the noise
 * that breaks up its colour and borders, or a flat colour, lit (what the shading costs).
 */
export type GroundLook = 'full' | 'noNoise' | 'flat';

/**
 * How far above the snow line's height the noise, and facing north, can bring snow down:
 * below the line by more than this, with no winter snow, the snow is not worked out at all.
 */
const SNOW_REACH = 70 + 18 + 3 + 110 + 10;

function byId<T>(classes: Classes, table: Record<string, T>, fallback: T): T[] {
  const out: T[] = [];
  for (const c of classes) out[c.id] = table[c.name] ?? fallback;
  for (let i = 0; i < out.length; i++) out[i] ??= fallback;
  return out;
}

/** Class colours by id, as linear RGB vectors for the shader. */
const colors = (classes: Classes, table: Record<string, number>): THREE.Vector3[] =>
  byId(classes, table, 0xff00ff).map((hex) => {
    const c = new THREE.Color(hex);
    return new THREE.Vector3(c.r, c.g, c.b);
  });

/** How much brighter the moon glints off water than its light alone would make it. */
const MOON_GLINT = 4;

/** Builds the ground materials of one region; they share the view switch. */
export class GroundShading {
  /** Index into GROUND_VIEWS. */
  readonly view = uniform(0);
  /** The angle one pixel spans on screen, radians, for anti-aliasing road edges. */
  readonly pixelAngle = uniform(0.0008);
  /** How rain-soaked the ground is, 0 dry to 1: wet ground is darker and shinier. */
  readonly wet = uniform(0);
  /** Colour of the sky near the horizon, which water mirrors; and of the sunlight. Linear RGB. */
  readonly sky = uniform(new THREE.Vector3(0.34, 0.48, 0.58));
  readonly sunColor = uniform(new THREE.Vector3(1, 1, 1));
  /**
   * Towards the light that glints off the water: the sun, or the moon at night (then
   * `moonlit` is 1, and the clouds' shadows, cast for the sun, are left out).
   */
  readonly lightFrom = uniform(new THREE.Vector3(0, 1, 0));
  readonly moonlit = uniform(0);
  /** Wind 0..1 and the way it blows (x east, y south), for the ripples. */
  readonly wind = uniform(0.3);
  readonly windDirection = uniform(new THREE.Vector2(1, 0));
  /** Height above which snow lies on open, north-facing ground, metres. */
  readonly snowLine = uniform(5000);
  /**
   * Winter snow: its depth in metres at `snowReference` metres above sea level, deepening by
   * `snowGain` of that for every hundred metres higher (see snowDepthAt).
   */
  readonly snowDepth = uniform(0);
  readonly snowReference = uniform(600);
  readonly snowGain = uniform(0.12);
  /** Thickness of lake ice away from streams, metres; 0 while the lakes are open. */
  readonly ice = uniform(0);
  /** Holes broken through the ice: x, z, radius (0 for none). */
  readonly iceHoles = Array.from({ length: ICE_HOLES }, () => new THREE.Vector4());
  private readonly holeNodes = uniformArray<'vec4'>(this.iceHoles, 'vec4');
  /** Shares of the summer, autumn and withered ground colours, adding up to 1 (see seasonAt). */
  readonly season = uniform(new THREE.Vector3(1, 0, 0));

  private readonly biomeColors;
  private readonly autumnColors;
  private readonly dormantColors;
  private readonly surfaceColors;
  private readonly biomeKey;
  private readonly surfaceKey;
  /**
   * Per surface id: x fixed roughness (-1 follows the weather), y water (1) or not, z edge
   * softness, w edge raggedness. One table, because each table takes one of the GPU's uniform
   * buffers and a shader stage may have only 12 (WebGPU's limit on Apple).
   */
  private readonly surfaceProps;
  private readonly poolId: number;
  private readonly waterId: number;
  private readonly streamId: number;
  private readonly forestId: number;
  private readonly canopyScale: number;

  constructor(index: RegionIndex) {
    const { biomes, surfaces, channels } = index.masks;
    this.biomeColors = uniformArray<'vec3'>(colors(biomes, BIOME_COLORS), 'vec3');
    this.autumnColors = uniformArray<'vec3'>(colors(biomes, { ...BIOME_COLORS, ...AUTUMN_BIOME_COLORS }), 'vec3');
    this.dormantColors = uniformArray<'vec3'>(colors(biomes, { ...BIOME_COLORS, ...DORMANT_BIOME_COLORS }), 'vec3');
    this.surfaceColors = uniformArray<'vec3'>(colors(surfaces, SURFACE_COLORS), 'vec3');
    // The key colour for the raw view, and the relief in w: one buffer for both (see surfaceProps).
    const relief = byId(biomes, BIOME_RELIEF, 0.5);
    this.biomeKey = uniformArray<'vec4'>(colors(biomes, BIOME_KEY).map((c, i) => new THREE.Vector4(c.x, c.y, c.z, relief[i])), 'vec4');
    this.surfaceKey = uniformArray<'vec3'>(colors(surfaces, SURFACE_KEY), 'vec3');
    const rough = byId(surfaces, SURFACE_ROUGHNESS, -1);
    const water = byId(surfaces, SURFACE_WATER, 0);
    const soft = byId(surfaces, SURFACE_SOFTNESS, 0.1);
    const ragged = byId(surfaces, SURFACE_RAGGED, 0);
    this.surfaceProps = uniformArray<'vec4'>(rough.map((r, i) => new THREE.Vector4(r, water[i], soft[i], ragged[i])), 'vec4');
    this.poolId = surfaces.find((c) => c.name === 'pool')?.id ?? -1;
    this.waterId = biomes.find((b) => b.name === 'water')?.id ?? -1;
    this.streamId = surfaces.find((c) => c.name === 'stream')?.id ?? -1;
    this.forestId = biomes.find((b) => b.name === 'forest')?.id ?? -1;
    this.canopyScale = channels.find((c) => c.name === 'canopy')?.scale ?? 0.25;
  }

  /**
   * A material reading a square RGBA mask texture `size` texels wide through the mesh's
   * uv (R biome id, G surface id and road coverage, B wetness, A canopy height; see
   * buildNodeMask). With `mask` null, every
   * mesh supplies its own texture as `userData.mask`, and the metres one texel spans as
   * `userData.texel` (otherwise `texel`).
   *
   * With `lines`, roads, paths and streams come from each mesh's own `userData.roads` texture
   * (see roadField, `size` texels across the mesh's `userData.size` metres from its origin)
   * instead of the mask; only bog pools stay on the mask.
   */
  material(size: number, mask: THREE.Texture | null, texel = 2, look: GroundLook = 'full', lines = false): THREE.MeshStandardNodeMaterial {
    const placeholder = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    const maskNode = texture(mask ?? placeholder);
    const roadNode = texture(new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1));
    // Runs before each mesh is drawn and points the shader at that mesh's textures.
    const perMesh = uniform(0).onObjectUpdate(({ object }) => {
      const data = object?.userData as { mask?: THREE.Texture; roads?: THREE.Texture } | undefined;
      if (mask === null && data?.mask) maskNode.value = data.mask;
      if (data?.roads) roadNode.value = data.roads;
      return 0;
    });
    const meshSize = uniform(1).onObjectUpdate(({ object }) => (object?.userData as { size?: number } | undefined)?.size ?? 1);
    const texelMetres = uniform(texel).onObjectUpdate(({ object }) => (object?.userData as { texel?: number } | undefined)?.texel ?? texel);

    if (look === 'flat') {
      const flat = new THREE.MeshStandardNodeMaterial({ metalness: 0, roughness: 1 });
      flat.colorNode = vec3(0.09, 0.11, 0.06);
      return flat;
    }

    const ground = positionWorld.xz;
    // The noise that breaks up colour and borders, read from a repeating texture (four
    // different noises, -1..1, one per channel) rather than worked out for every pixel;
    // none for the benchmark's 'noNoise'.
    const noiseMap = noiseTexture();
    const noise4 = (p: THREE.Node<'vec2'>): THREE.Node<'vec4'> => (look === 'noNoise' ? vec4(0) : texture(noiseMap, p.div(NOISE_CELLS)).mul(2).sub(1));
    const rock = float(1).sub(smoothstep(0.62, 0.8, normalWorld.y)); // bare rock from about 37° to 52°
    const tint = float(1)
      .add(noise4(ground.mul(0.9)).z.mul(0.1))
      .add(noise4(ground.mul(0.11)).w.mul(0.08))
      .add(noise4(ground.mul(0.013)).x.mul(0.06));

    const linear = (hex: number) => {
      const c = new THREE.Color(hex);
      return vec3(c.r, c.g, c.b);
    };
    const rockColor = linear(0x73736f);
    const deepForest = linear(0x26361f);

    /** Colour (rgb) and roughness (a) of the natural ground described by one mask texel. */
    const groundTexel = Fn(([texel]: [THREE.Node<'vec4'>]) => {
      const biome = int(texel.x.mul(255).add(0.5));
      const wet = texel.z;
      const canopy = texel.w.mul(255 * this.canopyScale);
      const isWater = biome.equal(int(this.waterId));

      const color = this.biomeColors.element(biome).mul(this.season.x)
        .add(this.autumnColors.element(biome).mul(this.season.y))
        .add(this.dormantColors.element(biome).mul(this.season.z))
        .toVar();
      // Tall forest shades its floor; wet ground is darker; steep ground is bare.
      color.assign(mix(color, deepForest, select(biome.equal(int(this.forestId)), clamp(canopy.div(22), 0, 1).mul(0.3), 0)));
      color.mulAssign(select(isWater, 1, float(1).sub(wet.mul(0.4))));
      color.assign(mix(color, rockColor, select(isWater, 0, rock)));
      color.mulAssign(select(isWater, 1, tint.mul(float(1).sub(this.wet.mul(0.28)))));
      return vec4(color, select(isWater, 0.3, float(1).sub(this.wet.mul(0.3))));
    });

    /** Road colour times coverage (rgb) and coverage (a) of one mask texel. */
    const roadTexel = Fn(([texel]: [THREE.Node<'vec4'>]) => {
      const packed = texel.y.mul(255).add(0.5).floor();
      const surface = packed.div(32).floor();
      // From the lines, only bog pools are left on the mask.
      const kept = lines ? select(int(surface).equal(int(this.poolId)), float(1), float(0)) : float(1);
      const coverage = packed.sub(surface.mul(32)).div(31).mul(kept);
      return vec4(this.surfaceColors.element(int(surface)).mul(coverage), coverage);
    });
    /** Fixed roughness of the surface in one mask texel, or -1 when it follows the weather. */
    const roadRoughness = Fn(([texel]: [THREE.Node<'vec4'>]): THREE.Node<'float'> => {
      const surface = texel.y.mul(255).add(0.5).floor().div(32).floor();
      return this.surfaceProps.element(int(surface)).x;
    });

    // Blend the four texels around the fragment ourselves: ids cannot be interpolated,
    // but the colours they stand for can. Land cover borders get a noise wobble so they
    // do not look gridded.
    const texels = (at: THREE.Node<'vec2'>) => {
      const cell = floor(at);
      const pick = (dx: number, dy: number) => maskNode.load(ivec2(clamp(cell.add(vec2(dx, dy)), 0, size - 1)));
      return { t00: pick(0, 0), t10: pick(1, 0), t01: pick(0, 1), t11: pick(1, 1), f: fract(at) };
    };
    const at = uv().mul(size - 1);
    const wobble = noise4(ground.mul(0.21)).xy.mul(0.45);
    const g = texels(at.add(wobble));
    const gBlend = smoothstep(0.2, 0.8, g.f);
    const natural = mix(
      mix(groundTexel(g.t00), groundTexel(g.t10), gBlend.x),
      mix(groundTexel(g.t01), groundTexel(g.t11), gBlend.x),
      gBlend.y,
    );

    // Roads, paths and streams: interpolate coverage smoothly and cut it at one half. The
    // cut follows the real edge closely, so they are not stepped like the 2 m samples.
    const r = texels(at);
    const road = mix(
      mix(roadTexel(r.t00), roadTexel(r.t10), r.f.x),
      mix(roadTexel(r.t01), roadTexel(r.t11), r.f.x),
      r.f.y,
    );
    const waterSurface = (t: THREE.Node<'vec4'>) => this.surfaceProps.element(int(t.y.mul(255).add(0.5).floor().div(32).floor())).y;
    let onRoad: THREE.Node<'float'> = smoothstep(0.4, 0.6, road.w);
    let roadBase: THREE.Node<'vec3'> = road.xyz.div(road.w.max(0.001));
    let fixedRough: THREE.Node<'float'> = roadRoughness(r.t00).max(roadRoughness(r.t11));
    let roadWater: THREE.Node<'float'> = max(waterSurface(r.t00), waterSurface(r.t11));
    if (lines) {
      // The distance from the nearest edge, blended between the four texels around, so the
      // cut at zero is a clean line. Where roads meet, likewise the distance from the top
      // road's edge, which cuts between it and the surface under it (both from the nearest
      // texel). Anti-aliased over about a pixel, or blended wider and made ragged for the
      // softer surfaces. Only plain loads and no screen derivatives here: WebGPU refuses a
      // shader that filters or takes derivatives where it may be inside a branch, as this
      // can be (water, snow).
      const p = positionLocal.xz.div(meshSize).mul(size - 1);
      const cell = floor(p);
      const f = fract(p);
      const tAt = (dx: number, dy: number) => roadNode.load(ivec2(clamp(cell.add(vec2(dx, dy)), 0, size - 1)));
      const raw = mix(mix(tAt(0, 0), tAt(1, 0), f.x), mix(tAt(0, 1), tAt(1, 1), f.x), f.y);
      const nearest = roadNode.load(ivec2(clamp(p.add(0.5).floor(), 0, size - 1)));
      const d = raw.x.mul(255).sub(128).div(ROAD_STEPS);
      const dTop = raw.w.mul(255).sub(128).div(ROAD_STEPS);
      const packed = nearest.y.mul(255).add(0.5).floor();
      const topId = packed.div(16).floor();
      const top = int(topId);
      const under = int(packed.sub(topId.mul(16)));
      const ragged = look === 'noNoise' ? float(0) : mx_noise_float(ground.mul(0.8));
      const topProps = this.surfaceProps.element(top);
      const underProps = this.surfaceProps.element(under);
      // How many metres of ground one pixel spans here: further, and more glancing, is more.
      const toCamera = cameraPosition.sub(positionWorld);
      const glancing = max(dot(normalWorld, toCamera.normalize()).abs(), 0.2);
      const pixel = toCamera.length().mul(this.pixelAngle).div(glancing);
      const topBlend = max(topProps.z, pixel.mul(0.75));
      const topShare = float(1).sub(smoothstep(topBlend.negate(), topBlend, dTop.add(ragged.mul(topProps.w))));
      const props = mix(underProps, topProps, topShare);
      const blend = max(props.z, pixel.mul(0.75));
      const lineCover = float(1).sub(smoothstep(blend.negate(), blend, d.add(ragged.mul(props.w)))).mul(nearest.z);
      const fromLine = lineCover.greaterThanEqual(onRoad);
      // Roughness -1 follows the weather; settle each before blending the two.
      const weatherRough = float(1).sub(this.wet.mul(0.6));
      const settled = (r: THREE.Node<'float'>) => select(r.greaterThanEqual(0), r, weatherRough);
      roadBase = select(fromLine, mix(this.surfaceColors.element(under), this.surfaceColors.element(top), topShare), roadBase);
      fixedRough = select(fromLine, mix(settled(underProps.x), settled(topProps.x), topShare), fixedRough);
      roadWater = select(fromLine, props.y, roadWater);
      onRoad = max(lineCover, onRoad);
    }
    const roadColor = roadBase.mul(tint.mul(0.6).add(0.4)).mul(float(1).sub(this.wet.mul(0.35)));
    // A wet road shines far more than wet moss.
    const roadRough = select(fixedRough.greaterThanEqual(0), fixedRough, float(1).sub(this.wet.mul(0.6)));

    // Relief: a height field of hummocks, roots and tufts (metres), its slope by differences a
    // little apart, scaled by the land cover's unevenness and left off roads and water, and
    // faded out with distance. It tilts the normal and shades the hollows.
    const reliefOf = (t: THREE.Node<'vec4'>) => this.biomeKey.element(int(t.x.mul(255).add(0.5))).w;
    const channel = ['x', 'y', 'z'] as const;
    const heightAt = (p: THREE.Node<'vec2'>): THREE.Node<'float'> =>
      RELIEF.reduce<THREE.Node<'float'>>((sum, { height, cell }, i) => sum.add(noise4(p.div(cell).add(i * 7.3))[channel[i]!].mul(height)), float(0));
    const step = 0.12;
    const h0 = heightAt(ground);
    const slope = vec2(heightAt(ground.add(vec2(step, 0))).sub(h0), heightAt(ground.add(vec2(0, step))).sub(h0)).div(step);
    const unevenness = mix(mix(reliefOf(g.t00), reliefOf(g.t10), gBlend.x), mix(reliefOf(g.t01), reliefOf(g.t11), gBlend.x), gBlend.y)
      .mul(float(1).sub(onRoad))
      .mul(float(1).sub(smoothstep(RELIEF_NEAR, RELIEF_FAR, cameraPosition.sub(positionWorld).length())));
    const tilted = normalWorld.sub(vec3(slope.x, 0, slope.y).mul(unevenness)).normalize();
    const hollow = float(1).add(h0.div(RELIEF[0].height + RELIEF[1].height).clamp(-1, 1).mul(HOLLOW_SHADE).mul(unevenness));
    const bare = vec4(mix(natural.xyz.mul(hollow), roadColor, onRoad), mix(natural.w, roadRough, onRoad));

    const snowColorNode = () => vec3(0.86, 0.9, 0.95).mul(float(0.96).add(mx_noise_float(ground.mul(0.7)).mul(0.04)));
    // Snow: above the line, more so facing north and in the hollows the noise picks out; none on
    // cliffs. Its noise is a large share of the ground's work, so it is left out (an early
    // branch, the same picture) wherever no snow can lie: well below the line without winter snow.
    const land = Fn(() => {
      const out = vec4(bare).toVar();
      If(this.snowDepth.greaterThan(0).or(positionWorld.y.add(SNOW_REACH).greaterThan(this.snowLine)), () => {
        const north = normalWorld.z.negate();
        const drift = mx_noise_float(ground.mul(0.004)).mul(70).add(mx_noise_float(ground.mul(0.03)).mul(18)).add(mx_noise_float(ground.mul(0.4)).mul(3));
        const flatEnough = smoothstep(0.5, 0.72, normalWorld.y);
        const lingering = smoothstep(this.snowLine, this.snowLine.add(20), positionWorld.y.add(drift).add(north.mul(110)));
        // Winter snow over everything, deeper higher up. While it is thin (first falls, the melt)
        // it lies in patches: in hollows and on north-facing ground first, last to go.
        const depth = this.snowDepth.mul(max(0.2, positionWorld.y.sub(this.snowReference).mul(this.snowGain.div(100)).add(1)));
        const patches = mx_noise_float(ground.mul(0.03)).mul(0.05).add(mx_noise_float(ground.mul(0.25)).mul(0.025)).add(north.mul(0.03));
        const winter = smoothstep(0.03, 0.12, depth.add(patches)).mul(mix(1, 0.85, onRoad));
        const snowy = max(lingering, winter).mul(flatEnough);
        // Roads are ploughed and driven: packed snow with the gravel showing through, so they can still be followed.
        const roadSnow = mix(snowColorNode(), roadColor, onRoad.mul(winter).mul(0.3));
        out.assign(vec4(mix(bare.xyz, roadSnow, snowy), mix(bare.w, 0.6, snowy)));
      });
      return out;
    })();

    // How much of this spot is water: the land-cover texels, and streams and pools on the road layer.
    const isWater = (t: THREE.Node<'vec4'>) => select(int(t.x.mul(255).add(0.5)).equal(int(this.waterId)), float(1), float(0));
    const lakeShare = mix(mix(isWater(g.t00), isWater(g.t10), gBlend.x), mix(isWater(g.t01), isWater(g.t11), gBlend.x), gBlend.y);
    const streamShare = onRoad.mul(roadWater);
    const water = max(lakeShare, streamShare);
    const shoreline = smoothstep(0.3, 0.6, water);

    /**
     * Inside a Fn: the water's colour (rgb, lit) and how much of the spot it covers (a), and
     * what it mirrors and sparkles (glow, unlit). Worked out only where there is water.
     */
    const waterLook = () => {
      const waterColor = vec4(0).toVar();
      const waterGlow = vec3(0).toVar();
      If(water.greaterThan(0.01), () => {
        // Depth, roughly: how much of the ground a few texels around is water too.
        const reach = 4;
        const far = (dx: number, dy: number) => isWater(maskNode.load(ivec2(clamp(floor(at).add(vec2(dx, dy)), 0, size - 1))));
        const deep = far(reach, 0).add(far(-reach, 0)).add(far(0, reach)).add(far(0, -reach)).mul(0.25).mul(lakeShare);
        // Ripples: two layers of noise drifting with the wind, steeper in a stronger wind or rain.
        const drift = this.windDirection.mul(time.mul(this.wind.mul(1.6).add(0.25)));
        const height = (p: THREE.Node<'vec2'>) =>
          mx_noise_float(p.mul(0.35).sub(drift.mul(0.35))).add(mx_noise_float(p.mul(1.1).sub(drift.mul(0.9)).add(vec2(time.mul(0.11), 0))).mul(0.45));
        const e = 0.6;
        const h0 = height(ground);
        // Far off, ripples smaller than a pixel would only shimmer: calm them down with distance.
        const distance = cameraPosition.sub(positionWorld).length();
        const near = float(1).sub(smoothstep(60, 500, distance));
        const steep = this.wind.mul(1.4).add(0.35).add(this.wet.mul(0.5)).mul(near.mul(0.8).add(0.2));
        const n = vec3(h0.sub(height(ground.add(vec2(e, 0)))).mul(steep), 1, h0.sub(height(ground.add(vec2(0, e)))).mul(steep)).normalize();
        const view = cameraPosition.sub(positionWorld).normalize();
        const facing = max(dot(n, view), 0);
        // The sky mirrored, strongly at a glancing angle, and a cartoon edge to it.
        const fresnel = float(0.05).add(pow(float(1).sub(facing), 4).mul(0.7)).clamp(0, 1);
        const sun = this.lightFrom;
        const glance = max(dot(reflect(view.negate(), n), sun), 0);
        // Crisp sparkles where the sun's reflection catches a ripple, and a soft sheen around them.
        const sparkle = smoothstep(0.9965, 0.9985, glance).mul(3).mul(near).add(pow(glance, 80).mul(0.35));
        // By night the moon's path across the water: brighter than its light alone, as eyes adjust.
        const shadowed = mix(cloudShadow.light, float(MOON_GLINT), this.moonlit);
        const sunLight = this.sunColor.mul(shadowed).mul(select(sun.y.greaterThan(0), 1, 0));
        // Shallows show the bed through tinted water; depths are dark blue-green.
        const shallow = vec3(0.16, 0.17, 0.1);
        const depth = vec3(0.02, 0.06, 0.075);
        const body = mix(shallow, depth, smoothstep(0.2, 1, deep.add(streamShare.mul(0.5))));
        // Foam lapping at the shore, and white water where a stream runs steeply.
        const lap = mx_noise_float(ground.mul(0.9).add(vec2(time.mul(0.35), time.mul(-0.2))));
        const edge = smoothstep(0.3, 0.55, water).mul(float(1).sub(smoothstep(0.65, 0.95, water)));
        const rapids = streamShare.mul(smoothstep(0.04, 0.14, float(1).sub(normalWorld.y)));
        const foam = max(edge.mul(smoothstep(0.05, 0.25, lap.add(edge.mul(0.3)))), rapids.mul(smoothstep(-0.2, 0.2, lap))).clamp(0, 1);
        // Ice: thinner near streams, which keep the water moving, and on the streams themselves;
        // none where a vehicle broke through. Thick ice carries the snow; thin ice shows dark.
        const iceThick = float(0).toVar();
        If(this.ice.greaterThan(0), () => {
          const isStream = (t: THREE.Node<'vec4'>) => {
            const packed = t.y.mul(255).add(0.5).floor();
            const surface = packed.div(32).floor();
            return select(int(surface).equal(int(this.streamId)).and(packed.sub(surface.mul(32)).greaterThan(13)), float(1), float(0));
          };
          const look = (dx: number, dy: number, metres: number) =>
            isStream(maskNode.load(ivec2(clamp(floor(at.add(vec2(dx, dy).mul(metres).div(texelMetres))), 0, size - 1))));
          let distance: THREE.Node<'float'> = float(2 * ICE.reach);
          for (const metres of [44, 30, 16, 6]) {
            let found: THREE.Node<'float'> = float(0);
            for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]] as const) found = max(found, look(dx, dy, metres));
            distance = select(found.greaterThan(0), float(metres), distance);
          }
          const share = select(streamShare.greaterThan(0.5), float(ICE.stream), float(ICE.mouth).add(smoothstep(0, 2 * ICE.reach, distance).mul(1 - ICE.mouth)));
          let open: THREE.Node<'float'> = float(0);
          for (let h = 0; h < ICE_HOLES; h++) {
            const hole = this.holeNodes.element(h);
            const off = positionWorld.xz.sub(vec2(hole.x, hole.y)).length();
            open = max(open, select(hole.z.greaterThan(0), float(1).sub(smoothstep(hole.z.sub(0.6), hole.z, off)), float(0)));
          }
          iceThick.assign(this.ice.mul(share).mul(float(1).sub(open)));
        });
        const frozen = smoothstep(0.02, 0.05, iceThick);
        // Bare ice is smooth, not rippled, and mottled with frozen-in bubbles and cracks.
        const mottle = float(0.88).add(mx_noise_float(ground.mul(0.15)).mul(0.12)).add(smoothstep(0.42, 0.5, mx_noise_float(ground.mul(0.6))).mul(0.15));
        const clearIce = mix(vec3(0.06, 0.09, 0.11), vec3(0.3, 0.36, 0.4), smoothstep(0.05, 0.3, iceThick)).mul(mottle);
        const iceFresnel = float(0.05).add(pow(float(1).sub(max(view.y, 0)), 4).mul(0.7)).clamp(0, 1);
        const snowOnIce = smoothstep(0.03, 0.12, this.snowDepth).mul(smoothstep(0.12, 0.22, iceThick));
        const iceColor = mix(clearIce, snowColorNode(), snowOnIce);
        const open = float(1).sub(frozen);
        waterColor.assign(vec4(mix(mix(body.mul(float(1).sub(fresnel)), vec3(0.82, 0.86, 0.86), foam), iceColor, frozen), shoreline));
        waterGlow.assign(
          this.sky.mul(fresnel).mul(0.85).add(sunLight.mul(sparkle)).mul(float(1).sub(foam)).mul(open)
            .add(this.sky.mul(iceFresnel).mul(0.45).mul(frozen).mul(float(1).sub(snowOnIce)))
            .mul(shoreline),
        );
      });
      return { color: waterColor, glow: waterGlow };
    };
    const shaded = Fn(() => {
      const w = waterLook().color;
      return vec4(mix(land.xyz, w.xyz, w.w), mix(land.w, 1, w.w));
    })();
    const waterGlow = Fn(() => waterLook().glow)();

    // Raw mask views use the nearest texel, unblended.
    const t00 = r.t00;
    const packed = t00.y.mul(255).add(0.5).floor();
    const slopeDegrees = normalWorld.y.clamp(0, 1).acos().mul(180 / Math.PI);
    const view = this.view;
    const raw = select(
      view.lessThan(1.5),
      this.biomeKey.element(int(t00.x.mul(255).add(0.5))).xyz,
      select(
        view.lessThan(2.5),
        this.surfaceKey.element(int(packed.div(32).floor())),
        select(
          view.lessThan(3.5),
          vec3(t00.z),
          select(view.lessThan(4.5), vec3(t00.w.mul((255 * this.canopyScale) / 25)), vec3(slopeDegrees.div(45))),
        ),
      ),
    );
    const plain = view.lessThan(0.5);

    const material = new THREE.MeshStandardNodeMaterial({ metalness: 0 });
    material.colorNode = select(plain, shaded.xyz, raw).add(perMesh);
    material.roughnessNode = select(plain, shaded.w, 1);
    // Water lies flat; the raw views show the plain slope.
    const surface = mix(tilted, normalWorld, select(plain, shoreline, float(1))).normalize();
    material.normalNode = cameraViewMatrix.mul(vec4(surface, 0)).xyz.normalize();
    material.emissiveNode = select(plain, waterGlow, vec3(0));
    return material;
  }
}
