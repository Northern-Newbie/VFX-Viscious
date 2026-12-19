import type {
  DriveAssetCategory,
  ExportTarget,
  MaterialArchetype,
  MudShaderParams,
} from '../types/shader';

export const MATERIAL_PRESETS: Record<MaterialArchetype, MudShaderParams> = {
  'chocolate-glaze': {
    archetype: 'chocolate-glaze',
    albedoHex: '#3b2419',
    subsurfaceTintHex: '#6b4632',
    baseRoughness: 0.18,
    clearcoat: 0.98,
    clearcoatRoughness: 0.06,
    stylizedSpecular: 0.65,
    thickness: 0.014,
    edgeSoftness: 0.045,
    viscosity: 0.36,
    grainStrength: 0.04,
    fluidLevel: 0.56,
    floorLevel: 0.14,
    dripSpeed: 0.38,
    dryingRate: 0.12,
    meniscusHeight: 0.075,
  },
  'tidal-sludge': {
    archetype: 'tidal-sludge',
    albedoHex: '#5e625d',
    subsurfaceTintHex: '#424642',
    baseRoughness: 0.50,
    clearcoat: 0.44,
    clearcoatRoughness: 0.24,
    stylizedSpecular: 0.15,
    thickness: 0.026,
    edgeSoftness: 0.065,
    viscosity: 0.86,
    grainStrength: 0.78,
    fluidLevel: 0.56,
    floorLevel: 0.14,
    dripSpeed: 0.16,
    dryingRate: 0.22,
    meniscusHeight: 0.105,
  },
};

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function clampRange(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export interface VertexCoatingInput {
  currentCoating: number;
  currentWetness: number;
  worldY: number;
  normalY: number;
  fluidLevel: number;
  viscosity: number;
  dripSpeed: number;
  dryingRate: number;
  dt: number;
}

export interface VertexCoatingOutput {
  coating: number;
  wetness: number;
}

/**
 * Pure persistent submersion & viscous drainage step per vertex.
 * Mirrors Blender Dynamic Paint wetmaps / VRChat Custom Render Texture persistence.
 */
export function stepVertexCoating(input: VertexCoatingInput): VertexCoatingOutput {
  const dt = clampRange(input.dt, 0, 0.25);
  const submergenceDepth = input.fluidLevel - input.worldY;
  let coating = clamp01(input.currentCoating);
  let wetness = clamp01(input.currentWetness);

  // Submerged or touching meniscus band -> rapidly accumulate thick coating & full wetness
  const meniscusBand = 0.06;
  if (submergenceDepth >= -meniscusBand) {
    const immersionFactor = clamp01((submergenceDepth + meniscusBand) / (meniscusBand + 0.11));
    const targetCoat = Math.max(coating, clamp01(0.5 + immersionFactor * 0.5));
    const accumRate = 9.0 + (1 - input.viscosity) * 4.5;
    coating += (targetCoat - coating) * (1 - Math.exp(-accumRate * dt));
    wetness = Math.max(wetness, clamp01(0.7 + immersionFactor * 0.3));
    return { coating: clamp01(coating), wetness: clamp01(wetness) };
  }

  // Above fluid surface: viscous cling retains coating, gravity slowly drains steeper surfaces
  if (coating > 0.0005) {
    const slopeFactor = clampRange(1.0 - Math.max(0, input.normalY) * 0.55, 0.35, 1.25);
    const clingFactor = 1.0 - clampRange(input.viscosity, 0.1, 1.0) * 0.78;
    const drainRate = input.dripSpeed * 0.085 * slopeFactor * clingFactor;
    coating = Math.max(0, coating - drainRate * dt);

    const thicknessShield = 0.35 + coating * 0.65;
    const dryDelta = (input.dryingRate * 0.15 * dt) / thicknessShield;
    wetness = Math.max(0, wetness - dryDelta);
  } else {
    coating = 0;
    wetness = Math.max(0, wetness - 0.5 * dt);
  }

  return { coating: clamp01(coating), wetness: clamp01(wetness) };
}

/**
 * Computes thick concentric viscous toroidal swells and adhesive meniscus collar
 * around a dunking subject (matching broad oil-like folds in thick mud baths).
 */
export function computeMeniscusLift(
  radialDistance: number,
  bodyRadius: number,
  verticalVelocity: number,
  meniscusHeight: number,
  viscosity: number,
  time: number,
): number {
  const safeDist = Math.max(0, radialDistance);
  const edgeOffset = safeDist - bodyRadius;

  // Thick adhesive meniscus collar right around the subject perimeter
  const collarWidth = 0.14 + viscosity * 0.16;
  const collar = Math.exp(-(edgeOffset * edgeOffset) / (2 * collarWidth * collarWidth));
  const dragBias = clampRange(verticalVelocity * 0.45, -0.35, 0.65);
  const meniscus = collar * meniscusHeight * (0.72 + dragBias);

  // Broad, thick toroidal swells radiating slowly outward
  const waveFreq = 5.4 - viscosity * 2.1;
  const waveSpeed = 2.0 - viscosity * 1.1;
  const damping = Math.exp(-Math.max(0, edgeOffset) * (0.95 + viscosity * 0.85));
  const waveAmp = Math.min(0.052, Math.abs(verticalVelocity) * 0.045 + 0.014);
  const swell = Math.sin(safeDist * waveFreq - time * waveSpeed) * damping * waveAmp;

  return meniscus + swell;
}

export interface DunkPose {
  verticalOffset: number;
  verticalVelocity: number;
  swayAngle: number;
  crouchFactor: number;
}

/**
 * Smooth dance-crouch dunking kinematics curve (lower into mud, hold briefly, rise and sway).
 */
export function computeDunkCyclePose(phaseSeconds: number, speed: number): DunkPose {
  const omega = 0.72 * clampRange(speed, 0.1, 3.0);
  const t = phaseSeconds * omega;
  const raw = Math.sin(t);
  const crouchFactor = clamp01(0.5 - 0.5 * Math.cos(t));
  const verticalOffset = -0.68 * Math.pow(crouchFactor, 1.35) + 0.18;
  const verticalVelocity =
    -0.68 * 1.35 * Math.pow(Math.max(0.0001, crouchFactor), 0.35) * 0.5 * raw * omega;
  const swayAngle = Math.sin(t * 0.5) * 0.14;

  return {
    verticalOffset,
    verticalVelocity,
    swayAngle,
    crouchFactor,
  };
}

export const STAGE_POOL_RADIUS = 4.85;

export interface StageCameraScope {
  minDistance: number;
  maxDistance: number;
  minPolarAngle: number;
  maxPolarAngle: number;
  far: number;
  fogDensity: number;
  heroDistance: number;
  wideDistance: number;
}

/**
 * Scales OrbitControls zoom limits, vertical polar orbit freedom (including bottom-to-top views),
 * camera far plane, and fog density proportionally to the mud arena radius.
 */
export function computeStageCameraScope(
  poolRadius: number = STAGE_POOL_RADIUS,
): StageCameraScope {
  const safeR = Math.max(1.5, poolRadius);
  return {
    minDistance: 0.95,
    maxDistance: Number((safeR * 3.4).toFixed(2)),
    minPolarAngle: 0.05,
    maxPolarAngle: Number((Math.PI * 0.88).toFixed(4)),
    far: Math.max(60, Math.round(safeR * 24)),
    fogDensity: Number((0.105 / safeR).toFixed(4)),
    heroDistance: Number((safeR * 1.12).toFixed(2)),
    wideDistance: Number((safeR * 2.15).toFixed(2)),
  };
}

/**
 * Computes deterministic X-axis stage placement for Slot 1 / Slot 2 characters.
 */
export function computeCharacterSlotX(
  slot: 1 | 2,
  secondaryEnabled: boolean,
  spacing: number,
): number {
  const safeSpacing = clampRange(spacing, 0, 3.2);
  if (!secondaryEnabled) return slot === 1 ? 0 : safeSpacing;
  return slot === 1 ? -safeSpacing : safeSpacing;
}

/**
 * Computes clamped audio playback timestamp synced to MMD motion time + user offset.
 */
export function computeSyncedAudioTime(
  motionTimeSec: number,
  audioOffsetSec: number,
  audioDurationSec: number,
): number {
  const raw = Math.max(0, motionTimeSec + audioOffsetSec);
  if (!Number.isFinite(audioDurationSec) || audioDurationSec <= 0) {
    return raw;
  }
  return Math.min(Math.max(0, audioDurationSec - 0.02), raw);
}

/**
 * Selects the highest-compatibility muxed video+audio container/codec supported by MediaRecorder.
 */
export function selectSupportedMuxMimeType(
  isTypeSupported: (mime: string) => boolean,
): { mimeType: string; extension: 'mp4' | 'webm' } | null {
  const candidates: Array<{ mimeType: string; extension: 'mp4' | 'webm' }> = [
    { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', extension: 'mp4' },
    { mimeType: 'video/mp4', extension: 'mp4' },
    { mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm' },
    { mimeType: 'video/webm;codecs=vp8,opus', extension: 'webm' },
    { mimeType: 'video/webm', extension: 'webm' },
  ];
  for (const c of candidates) {
    if (isTypeSupported(c.mimeType)) return c;
  }
  return null;
}

/**
 * Classifies a Google Drive file by mimeType and extension for VFX & MMD workflow filtering.
 */
export function classifyDriveAsset(
  name: string,
  mimeType: string,
):
  | 'folder'
  | 'image'
  | 'video'
  | 'model3d'
  | 'pack'
  | 'motion'
  | 'audio'
  | 'shader'
  | 'other' {
  if (mimeType === 'application/vnd.google-apps.folder') {
    return 'folder';
  }
  const lower = name.toLowerCase();
  if (
    lower.endsWith('.zip') ||
    mimeType === 'application/zip' ||
    mimeType === 'application/x-zip-compressed'
  ) {
    return 'pack';
  }
  if (/\.(vmd|vpd|bvh)$/i.test(lower)) {
    return 'motion';
  }
  if (
    mimeType.startsWith('video/') ||
    /\.(mp4|webm|mov|m4v|mkv|avi)$/i.test(lower)
  ) {
    return 'video';
  }
  if (
    mimeType.startsWith('audio/') ||
    /\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i.test(lower)
  ) {
    return 'audio';
  }
  if (
    mimeType.startsWith('image/') ||
    /\.(png|jpe?g|webp|gif|bmp|tga|hdr|exr)$/i.test(lower)
  ) {
    return 'image';
  }
  if (/\.(pmx|pmd|glb|gltf|fbx|obj|vrm|blend)$/i.test(lower)) {
    return 'model3d';
  }
  if (
    mimeType.startsWith('text/') ||
    mimeType === 'application/json' ||
    /\.(fx|fxsub|hlsl|glsl|shader|cginc|py|md|txt|json|yaml|yml)$/i.test(lower)
  ) {
    return 'shader';
  }
  return 'other';
}

/**
 * Formats seconds into `m:ss` for video reference timestamp labels and frame capture filenames.
 */
export function formatVideoTimestamp(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? Math.floor(seconds) : 0);
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * Parses either `m:ss` (e.g. `1:25`) or plain seconds (`27`, `85.5`) into non-negative seconds.
 */
export function parseTimestampInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes(':')) {
    const parts = trimmed.split(':');
    if (parts.length !== 2) return null;
    const mins = Number(parts[0]);
    const secs = Number(parts[1]);
    if (!Number.isFinite(mins) || !Number.isFinite(secs) || mins < 0 || secs < 0) {
      return null;
    }
    return mins * 60 + secs;
  }
  const val = Number(trimmed);
  if (!Number.isFinite(val) || val < 0) return null;
  return val;
}

/**
 * Builds a properly escaped Google Drive v3 `q` search query.
 */
export function buildDriveSearchQuery(
  folderId: string,
  searchTerm: string,
  category: DriveAssetCategory,
): string {
  const clauses: string[] = ['trashed = false'];
  const trimmed = searchTerm.trim();

  if (trimmed.length > 0) {
    const escaped = trimmed.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    clauses.push(`name contains '${escaped}'`);
  } else if (folderId) {
    const safeFolder = folderId.replace(/'/g, "\\'");
    clauses.push(`'${safeFolder}' in parents`);
  }

  if (category === 'image') {
    clauses.push(
      "(mimeType = 'application/vnd.google-apps.folder' or mimeType contains 'image/')",
    );
  } else if (category === 'video') {
    clauses.push(
      "(mimeType = 'application/vnd.google-apps.folder' or mimeType contains 'video/' or name contains '.mp4' or name contains '.webm' or name contains '.mov' or name contains '.m4v')",
    );
  } else if (category === 'model3d') {
    clauses.push(
      "(mimeType = 'application/vnd.google-apps.folder' or name contains '.pmx' or name contains '.pmd' or name contains '.zip' or name contains '.glb' or name contains '.gltf' or name contains '.blend' or name contains '.fbx' or name contains '.vrm')",
    );
  } else if (category === 'motion') {
    clauses.push(
      "(mimeType = 'application/vnd.google-apps.folder' or name contains '.vmd' or name contains '.vpd' or name contains '.bvh' or name contains '.zip')",
    );
  } else if (category === 'audio') {
    clauses.push(
      "(mimeType = 'application/vnd.google-apps.folder' or mimeType contains 'audio/' or name contains '.mp3' or name contains '.wav' or name contains '.ogg' or name contains '.m4a' or name contains '.flac' or name contains '.zip')",
    );
  } else if (category === 'shader') {
    clauses.push(
      "(mimeType = 'application/vnd.google-apps.folder' or mimeType contains 'text/' or mimeType = 'application/json' or name contains '.fx' or name contains '.hlsl' or name contains '.shader' or name contains '.py' or name contains '.md' or name contains '.json')",
    );
  }

  return clauses.join(' and ');
}

function hexToRgbTuple(hex: string): [string, string, string] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return ['0.231', '0.141', '0.098'];
  const r = (((num >> 16) & 255) / 255).toFixed(3);
  const g = (((num >> 8) & 255) / 255).toFixed(3);
  const b = ((num & 255) / 255).toFixed(3);
  return [r, g, b];
}

/**
 * Generates pipeline-ready shader & node code directly from live parameters.
 */
export function generatePipelineCode(target: ExportTarget, params: MudShaderParams): string {
  const [r, g, b] = hexToRgbTuple(params.albedoHex);
  const [sr, sg, sb] = hexToRgbTuple(params.subsurfaceTintHex);
  const presetLabel =
    params.archetype === 'chocolate-glaze' ? 'Chocolate-Glaze Sheath' : 'Tidal-Flat Sludge';

  if (target === 'glsl') {
    return `// ViscousFX GLSL Fragment Snippet — ${presetLabel}
uniform vec3 uMudAlbedo;        // vec3(${r}, ${g}, ${b})
uniform vec3 uSubsurfaceTint;   // vec3(${sr}, ${sg}, ${sb})
uniform float uThickness;       // ${params.thickness.toFixed(4)}
uniform float uBaseRoughness;   // ${params.baseRoughness.toFixed(2)}
uniform float uClearcoat;       // ${params.clearcoat.toFixed(2)}
uniform float uClearcoatRough;  // ${params.clearcoatRoughness.toFixed(2)}
uniform float uStylizedSpec;    // ${params.stylizedSpecular.toFixed(2)}
uniform float uEdgeSoftness;    // ${params.edgeSoftness.toFixed(3)}
uniform float uGrainStrength;   // ${params.grainStrength.toFixed(2)}

// Razor-sharp bulbous drip shoreline + dark contact rim
float coatMask = smoothstep(0.12, 0.12 + max(0.02, uEdgeSoftness), rawCoat);
float contactRim = smoothstep(0.06, 0.12, rawCoat) * (1.0 - coatMask);

// Preserve subtle underlying seam shading under full sheath
vec3 wetAlbedo = uMudAlbedo * mix(1.0, 0.78, vWetness);
vec3 mudColor  = mix(wetAlbedo, uSubsurfaceTint, edgeRim * 0.35);

// Crisp stepped anime/glaze specular crescent over clearcoat
float specRibbon = smoothstep(0.84, 0.91, pow(max(dot(N, H), 0.0), 42.0)) * uStylizedSpec * coatMask;
finalColor += vec3(1.0, 0.96, 0.91) * specRibbon * 0.55;`;
  }

  if (target === 'unity-hlsl') {
    return `// Unity / VRChat HLSL Surface Coating Block — ${presetLabel}
// Pair with Custom Render Texture (CRT) or World-Y Peak Submersion Buffer
Properties {
    _MudColor ("Mud Albedo", Color) = (${r}, ${g}, ${b}, 1)
    _RimTint ("Thin Edge Tint", Color) = (${sr}, ${sg}, ${sb}, 1)
    _FluidLevel ("World Fluid Y", Float) = ${params.fluidLevel.toFixed(3)}
    _CoatThickness ("Sheath Extrusion", Range(0, 0.05)) = ${params.thickness.toFixed(4)}
    _EdgeSoftness ("Bulbous Mask Feather", Range(0.02, 0.40)) = ${params.edgeSoftness.toFixed(3)}
    _MudRoughness ("Bulk Roughness", Range(0.05, 0.95)) = ${params.baseRoughness.toFixed(2)}
    _Clearcoat ("Wet Clearcoat", Range(0, 1)) = ${params.clearcoat.toFixed(2)}
    _ClearcoatRoughness ("Clearcoat Roughness", Range(0.02, 0.6)) = ${params.clearcoatRoughness.toFixed(2)}
    _StylizedSpecular ("Crisp Glaze Ribbons", Range(0, 1)) = ${params.stylizedSpecular.toFixed(2)}
    _Viscosity ("Yield Stress Viscosity", Range(0.1, 1)) = ${params.viscosity.toFixed(2)}
    _SiltGrain ("Silt Micro-Relief", Range(0, 1)) = ${params.grainStrength.toFixed(2)}
}

// Conformable normal-offset shell preserving garment seams & silhouette
v.vertex.xyz += v.normal * (coatMask * _CoatThickness * (1.0 + edgeBead * _Viscosity * 0.45));

// Fragment dual-lobe BRDF + crisp stepped glaze highlight
float contactAO = 1.0 - smoothstep(0.06, 0.12, rawCoat) * (1.0 - coatMask) * 0.55;
o.Albedo = lerp(baseAlbedo * contactAO, _MudColor.rgb * lerp(1.0, 0.78, wetness), coatMask);
o.Smoothness = lerp(baseSmoothness, 1.0 - lerp(_MudRoughness + 0.22, _MudRoughness, wetness), coatMask);
o.CoatMask = _Clearcoat * lerp(0.28, 1.0, wetness) * coatMask;
o.CoatSmoothness = 1.0 - _ClearcoatRoughness;`;
  }

  if (target === 'blender-bpy') {
    return `# Blender Python (bpy) Principled BSDF Mud Shader Builder — ${presetLabel}
# Combine with Dynamic Paint Wetmap ('dp_wetmap') + Geometry Nodes Overhang Drip Strands
import bpy

mat = bpy.data.materials.new(name="ViscousFX_${params.archetype.replace('-', '_')}")
mat.use_nodes = True
nt = mat.node_tree
bsdf = nt.nodes.get("Principled BSDF")

# Conformable Glaze / Sludge Material + Dual-Lobe Wet Coat
bsdf.inputs["Base Color"].default_value = (${r}, ${g}, ${b}, 1.0)
bsdf.inputs["Roughness"].default_value = ${params.baseRoughness.toFixed(3)}
bsdf.inputs["Coat Weight"].default_value = ${params.clearcoat.toFixed(3)}
bsdf.inputs["Coat Roughness"].default_value = ${params.clearcoatRoughness.toFixed(3)}
bsdf.inputs["Coat IOR"].default_value = 1.48
bsdf.inputs["Subsurface Weight"].default_value = ${(params.archetype === 'chocolate-glaze' ? 0.14 : 0.05).toFixed(2)}

# Sharp Bulbous Wetmap Threshold -> Conformable Normal Displacement
attr = nt.nodes.new("ShaderNodeAttribute")
attr.attribute_name = "dp_wetmap"

ramp = nt.nodes.new("ShaderNodeMapRange")
ramp.inputs["From Min"].default_value = 0.12
ramp.inputs["From Max"].default_value = ${(0.12 + params.edgeSoftness).toFixed(3)}

disp = nt.nodes.new("ShaderNodeDisplacement")
disp.inputs["Scale"].default_value = ${params.thickness.toFixed(4)}
disp.inputs["Midlevel"].default_value = 0.0

nt.links.new(attr.outputs["Fac"], ramp.inputs["Value"])
nt.links.new(ramp.outputs["Result"], disp.inputs["Height"])
nt.links.new(disp.outputs["Displacement"], nt.nodes["Material Output"].inputs["Displacement"])`;
  }

  return `// Ray-MMD / MME Material Controller Parameters — ${presetLabel}
// Drop into material_mud_coating.fx alongside World-Y Submersion Mask
#define ALBEDO_MAP_FROM 0
const float3 albedo = float3(${r}, ${g}, ${b});
const float3 edgeTint = float3(${sr}, ${sg}, ${sb});

// Smoothness = 1.0 - Roughness in Ray-MMD PBR
const float smoothness = ${(1 - params.baseRoughness).toFixed(3)};
const float metalness  = 0.00;
const float specular   = ${(0.45 + params.clearcoat * 0.45).toFixed(3)};

// Clearcoat Wet Sheath Layer (Ray-MMD Custom Material Type = 6)
#define CUSTOM_ENABLE 6
const float customA = ${params.clearcoat.toFixed(3)};            // Clearcoat Intensity
const float customB = ${(1 - params.clearcoatRoughness).toFixed(3)}; // Clearcoat Smoothness

// Submersion, Bulbous Rim & Stylized Glaze Specular Uniforms
float FluidLevelY      : CONTROLOBJECT < string name = "MudSurface.pmx"; string item = "Center"; >;
float CoatThickness    = ${params.thickness.toFixed(4)};
float EdgeFeather      = ${params.edgeSoftness.toFixed(3)};
float StylizedRibbons  = ${params.stylizedSpecular.toFixed(2)};
float SiltBumpScale    = ${(params.grainStrength * 1.5).toFixed(3)};`;
}
