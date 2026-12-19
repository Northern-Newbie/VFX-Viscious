import * as THREE from 'three';
import type { DebugPass, MudShaderParams } from '../types/shader';
import type { ProceduralTextureBundle } from './proceduralTextures';

export interface MudUniformSet {
  uTime: { value: number };
  uMudColor: { value: THREE.Color };
  uSubsurfaceTint: { value: THREE.Color };
  uBaseColor: { value: THREE.Color };
  uFluidLevel: { value: number };
  uThickness: { value: number };
  uEdgeSoftness: { value: number };
  uViscosity: { value: number };
  uGrainStrength: { value: number };
  uMudRoughness: { value: number };
  uClearcoat: { value: number };
  uClearcoatRoughness: { value: number };
  uStylizedSpecular: { value: number };
  uDripSpeed: { value: number };
  uDebugPass: { value: number };
  uSiltMap: { value: THREE.Texture };
  uFlowMap: { value: THREE.Texture };
}

export interface SubjectMaterialOptions {
  map?: THREE.Texture | null;
  baseColorHex?: string;
  doubleSided?: boolean;
  opacity?: number;
}

export function debugPassToInt(pass: DebugPass): number {
  switch (pass) {
    case 'mask':
      return 1;
    case 'wetness':
      return 2;
    case 'normals':
      return 3;
    case 'roughness':
      return 4;
    default:
      return 0;
  }
}

export function createMudUniforms(
  params: MudShaderParams,
  textures: ProceduralTextureBundle,
): MudUniformSet {
  return {
    uTime: { value: 0 },
    uMudColor: { value: new THREE.Color(params.albedoHex) },
    uSubsurfaceTint: { value: new THREE.Color(params.subsurfaceTintHex) },
    uBaseColor: { value: new THREE.Color('#b09f90') },
    uFluidLevel: { value: params.fluidLevel },
    uThickness: { value: params.thickness },
    uEdgeSoftness: { value: params.edgeSoftness },
    uViscosity: { value: params.viscosity },
    uGrainStrength: { value: params.grainStrength },
    uMudRoughness: { value: params.baseRoughness },
    uClearcoat: { value: params.clearcoat },
    uClearcoatRoughness: { value: params.clearcoatRoughness },
    uStylizedSpecular: { value: params.stylizedSpecular },
    uDripSpeed: { value: params.dripSpeed },
    uDebugPass: { value: 0 },
    uSiltMap: { value: textures.siltGrainMap },
    uFlowMap: { value: textures.dripFlowMap },
  };
}

export function syncMudUniforms(
  uniforms: MudUniformSet,
  params: MudShaderParams,
  debugPass: DebugPass,
  elapsedTime: number,
): void {
  uniforms.uTime.value = elapsedTime;
  uniforms.uMudColor.value.set(params.albedoHex);
  uniforms.uSubsurfaceTint.value.set(params.subsurfaceTintHex);
  uniforms.uFluidLevel.value = params.fluidLevel;
  uniforms.uThickness.value = params.thickness;
  uniforms.uEdgeSoftness.value = params.edgeSoftness;
  uniforms.uViscosity.value = params.viscosity;
  uniforms.uGrainStrength.value = params.grainStrength;
  uniforms.uMudRoughness.value = params.baseRoughness;
  uniforms.uClearcoat.value = params.clearcoat;
  uniforms.uClearcoatRoughness.value = params.clearcoatRoughness;
  uniforms.uStylizedSpecular.value = params.stylizedSpecular;
  uniforms.uDripSpeed.value = params.dripSpeed;
  uniforms.uDebugPass.value = debugPassToInt(debugPass);
}

/**
 * Physically-based subject material extended with custom GLSL:
 * - Preserves original diffuse textures & alpha cutouts on loaded PMX/GLB models
 * - Conformable normal-offset sheath extrusion preserving garment seams & contours
 * - Razor-sharp bulbous drip-lobe boundary with dark contact-occlusion rim
 * - Dual-lobe wet clearcoat + optional crisp stylized anime/glaze specular ribbons
 */
export function createViscousSubjectMaterial(
  uniforms: MudUniformSet,
  options: SubjectMaterialOptions = {},
): THREE.MeshPhysicalMaterial {
  const hasTex = Boolean(options.map);
  const opacity = options.opacity ?? 1.0;

  const material = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(
      options.baseColorHex ?? (hasTex ? '#ffffff' : '#b09f90'),
    ),
    map: options.map ?? null,
    roughness: 0.62,
    metalness: 0.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.08,
    ior: 1.48,
    envMapIntensity: 1.15,
    side: options.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    transparent: opacity < 0.99,
    opacity,
    alphaTest: hasTex ? 0.35 : 0,
  });

  material.customProgramCacheKey = () =>
    `viscousfx_subject_v2_${hasTex ? 'tex' : 'clay'}_${options.doubleSided ? 'ds' : 'fs'}`;

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aCoating;
        attribute float aWetness;
        uniform float uThickness;
        uniform float uEdgeSoftness;
        uniform float uViscosity;
        uniform float uTime;
        uniform float uDripSpeed;
        varying float vCoating;
        varying float vWetness;
        varying vec3 vWorldPos;
        varying vec3 vWorldNorm;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vCoating = clamp(aCoating, 0.0, 1.0);
        vWetness = clamp(aWetness, 0.0, 1.0);

        float vMask = smoothstep(0.10, 0.10 + max(0.025, uEdgeSoftness), vCoating);
        // Thick bulbous meniscus bead along the shoreline of the coating sheath
        float vEdgeBead = smoothstep(0.02, 0.35, vMask) * (1.0 - smoothstep(0.45, 0.95, vMask));
        float vClump = 0.5 + 0.5 * sin(position.x * 22.0 + position.y * 17.0 - uTime * uDripSpeed * 0.55)
                     * cos(position.z * 19.0 - position.y * 13.0);
        float vDisp = (vMask + vEdgeBead * (0.35 + uViscosity * 0.55)) * uThickness
                    * (0.88 + vClump * uViscosity * 0.42);
        transformed += normalize(objectNormal) * vDisp;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 vfxWorldPos = modelMatrix * vec4(transformed, 1.0);
        vWorldPos = vfxWorldPos.xyz;
        vWorldNorm = normalize(mat3(modelMatrix) * objectNormal);`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform vec3 uMudColor;
        uniform vec3 uSubsurfaceTint;
        uniform vec3 uBaseColor;
        uniform float uFluidLevel;
        uniform float uEdgeSoftness;
        uniform float uViscosity;
        uniform float uGrainStrength;
        uniform float uMudRoughness;
        uniform float uClearcoat;
        uniform float uClearcoatRoughness;
        uniform float uStylizedSpecular;
        uniform float uDripSpeed;
        uniform float uDebugPass;
        uniform sampler2D uSiltMap;
        uniform sampler2D uFlowMap;
        varying float vCoating;
        varying float vWetness;
        varying vec3 vWorldPos;
        varying vec3 vWorldNorm;`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        // Cylindrical drip-lobe flow coordinates for smooth hanging teardrop tongues
        float vfxAngle = atan(vWorldPos.z, vWorldPos.x) / 6.2831853 + 0.5;
        float flowShift = uTime * (0.03 + uDripSpeed * 0.12) * (1.0 - uViscosity * 0.6);
        vec2 flowUv = vec2(vfxAngle * 3.4, vWorldPos.y * 1.25 + flowShift);
        float dripTex = texture2D(uFlowMap, flowUv).r;
        // Multi-frequency hanging lobe wave so boundaries form rounded U-shaped drips
        float lobeWave = 0.5 + 0.5 * sin(vfxAngle * 37.699 + sin(vWorldPos.y * 5.0) * 0.8);
        float lobeDetail = 0.5 + 0.5 * cos(vfxAngle * 62.83 + vWorldPos.y * 3.5);
        float dripLobe = (dripTex * 0.6 + lobeWave * 0.28 + lobeDetail * 0.12) - 0.42;

        // Tri-planar silt micro-grain for creamy tidal-flat sludge
        vec2 siltUvA = vWorldPos.xy * 3.8;
        vec2 siltUvB = vWorldPos.zy * 3.8;
        float siltA = texture2D(uSiltMap, siltUvA).r;
        float siltB = texture2D(uSiltMap, siltUvB).r;
        float siltGrain = mix(siltA, siltB, smoothstep(0.3, 0.7, abs(vWorldNorm.x)));

        // Razor-sharp bulbous coating shoreline (matches reference frames)
        float rawCoat = clamp(vCoating + dripLobe * (0.16 + (1.0 - uViscosity) * 0.14) * smoothstep(0.03, 0.48, vCoating), 0.0, 1.0);
        float coatThresh = 0.12;
        float coatMask = smoothstep(coatThresh, coatThresh + max(0.02, uEdgeSoftness), rawCoat);

        // Raised rounded meniscus edge + crisp dark contact-occlusion line on dry side
        float edgeRim = smoothstep(0.02, 0.35, coatMask) * (1.0 - smoothstep(0.45, 0.94, coatMask));
        float contactShadowLine = smoothstep(coatThresh - 0.045, coatThresh + 0.005, rawCoat) * (1.0 - coatMask);
        float wetHalo = smoothstep(0.02, 0.14, vWetness) * (1.0 - coatMask);

        float wetFactor = clamp(vWetness, 0.0, 1.0);

        // Preserve subtle underlying seam/garment luminance contrast under full sheath
        float underLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
        float seamContour = mix(0.86, 1.08, clamp(underLuma, 0.0, 1.0));

        vec3 mudBase = uMudColor * mix(1.06, 0.78, wetFactor) * mix(1.0, seamContour, 0.28);
        mudBase *= (1.0 + (siltGrain - 0.5) * uGrainStrength * 0.22);
        // Warm cocoa/glaze bounce tint at thin rounded rims
        mudBase = mix(mudBase, uSubsurfaceTint, edgeRim * (0.36 - uViscosity * 0.16));

        // Darken uncovered surface subtly at wet halo & crisp contact-AO edge right under rim
        vec3 drySurface = diffuseColor.rgb * (1.0 - wetHalo * 0.14) * (1.0 - contactShadowLine * 0.42);
        diffuseColor.rgb = mix(drySurface, mudBase, coatMask);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float clayRough = mix(0.66, 0.34, wetHalo);
        float driedMudRough = mix(min(0.92, uMudRoughness + 0.24), uMudRoughness, wetFactor);
        float siltRoughBreakup = (siltGrain - 0.5) * uGrainStrength * 0.28;
        float dripGloss = (dripTex - 0.4) * 0.12 * (1.0 - uViscosity * 0.5);
        float finalMudRough = clamp(driedMudRough + siltRoughBreakup - dripGloss, 0.045, 0.96);
        roughnessFactor = mix(clayRough, finalMudRough, coatMask);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        // Screen-space derivative relief for rounded bulbous drip ridges & silt grain
        float reliefHeight = coatMask * (0.48 + edgeRim * (0.72 + uViscosity * 0.65))
                           + siltGrain * uGrainStrength * coatMask * 0.52
                           + dripTex * coatMask * 0.34;
        vec3 dPosX = dFdx(vViewPosition);
        vec3 dPosY = dFdy(vViewPosition);
        float dHx = dFdx(reliefHeight);
        float dHy = dFdy(reliefHeight);
        vec3 surfGrad = normalize(cross(dPosY, normal)) * dHx + normalize(cross(normal, dPosX)) * dHy;
        float bumpAmt = (0.055 + uGrainStrength * 0.055 + uViscosity * 0.045) * coatMask;
        normal = normalize(normal - surfGrad * bumpAmt);`,
      )
      .replace(
        '#include <lights_physical_fragment>',
        `#include <lights_physical_fragment>
        #ifdef USE_CLEARCOAT
          float wetCoatBoost = mix(0.28, 1.0, wetFactor);
          float grainCoatMask = clamp(1.0 - (siltGrain - 0.45) * uGrainStrength * 0.65, 0.2, 1.0);
          material.clearcoat = clamp(uClearcoat * wetCoatBoost * grainCoatMask * coatMask + wetHalo * 0.22, 0.0, 1.0);
          float ccRough = clamp(uClearcoatRoughness + (1.0 - wetFactor) * 0.22 + siltGrain * uGrainStrength * 0.14, 0.04, 0.85);
          material.clearcoatRoughness = max(ccRough, 0.04);
        #endif`,
      )
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
        // Reference-matched crisp stepped glaze specular ribbons & warm cocoa Fresnel rim
        if (uDebugPass < 0.5 && uStylizedSpecular > 0.01 && coatMask > 0.05) {
          vec3 V = normalize(vViewPosition);
          vec3 N = normalize(normal);
          // Key highlight direction aligned with studio key light in view space
          vec3 L1 = normalize(vec3(0.42, 0.72, 0.55));
          vec3 H1 = normalize(L1 + V);
          float ndh1 = max(dot(N, H1), 0.0);
          float crispCrescent = smoothstep(0.86, 0.925, pow(ndh1, 22.0));
          // Vertical drip-ridge secondary glint along curvature crests
          vec3 L2 = normalize(vec3(-0.55, 0.45, 0.70));
          vec3 H2 = normalize(L2 + V);
          float dripGlint = smoothstep(0.89, 0.95, pow(max(dot(N, H2), 0.0), 28.0)) * (0.45 + dripTex * 0.85);
          float fresnelRim = pow(1.0 - max(dot(N, V), 0.0), 3.2) * smoothstep(0.2, 0.8, wetFactor);

          vec3 glazeSpecCol = vec3(1.0, 0.96, 0.91);
          float specWeight = uStylizedSpecular * coatMask * wetFactor * (1.0 - uGrainStrength * 0.65);
          gl_FragColor.rgb += glazeSpecCol * (crispCrescent * 0.62 + dripGlint * 0.32) * specWeight;
          gl_FragColor.rgb += uSubsurfaceTint * fresnelRim * 0.26 * coatMask;
        }

        if (uDebugPass > 0.5 && uDebugPass < 1.5) {
          vec3 maskCol = mix(vec3(0.06, 0.07, 0.09), vec3(0.94, 0.91, 0.86), coatMask);
          maskCol = mix(maskCol, vec3(0.95, 0.55, 0.14), edgeRim * 0.85);
          gl_FragColor = vec4(maskCol, 1.0);
        } else if (uDebugPass >= 1.5 && uDebugPass < 2.5) {
          vec3 dryCol = vec3(0.18, 0.16, 0.15);
          vec3 dampCol = vec3(0.86, 0.52, 0.18);
          vec3 wetCol = vec3(0.14, 0.72, 0.88);
          vec3 heat = wetFactor < 0.5
            ? mix(dryCol, dampCol, wetFactor * 2.0)
            : mix(dampCol, wetCol, (wetFactor - 0.5) * 2.0);
          gl_FragColor = vec4(mix(vec3(0.08), heat, max(coatMask, wetHalo)), 1.0);
        } else if (uDebugPass >= 2.5 && uDebugPass < 3.5) {
          gl_FragColor = vec4(normalize(normal) * 0.5 + 0.5, 1.0);
        } else if (uDebugPass >= 3.5) {
          float visRough = clamp(roughnessFactor, 0.0, 1.0);
          float visCoat = clamp(uClearcoat * coatMask * wetFactor, 0.0, 1.0);
          gl_FragColor = vec4(visRough, visRough * 0.85, visCoat, 1.0);
        }`,
      );
  };

  return material;
}

/**
 * Viscous mud bath pool surface material sharing live archetype uniforms.
 */
export function createViscousPoolMaterial(
  uniforms: MudUniformSet,
): THREE.MeshPhysicalMaterial {
  const material = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    roughness: 0.22,
    metalness: 0.0,
    clearcoat: 0.95,
    clearcoatRoughness: 0.08,
    ior: 1.48,
    envMapIntensity: 1.25,
    side: THREE.FrontSide,
  });

  material.customProgramCacheKey = () => 'viscousfx_pool_v2';

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vPoolWorldPos;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vPoolWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform vec3 uMudColor;
        uniform vec3 uSubsurfaceTint;
        uniform float uViscosity;
        uniform float uGrainStrength;
        uniform float uMudRoughness;
        uniform float uClearcoat;
        uniform float uClearcoatRoughness;
        uniform float uStylizedSpecular;
        uniform float uDebugPass;
        uniform sampler2D uSiltMap;
        varying vec3 vPoolWorldPos;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float radial = length(vPoolWorldPos.xz);
        vec2 swirlUv = vPoolWorldPos.xz * 0.62 + vec2(sin(uTime * 0.14), cos(uTime * 0.11)) * 0.05;
        float siltPool = texture2D(uSiltMap, swirlUv * 2.2).r;
        float ringFold = 0.5 + 0.5 * sin(radial * (6.2 - uViscosity * 2.2) - uTime * (1.6 - uViscosity * 0.8));

        vec3 poolAlbedo = uMudColor * 0.84;
        poolAlbedo *= (1.0 + (siltPool - 0.5) * uGrainStrength * 0.22);
        // Subtle warm crest bounce along concentric toroidal swells
        poolAlbedo = mix(poolAlbedo, uSubsurfaceTint, ringFold * 0.18 * smoothstep(1.65, 0.15, radial));
        diffuseColor.rgb = poolAlbedo;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = clamp(uMudRoughness + (siltPool - 0.5) * uGrainStrength * 0.22, 0.05, 0.92);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        float poolH = siltPool * uGrainStrength * 0.42 + ringFold * 0.26;
        vec3 pDx = dFdx(vViewPosition);
        vec3 pDy = dFdy(vViewPosition);
        vec3 pGrad = normalize(cross(pDy, normal)) * dFdx(poolH) + normalize(cross(normal, pDx)) * dFdy(poolH);
        normal = normalize(normal - pGrad * (0.045 + uGrainStrength * 0.045));`,
      )
      .replace(
        '#include <lights_physical_fragment>',
        `#include <lights_physical_fragment>
        #ifdef USE_CLEARCOAT
          material.clearcoat = clamp(uClearcoat * (1.0 - (siltPool - 0.5) * uGrainStrength * 0.35), 0.1, 1.0);
          material.clearcoatRoughness = max(uClearcoatRoughness + siltPool * uGrainStrength * 0.1, 0.04);
        #endif`,
      )
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
        if (uDebugPass < 0.5 && uStylizedSpecular > 0.01) {
          vec3 pV = normalize(vViewPosition);
          vec3 pN = normalize(normal);
          vec3 pH = normalize(normalize(vec3(0.42, 0.72, 0.55)) + pV);
          float crestSpec = smoothstep(0.87, 0.935, pow(max(dot(pN, pH), 0.0), 26.0));
          gl_FragColor.rgb += vec3(1.0, 0.96, 0.91) * crestSpec * uStylizedSpecular * 0.42 * (1.0 - uGrainStrength * 0.6);
        }
        if (uDebugPass > 0.5 && uDebugPass < 1.5) {
          gl_FragColor = vec4(0.28, 0.26, 0.24, 1.0);
        } else if (uDebugPass >= 1.5 && uDebugPass < 2.5) {
          gl_FragColor = vec4(0.12, 0.65, 0.82, 1.0);
        } else if (uDebugPass >= 2.5 && uDebugPass < 3.5) {
          gl_FragColor = vec4(normalize(normal) * 0.5 + 0.5, 1.0);
        } else if (uDebugPass >= 3.5) {
          gl_FragColor = vec4(roughnessFactor, roughnessFactor * 0.85, uClearcoat, 1.0);
        }`,
      );
  };

  return material;
}
