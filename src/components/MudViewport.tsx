import { useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type {
  CameraPreset,
  CharacterSlot,
  CustomModelPayload,
  MotionPlaybackTelemetry,
  MudShaderParams,
  SimulationState,
  VmdMotionPayload,
} from '../types/shader';
import {
  STAGE_POOL_RADIUS,
  computeCharacterSlotX,
  computeMeniscusLift,
  computeStageCameraScope,
  stepVertexCoating,
} from '../utils/coatingMath';
import {
  clearCoating,
  createArticulatedMannequin,
  createShaderBall,
  prepareGeometryForCoating,
  seedInitialCoating,
  type SubjectRig,
} from '../three/createSubjects';
import {
  buildPmxRuntime,
  buildVmdAnimationClip,
  evaluatePmxFrame,
  parseVmdBuffer,
  resetPmxBonesToRest,
  type BuiltPmxRuntime,
} from '../three/mmdBuilder';
import {
  createMudUniforms,
  createViscousPoolMaterial,
  createViscousSubjectMaterial,
  syncMudUniforms,
} from '../three/mudShaders';
import { createProceduralTextureBundle } from '../three/proceduralTextures';

interface MudViewportProps {
  params: MudShaderParams;
  simState: SimulationState;
  customModel: CustomModelPayload | null;
  vmdMotion: VmdMotionPayload | null;
  secondaryModel: CustomModelPayload | null;
  secondaryVmdMotion: VmdMotionPayload | null;
  vmdSeekRequest: { time: number; seq: number } | null;
  resetCoatTrigger: number;
  cameraTrigger: number;
  canvasRef?: MutableRefObject<HTMLCanvasElement | null>;
  onCoatingTelemetry: (coveragePct: number, avgWetnessPct: number) => void;
  onMotionTelemetry: (telemetry: MotionPlaybackTelemetry) => void;
  onCustomModelError: (message: string) => void;
}

const STAGE_SCOPE = computeStageCameraScope(STAGE_POOL_RADIUS);

const CAMERA_PRESETS: Record<
  CameraPreset,
  { pos: THREE.Vector3; target: THREE.Vector3 }
> = {
  hero: {
    pos: new THREE.Vector3(3.25, 2.35, 4.35),
    target: new THREE.Vector3(0, 1.05, 0),
  },
  wide: {
    pos: new THREE.Vector3(0.0, 3.85, 8.85),
    target: new THREE.Vector3(0, 1.0, 0),
  },
  closeup: {
    pos: new THREE.Vector3(1.35, 1.22, 1.65),
    target: new THREE.Vector3(0, 0.9, 0),
  },
  meniscus: {
    pos: new THREE.Vector3(2.45, 3.45, 2.35),
    target: new THREE.Vector3(0, 0.56, 0),
  },
};

// Reusable zero-GC math scratch objects
const _scratchPos = new THREE.Vector3();
const _scratchNorm = new THREE.Vector3();
const _normalMat = new THREE.Matrix3();

interface CharacterSlotRuntime {
  customRig: SubjectRig | null;
  pmxRuntime: BuiltPmxRuntime | null;
  glbMixer: THREE.AnimationMixer | null;
  vmdAction: THREE.AnimationAction | null;
  vmdDuration: number;
  pendingVmd: VmdMotionPayload | null;
  prevAvgY: number | null;
  smoothedVertVel: number;
  liveCenterX: number;
  liveCenterZ: number;
}

function createEmptySlotRuntime(): CharacterSlotRuntime {
  return {
    customRig: null,
    pmxRuntime: null,
    glbMixer: null,
    vmdAction: null,
    vmdDuration: 0,
    pendingVmd: null,
    prevAvgY: null,
    smoothedVertVel: 0,
    liveCenterX: 0,
    liveCenterZ: 0,
  };
}

function detectSoftwareWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

/**
 * Radial polar disc geometry for smooth concentric viscous swells across the expanded arena.
 */
function createPoolSurfaceGeometry(
  radius: number,
  radialSegments: number,
  angularSegments: number,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let r = 0; r <= radialSegments; r++) {
    const t = r / radialSegments;
    const dist = radius * Math.pow(t, 1.15);
    for (let a = 0; a <= angularSegments; a++) {
      const theta = (a / angularSegments) * Math.PI * 2;
      const x = Math.cos(theta) * dist;
      const z = Math.sin(theta) * dist;
      positions.push(x, 0, z);
      uvs.push(x / (radius * 2) + 0.5, z / (radius * 2) + 0.5);
    }
  }

  const stride = angularSegments + 1;
  for (let r = 0; r < radialSegments; r++) {
    for (let a = 0; a < angularSegments; a++) {
      const i0 = r * stride + a;
      const i1 = i0 + 1;
      const i2 = i0 + stride;
      const i3 = i2 + 1;
      indices.push(i0, i1, i2);
      indices.push(i1, i3, i2);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function MudViewport({
  params,
  simState,
  customModel,
  vmdMotion,
  secondaryModel,
  secondaryVmdMotion,
  vmdSeekRequest,
  resetCoatTrigger,
  cameraTrigger,
  canvasRef,
  onCoatingTelemetry,
  onMotionTelemetry,
  onCustomModelError,
}: MudViewportProps) {
  const rootDivRef = useRef<HTMLDivElement | null>(null);
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [contextLost, setContextLost] = useState(false);

  const paramsRef = useRef(params);
  paramsRef.current = params;

  const simRef = useRef(simState);
  simRef.current = simState;

  const telemetryCbRef = useRef(onCoatingTelemetry);
  telemetryCbRef.current = onCoatingTelemetry;

  const motionCbRef = useRef(onMotionTelemetry);
  motionCbRef.current = onMotionTelemetry;

  const modelErrorCbRef = useRef(onCustomModelError);
  modelErrorCbRef.current = onCustomModelError;

  const sceneBridgeRef = useRef<{
    resetCoating: () => void;
    transitionCamera: (preset: CameraPreset) => void;
    syncVisibility: () => void;
    loadCustomModel: (slot: CharacterSlot, payload: CustomModelPayload) => void;
    clearCustomModel: (slot: CharacterSlot) => void;
    loadVmdMotion: (slot: CharacterSlot, payload: VmdMotionPayload | null) => void;
    seekVmd: (timeSec: number) => void;
  } | null>(null);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareWebGL();
    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.setPixelRatio(
      isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2),
    );
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setSize(width, height);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.setAttribute('data-testid', 'mud-viewport-canvas');
    container.appendChild(renderer.domElement);
    if (canvasRef) {
      canvasRef.current = renderer.domElement;
    }

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      setContextLost(true);
    };
    const handleContextRestored = () => setContextLost(false);
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
    renderer.domElement.addEventListener(
      'webglcontextrestored',
      handleContextRestored,
    );

    const scene = new THREE.Scene();
    const bgColor = new THREE.Color('#131519');
    scene.background = bgColor;
    scene.fog = new THREE.FogExp2(bgColor, STAGE_SCOPE.fogDensity);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envRT.texture;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(
      40,
      width / height,
      0.1,
      STAGE_SCOPE.far,
    );
    camera.position.copy(CAMERA_PRESETS.hero.pos);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(CAMERA_PRESETS.hero.target);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.screenSpacePanning = true;
    controls.minDistance = STAGE_SCOPE.minDistance;
    controls.maxDistance = STAGE_SCOPE.maxDistance;
    controls.minPolarAngle = STAGE_SCOPE.minPolarAngle;
    controls.maxPolarAngle = STAGE_SCOPE.maxPolarAngle;
    controls.update();

    // 3-point warm/cool studio lighting scaled for the 9.7m dual-character mud stage
    const hemiLight = new THREE.HemisphereLight('#a9c2e0', '#2b211a', 0.68);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight('#ffead4', 1.85);
    keyLight.position.set(6.5, 9.2, 6.2);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 26;
    keyLight.shadow.camera.left = -6.2;
    keyLight.shadow.camera.right = 6.2;
    keyLight.shadow.camera.top = 6.2;
    keyLight.shadow.camera.bottom = -6.2;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight('#8eb8ec', 1.25);
    rimLight.position.set(-5.8, 4.8, -5.6);
    scene.add(rimLight);

    // Procedural textures & shared mud shaders
    const textures = createProceduralTextureBundle(renderer);
    const uniforms = createMudUniforms(paramsRef.current, textures);
    const subjectMaterial = createViscousSubjectMaterial(uniforms);
    const poolMaterial = createViscousPoolMaterial(uniforms);

    // Expanded studio floor & wide composite stone mud-bath arena (9.7m inner diameter)
    const floorGeo = new THREE.CircleGeometry(36, 64);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshStandardMaterial({
      color: '#181b20',
      roughness: 0.9,
      metalness: 0.04,
    });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.position.y = -0.02;
    floorMesh.receiveShadow = true;
    scene.add(floorMesh);

    const contactGeo = new THREE.CircleGeometry(6.6, 48);
    contactGeo.rotateX(-Math.PI / 2);
    const contactMat = new THREE.MeshBasicMaterial({
      map: textures.contactShadowMap,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    const contactMesh = new THREE.Mesh(contactGeo, contactMat);
    contactMesh.position.y = 0.002;
    scene.add(contactMesh);

    const basinGroup = new THREE.Group();
    scene.add(basinGroup);

    const stoneMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.stoneBasinColor,
      bumpMap: textures.stoneBasinBump,
      bumpScale: 0.018,
      roughness: 0.82,
      metalness: 0.05,
    });

    const innerR = STAGE_POOL_RADIUS; // 4.85m
    const basinWallProfile = [
      new THREE.Vector2(innerR - 0.15, 0.0),
      new THREE.Vector2(innerR + 0.52, 0.0),
      new THREE.Vector2(innerR + 0.48, 0.68),
      new THREE.Vector2(innerR + 0.36, 0.78),
      new THREE.Vector2(innerR + 0.12, 0.78),
      new THREE.Vector2(innerR + 0.04, 0.68),
      new THREE.Vector2(innerR - 0.02, 0.06),
      new THREE.Vector2(0.01, 0.06),
    ];
    const basinWallGeo = new THREE.LatheGeometry(basinWallProfile, 72);
    basinWallGeo.computeVertexNormals();
    const basinWallMesh = new THREE.Mesh(basinWallGeo, stoneMat);
    basinWallMesh.castShadow = true;
    basinWallMesh.receiveShadow = true;
    basinGroup.add(basinWallMesh);

    const rimTrimGeo = new THREE.TorusGeometry(innerR + 0.24, 0.026, 12, 72);
    rimTrimGeo.rotateX(Math.PI / 2);
    const rimTrimMat = new THREE.MeshStandardMaterial({
      color: '#6b5b47',
      roughness: 0.34,
      metalness: 0.78,
    });
    const rimTrimMesh = new THREE.Mesh(rimTrimGeo, rimTrimMat);
    rimTrimMesh.position.y = 0.786;
    basinGroup.add(rimTrimMesh);

    // Expanded animated viscous mud pool surface (radius 4.92m -> 9.84m dance stage)
    const poolGeo = createPoolSurfaceGeometry(innerR + 0.07, 36, 72);
    const poolMesh = new THREE.Mesh(poolGeo, poolMaterial);
    poolMesh.position.y = paramsRef.current.fluidLevel;
    poolMesh.receiveShadow = true;
    scene.add(poolMesh);

    // Non-occluding flooring height elevation indicators (outer basin ring + per-slot stance rings)
    const stageFloorGroup = new THREE.Group();
    const slotMarkerGeo = new THREE.RingGeometry(0.34, 0.37, 48);
    slotMarkerGeo.rotateX(-Math.PI / 2);
    const slotMarkerMat = new THREE.MeshBasicMaterial({
      color: '#d97706',
      transparent: true,
      opacity: 0.32,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const slot1Marker = new THREE.Mesh(slotMarkerGeo, slotMarkerMat);
    slot1Marker.position.y = 0.004;
    stageFloorGroup.add(slot1Marker);

    const slot2Marker = new THREE.Mesh(slotMarkerGeo, slotMarkerMat);
    slot2Marker.position.y = 0.004;
    slot2Marker.visible = false;
    stageFloorGroup.add(slot2Marker);

    const stageRingGeo = new THREE.TorusGeometry(innerR - 0.04, 0.013, 10, 72);
    stageRingGeo.rotateX(Math.PI / 2);
    const stageRingMat = new THREE.MeshStandardMaterial({
      color: '#8a7356',
      roughness: 0.38,
      metalness: 0.68,
    });
    const stageRingMesh = new THREE.Mesh(stageRingGeo, stageRingMat);
    stageRingMesh.position.y = 0.0;
    stageFloorGroup.add(stageRingMesh);
    stageFloorGroup.position.y = paramsRef.current.floorLevel;
    scene.add(stageFloorGroup);

    // Built-in fallback rigs (Slot 1 mannequin + shaderball, Slot 2 mannequin)
    const mannequinRig1 = createArticulatedMannequin(subjectMaterial);
    const shaderBallRig1 = createShaderBall(subjectMaterial);
    const mannequinRig2 = createArticulatedMannequin(subjectMaterial);

    const slot1 = createEmptySlotRuntime();
    const slot2 = createEmptySlotRuntime();

    scene.add(mannequinRig1.root);
    scene.add(shaderBallRig1.root);
    scene.add(mannequinRig2.root);

    mannequinRig1.setFloorLevel(paramsRef.current.floorLevel);
    shaderBallRig1.setFloorLevel(paramsRef.current.floorLevel);
    mannequinRig2.setFloorLevel(paramsRef.current.floorLevel);
    mannequinRig1.root.updateMatrixWorld(true);
    shaderBallRig1.root.updateMatrixWorld(true);
    mannequinRig2.root.updateMatrixWorld(true);

    seedInitialCoating(mannequinRig1.coatMeshes, paramsRef.current.fluidLevel, 0.02);
    seedInitialCoating(shaderBallRig1.coatMeshes, paramsRef.current.fluidLevel, 0.02);
    seedInitialCoating(mannequinRig2.coatMeshes, paramsRef.current.fluidLevel, 0.02);

    const getPrimaryRig = (): SubjectRig => {
      const subj = simRef.current.subject;
      if (subj === 'shaderball') return shaderBallRig1;
      if (subj === 'custom' && slot1.customRig) return slot1.customRig;
      return mannequinRig1;
    };

    const getSecondaryRig = (): SubjectRig | null => {
      if (!simRef.current.secondaryEnabled) return null;
      return slot2.customRig ?? mannequinRig2;
    };

    const syncVisibility = () => {
      const s = simRef.current;
      const pRig = getPrimaryRig();
      mannequinRig1.root.visible = pRig === mannequinRig1;
      shaderBallRig1.root.visible = pRig === shaderBallRig1;
      if (slot1.customRig) {
        slot1.customRig.root.visible = pRig === slot1.customRig;
      }

      const secOn = s.secondaryEnabled;
      const sRig = getSecondaryRig();
      mannequinRig2.root.visible = secOn && sRig === mannequinRig2;
      if (slot2.customRig) {
        slot2.customRig.root.visible = secOn && sRig === slot2.customRig;
      }
      slot2Marker.visible = secOn;

      slot1.prevAvgY = null;
      slot2.prevAvgY = null;
    };

    syncVisibility();

    // Camera transition state
    let camTransition: { pos: THREE.Vector3; target: THREE.Vector3 } | null = null;
    const cancelCamTransition = () => {
      camTransition = null;
    };
    controls.addEventListener('start', cancelCamTransition);

    let elapsedTotal = 0;
    let frameCounter = 0;
    let lastTickMs = performance.now();
    let lastTelemetryMs = 0;
    let lastFluidY = paramsRef.current.fluidLevel;

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    const disposeSlotCustom = (slotRuntime: CharacterSlotRuntime) => {
      if (slotRuntime.customRig) {
        scene.remove(slotRuntime.customRig.root);
        slotRuntime.customRig.dispose();
        slotRuntime.customRig = null;
      }
      if (slotRuntime.pmxRuntime) {
        slotRuntime.pmxRuntime.dispose();
        slotRuntime.pmxRuntime = null;
      }
      if (slotRuntime.glbMixer) {
        slotRuntime.glbMixer.stopAllAction();
        slotRuntime.glbMixer = null;
      }
      slotRuntime.vmdAction = null;
      slotRuntime.vmdDuration = 0;
      slotRuntime.prevAvgY = null;
      slotRuntime.smoothedVertVel = 0;
    };

    const attachVmdToSlot = (
      slotNum: CharacterSlot,
      payload: VmdMotionPayload | null,
    ) => {
      const slotRuntime = slotNum === 1 ? slot1 : slot2;
      if (!payload) {
        slotRuntime.pendingVmd = null;
        if (slotRuntime.pmxRuntime) {
          slotRuntime.pmxRuntime.mixer.stopAllAction();
          resetPmxBonesToRest(slotRuntime.pmxRuntime);
          slotRuntime.pmxRuntime.skinnedMesh.updateMatrixWorld(true);
          slotRuntime.pmxRuntime.skinnedMesh.skeleton.update();
        }
        slotRuntime.vmdAction = null;
        slotRuntime.vmdDuration = 0;
        return;
      }

      slotRuntime.pendingVmd = payload;
      if (!slotRuntime.pmxRuntime) {
        modelErrorCbRef.current(
          `Load a .pmx or .zip model in Slot ${slotNum} first — "${payload.name}" is queued and will auto-apply once loaded.`,
        );
        return;
      }
      try {
        const parsedVmd = parseVmdBuffer(payload.buffer);
        const clip = buildVmdAnimationClip(
          parsedVmd,
          slotRuntime.pmxRuntime.skinnedMesh.skeleton.bones,
          slotRuntime.pmxRuntime.restPositions,
          slotRuntime.pmxRuntime.morphNameToIndex,
          payload.name,
        );
        if (clip.tracks.length === 0) {
          const isCamOnly =
            (parsedVmd.motions?.length ?? 0) === 0 &&
            (parsedVmd.cameras?.length ?? 0) > 0;
          modelErrorCbRef.current(
            isCamOnly
              ? `"${payload.name}" is a camera-only VMD (0 character bone tracks). Select the character dance .vmd instead.`
              : `"${payload.name}" had no bone or morph tracks matching this model's skeleton.`,
          );
          return;
        }
        slotRuntime.pmxRuntime.mixer.stopAllAction();
        resetPmxBonesToRest(slotRuntime.pmxRuntime);
        const action = slotRuntime.pmxRuntime.mixer.clipAction(clip);
        action.reset();
        action.setLoop(THREE.LoopRepeat, Infinity);
        action.play();
        slotRuntime.vmdAction = action;
        slotRuntime.vmdDuration = Math.max(0.1, clip.duration);

        // Immediately evaluate frame 0 cleanly so even paused playback reflects the pose
        evaluatePmxFrame(slotRuntime.pmxRuntime, 0, false, 1);

        const maxDur = Math.max(slot1.vmdDuration, slot2.vmdDuration);
        motionCbRef.current({
          currentTime: 0,
          duration: maxDur,
          hasVmd: Boolean(slot1.vmdAction || slot2.vmdAction),
          hasAudio: Boolean(simRef.current.audioTrackName),
        });
      } catch (err) {
        modelErrorCbRef.current(
          err instanceof Error
            ? err.message
            : 'Could not parse .vmd motion file.',
        );
      }
    };

    const loadCustomModelForSlot = (
      slotNum: CharacterSlot,
      payload: CustomModelPayload,
    ) => {
      const slotRuntime = slotNum === 1 ? slot1 : slot2;
      disposeSlotCustom(slotRuntime);

      const initialX = computeCharacterSlotX(
        slotNum,
        simRef.current.secondaryEnabled || slotNum === 2,
        simRef.current.characterSpacing,
      );

      if (payload.format === 'pmx') {
        try {
          const runtime = buildPmxRuntime(
            payload.buffer,
            uniforms,
            renderer,
            payload.textureUrls,
          );
          slotRuntime.pmxRuntime = runtime;
          slotRuntime.customRig = {
            root: runtime.root,
            coatMeshes: [runtime.skinnedMesh],
            setFloorLevel: (floorY: number) => {
              runtime.root.position.y = floorY;
            },
            dispose: () => {
              // Disposed via slotRuntime.pmxRuntime.dispose()
            },
          };
          runtime.root.position.set(initialX, paramsRef.current.floorLevel, 0);
          scene.add(runtime.root);
          runtime.root.updateMatrixWorld(true);
          seedInitialCoating(
            [runtime.skinnedMesh],
            paramsRef.current.fluidLevel,
            0.02,
          );
          syncVisibility();

          if (slotRuntime.pendingVmd) {
            attachVmdToSlot(slotNum, slotRuntime.pendingVmd);
          }
        } catch (err) {
          modelErrorCbRef.current(
            err instanceof Error
              ? err.message
              : 'Could not parse .pmx/.pmd model.',
          );
        }
        return;
      }

      // GLB / GLTF path
      const loader = new GLTFLoader();
      loader.parse(
        payload.buffer,
        '',
        (gltf) => {
          const wrapper = new THREE.Group();
          const model = gltf.scene;
          const box = new THREE.Box3().setFromObject(model);
          const size = new THREE.Vector3();
          const center = new THREE.Vector3();
          box.getSize(size);
          box.getCenter(center);

          const maxDim = Math.max(size.x, size.y, size.z, 0.001);
          const scale = 1.68 / maxDim;
          model.scale.setScalar(scale);
          model.position.set(
            -center.x * scale,
            -box.min.y * scale,
            -center.z * scale,
          );
          wrapper.add(model);

          const coatMeshes: THREE.Mesh[] = [];
          const ownedGeos: THREE.BufferGeometry[] = [];
          const ownedMats: THREE.MeshPhysicalMaterial[] = [];

          model.traverse((obj) => {
            if ((obj as THREE.Mesh).isMesh) {
              const mesh = obj as THREE.Mesh;
              const origMat = Array.isArray(mesh.material)
                ? mesh.material[0]
                : mesh.material;
              const origStd = origMat as THREE.MeshStandardMaterial | undefined;
              const clonedGeo = mesh.geometry.clone();
              prepareGeometryForCoating(clonedGeo);
              mesh.geometry = clonedGeo;

              const mat = createViscousSubjectMaterial(uniforms, {
                map: origStd?.map ?? null,
                baseColorHex: origStd?.color
                  ? `#${origStd.color.getHexString()}`
                  : '#ffffff',
                doubleSided: origStd?.side === THREE.DoubleSide,
                opacity: origStd?.opacity ?? 1.0,
              });
              mesh.material = mat;
              mesh.castShadow = true;
              mesh.receiveShadow = true;
              ownedGeos.push(clonedGeo);
              ownedMats.push(mat);
              coatMeshes.push(mesh);
            }
          });

          if (gltf.animations && gltf.animations.length > 0) {
            slotRuntime.glbMixer = new THREE.AnimationMixer(model);
            const action = slotRuntime.glbMixer.clipAction(gltf.animations[0]);
            action.play();
          }

          slotRuntime.customRig = {
            root: wrapper,
            coatMeshes,
            setFloorLevel: (floorY: number) => {
              wrapper.position.y = floorY;
            },
            dispose: () => {
              for (const g of ownedGeos) g.dispose();
              for (const m of ownedMats) m.dispose();
            },
          };

          wrapper.position.set(initialX, paramsRef.current.floorLevel, 0);
          scene.add(wrapper);
          wrapper.updateMatrixWorld(true);
          seedInitialCoating(coatMeshes, paramsRef.current.fluidLevel, 0.02);
          syncVisibility();
        },
        (err) => {
          modelErrorCbRef.current(
            err instanceof Error
              ? err.message
              : 'Could not parse 3D model. Use a .pmx, .zip, or .glb file.',
          );
        },
      );
    };

    const seekSingleSlot = (slotRuntime: CharacterSlotRuntime, timeSec: number) => {
      if (slotRuntime.pmxRuntime && slotRuntime.vmdAction) {
        slotRuntime.vmdAction.time = Math.max(
          0,
          Math.min(slotRuntime.vmdDuration, timeSec),
        );
        evaluatePmxFrame(slotRuntime.pmxRuntime, 0, false, 1);
      }
    };

    sceneBridgeRef.current = {
      resetCoating: () => {
        clearCoating(getPrimaryRig().coatMeshes);
        const sec = getSecondaryRig();
        if (sec) clearCoating(sec.coatMeshes);
        telemetryCbRef.current(0, 0);
      },
      transitionCamera: (preset: CameraPreset) => {
        const targetPreset = CAMERA_PRESETS[preset];
        camTransition = {
          pos: targetPreset.pos.clone(),
          target: targetPreset.target.clone(),
        };
      },
      syncVisibility,
      loadCustomModel: loadCustomModelForSlot,
      clearCustomModel: (slotNum: CharacterSlot) => {
        const slotRuntime = slotNum === 1 ? slot1 : slot2;
        disposeSlotCustom(slotRuntime);
        syncVisibility();
      },
      loadVmdMotion: attachVmdToSlot,
      seekVmd: (timeSec: number) => {
        seekSingleSlot(slot1, timeSec);
        seekSingleSlot(slot2, timeSec);
      },
    };

    const stepSlotAnimation = (
      slotRuntime: CharacterSlotRuntime,
      isCustomVisible: boolean,
      dt: number,
      isPlaying: boolean,
      speed: number,
    ) => {
      if (!isCustomVisible) return;
      if (slotRuntime.pmxRuntime && slotRuntime.vmdAction) {
        evaluatePmxFrame(slotRuntime.pmxRuntime, dt, isPlaying, speed);
      } else if (slotRuntime.glbMixer) {
        slotRuntime.glbMixer.timeScale = isPlaying ? speed : 0;
        slotRuntime.glbMixer.update(dt);
      }
    };

    const stepSlotCoating = (
      rig: SubjectRig,
      slotRuntime: CharacterSlotRuntime,
      p: MudShaderParams,
      fluidY: number,
      dt: number,
    ): { verts: number; coated: number; wetness: number } => {
      let verts = 0;
      let coated = 0;
      let wetness = 0;
      let xAccum = 0;
      let yAccum = 0;
      let zAccum = 0;

      for (const mesh of rig.coatMeshes) {
        const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
        const norm = mesh.geometry.getAttribute('normal') as THREE.BufferAttribute;
        const coat = mesh.geometry.getAttribute('aCoating') as THREE.BufferAttribute | undefined;
        const wet = mesh.geometry.getAttribute('aWetness') as THREE.BufferAttribute | undefined;
        if (!pos || !norm || !coat || !wet) continue;

        const isSkinned = (mesh as THREE.SkinnedMesh).isSkinnedMesh === true;
        const skinned = mesh as THREE.SkinnedMesh;
        if (isSkinned) {
          skinned.skeleton.update();
        }

        _normalMat.getNormalMatrix(mesh.matrixWorld);
        const coatArr = coat.array as Float32Array;
        const wetArr = wet.array as Float32Array;

        // Interleave very high-poly PMX meshes across frames to stay 60fps even with dual models
        const stride = pos.count > 22000 ? 3 : pos.count > 10000 ? 2 : 1;
        const offset = stride > 1 ? frameCounter % stride : 0;
        const stepDt = dt * stride;

        for (let i = offset; i < pos.count; i += stride) {
          _scratchPos.fromBufferAttribute(pos, i);
          if (isSkinned) {
            skinned.applyBoneTransform(i, _scratchPos);
          }
          _scratchPos.applyMatrix4(mesh.matrixWorld);
          _scratchNorm.fromBufferAttribute(norm, i).applyMatrix3(_normalMat).normalize();

          const next = stepVertexCoating({
            currentCoating: coatArr[i],
            currentWetness: wetArr[i],
            worldY: _scratchPos.y,
            normalY: _scratchNorm.y,
            fluidLevel: fluidY,
            viscosity: p.viscosity,
            dripSpeed: p.dripSpeed,
            dryingRate: p.dryingRate,
            dt: stepDt,
          });
          coatArr[i] = next.coating;
          wetArr[i] = next.wetness;

          verts++;
          xAccum += _scratchPos.x;
          yAccum += _scratchPos.y;
          zAccum += _scratchPos.z;
          if (next.coating > 0.16) {
            coated++;
            wetness += next.wetness;
          }
        }
        coat.needsUpdate = true;
        wet.needsUpdate = true;
      }

      if (verts > 0) {
        const avgY = yAccum / verts;
        slotRuntime.liveCenterX = xAccum / verts;
        slotRuntime.liveCenterZ = zAccum / verts;
        if (slotRuntime.prevAvgY !== null) {
          const rawVel = Math.max(
            -1.4,
            Math.min(1.4, (avgY - slotRuntime.prevAvgY) / Math.max(0.008, dt)),
          );
          slotRuntime.smoothedVertVel =
            slotRuntime.smoothedVertVel * 0.78 + rawVel * 0.22;
        }
        slotRuntime.prevAvgY = avgY;
      }

      return { verts, coated, wetness };
    };

    const stepSimulation = (dt: number) => {
      const p = paramsRef.current;
      const s = simRef.current;

      elapsedTotal += dt;
      frameCounter++;

      const floorY = Math.max(0.06, Math.min(0.78, p.floorLevel));
      stageFloorGroup.position.y = floorY;

      const x1 = computeCharacterSlotX(1, s.secondaryEnabled, s.characterSpacing);
      const x2 = computeCharacterSlotX(2, s.secondaryEnabled, s.characterSpacing);
      slot1Marker.position.x = x1;
      slot2Marker.position.x = x2;

      const pRig = getPrimaryRig();
      pRig.setFloorLevel(floorY);
      pRig.root.position.x = x1;

      const sRig = getSecondaryRig();
      if (sRig) {
        sRig.setFloorLevel(floorY);
        sRig.root.position.x = x2;
      }

      // Advance skeletal VMD / GLB animations on both slots
      stepSlotAnimation(
        slot1,
        s.subject === 'custom' && pRig === slot1.customRig,
        dt,
        s.isPlaying,
        s.dunkCycleSpeed,
      );
      stepSlotAnimation(
        slot2,
        Boolean(sRig && sRig === slot2.customRig),
        dt,
        s.isPlaying,
        s.dunkCycleSpeed,
      );

      pRig.root.updateMatrixWorld(true);
      if (sRig) sRig.root.updateMatrixWorld(true);

      const fluidY = Math.max(0.08, Math.min(0.75, p.fluidLevel));
      poolMesh.position.y = fluidY;
      const fluidShiftVel = (fluidY - lastFluidY) / Math.max(0.008, dt);
      lastFluidY = fluidY;

      // Update persistent per-vertex wetmap/coating for Slot 1 & Slot 2
      const stat1 = stepSlotCoating(pRig, slot1, p, fluidY, dt);
      const stat2 = sRig
        ? stepSlotCoating(sRig, slot2, p, fluidY, dt)
        : { verts: 0, coated: 0, wetness: 0 };

      const totalVerts = stat1.verts + stat2.verts;
      const coatedVerts = stat1.coated + stat2.coated;
      const wetnessAccum = stat1.wetness + stat2.wetness;

      // Multi-body concentric viscous swells tracking each character's live world XZ position
      const poolPos = poolGeo.getAttribute('position') as THREE.BufferAttribute;
      const r1 = s.subject === 'shaderball' ? 0.52 : 0.34;
      const v1 = slot1.smoothedVertVel - fluidShiftVel * 0.25;
      const v2 = slot2.smoothedVertVel - fluidShiftVel * 0.25;
      const hasSecond = Boolean(sRig);

      for (let i = 0; i < poolPos.count; i++) {
        const x = poolPos.getX(i);
        const z = poolPos.getZ(i);
        const distFromPoolCenter = Math.hypot(x, z);
        const edgeFade = Math.max(
          0,
          Math.min(1, (innerR - distFromPoolCenter) / 0.45),
        );

        const d1 = Math.hypot(x - slot1.liveCenterX, z - slot1.liveCenterZ);
        let lift = computeMeniscusLift(
          d1,
          r1,
          v1,
          p.meniscusHeight,
          p.viscosity,
          elapsedTotal,
        );

        if (hasSecond) {
          const d2 = Math.hypot(x - slot2.liveCenterX, z - slot2.liveCenterZ);
          lift += computeMeniscusLift(
            d2,
            0.34,
            v2,
            p.meniscusHeight,
            p.viscosity,
            elapsedTotal,
          );
        }

        poolPos.setY(i, lift * edgeFade);
      }
      poolPos.needsUpdate = true;
      poolGeo.computeVertexNormals();

      syncMudUniforms(uniforms, p, s.debugPass, elapsedTotal);

      if (camTransition) {
        const alpha = 1 - Math.exp(-6.5 * dt);
        camera.position.lerp(camTransition.pos, alpha);
        controls.target.lerp(camTransition.target, alpha);
        if (
          camera.position.distanceTo(camTransition.pos) < 0.015 &&
          controls.target.distanceTo(camTransition.target) < 0.015
        ) {
          camera.position.copy(camTransition.pos);
          controls.target.copy(camTransition.target);
          camTransition = null;
        }
      }

      controls.update();

      const nowMs = performance.now();
      if (nowMs - lastTelemetryMs > 220) {
        lastTelemetryMs = nowMs;
        if (rootDivRef.current) {
          rootDivRef.current.dataset.cameraPolar = String(
            Math.round(THREE.MathUtils.radToDeg(controls.getPolarAngle())),
          );
        }
        if (totalVerts > 0) {
          const cov = Math.round((coatedVerts / totalVerts) * 100);
          const avgWet =
            coatedVerts > 0 ? Math.round((wetnessAccum / coatedVerts) * 100) : 0;
          telemetryCbRef.current(cov, avgWet);
        }

        const primaryAction = slot1.vmdAction ?? slot2.vmdAction;
        const maxDuration = Math.max(slot1.vmdDuration, slot2.vmdDuration);
        if (primaryAction && maxDuration > 0) {
          motionCbRef.current({
            currentTime: primaryAction.time % maxDuration,
            duration: maxDuration,
            hasVmd: true,
            hasAudio: Boolean(s.audioTrackName),
          });
        }
      }
    };

    let frameId = 0;
    let disposed = false;

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    };

    const tick = () => {
      if (disposed) return;
      const now = performance.now();
      const dt = Math.min(0.1, Math.max(0.004, (now - lastTickMs) / 1000));
      lastTickMs = now;

      stepSimulation(dt);
      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    };

    tick();

    const handleResize = () => {
      if (!container || disposed) return;
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(container);

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObserver.disconnect();
      controls.removeEventListener('start', cancelCamTransition);
      controls.dispose();
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener(
        'webglcontextrestored',
        handleContextRestored,
      );
      if (canvasRef) {
        canvasRef.current = null;
      }
      mannequinRig1.dispose();
      shaderBallRig1.dispose();
      mannequinRig2.dispose();
      disposeSlotCustom(slot1);
      disposeSlotCustom(slot2);
      floorGeo.dispose();
      floorMat.dispose();
      contactGeo.dispose();
      contactMat.dispose();
      basinWallGeo.dispose();
      stoneMat.dispose();
      rimTrimGeo.dispose();
      rimTrimMat.dispose();
      poolGeo.dispose();
      slotMarkerGeo.dispose();
      slotMarkerMat.dispose();
      stageRingGeo.dispose();
      stageRingMat.dispose();
      subjectMaterial.dispose();
      poolMaterial.dispose();
      textures.dispose();
      envRT.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
      sceneBridgeRef.current = null;
    };
  }, [canvasRef]);

  useEffect(() => {
    sceneBridgeRef.current?.syncVisibility();
  }, [simState.subject, simState.secondaryEnabled]);

  useEffect(() => {
    if (resetCoatTrigger > 0) {
      sceneBridgeRef.current?.resetCoating();
    }
  }, [resetCoatTrigger]);

  useEffect(() => {
    if (cameraTrigger > 0) {
      sceneBridgeRef.current?.transitionCamera(simState.cameraPreset);
    }
  }, [cameraTrigger, simState.cameraPreset]);

  useEffect(() => {
    if (customModel) {
      sceneBridgeRef.current?.loadCustomModel(1, customModel);
    }
  }, [customModel]);

  useEffect(() => {
    sceneBridgeRef.current?.loadVmdMotion(1, vmdMotion);
  }, [vmdMotion]);

  useEffect(() => {
    if (secondaryModel) {
      sceneBridgeRef.current?.loadCustomModel(2, secondaryModel);
    } else {
      sceneBridgeRef.current?.clearCustomModel(2);
    }
  }, [secondaryModel]);

  useEffect(() => {
    sceneBridgeRef.current?.loadVmdMotion(2, secondaryVmdMotion);
  }, [secondaryVmdMotion]);

  useEffect(() => {
    if (vmdSeekRequest) {
      sceneBridgeRef.current?.seekVmd(vmdSeekRequest.time);
    }
  }, [vmdSeekRequest]);

  return (
    <div
      ref={rootDivRef}
      className="relative w-full h-full overflow-hidden bg-[#131519]"
      data-preset={params.archetype}
      data-debug-pass={simState.debugPass}
      data-subject={simState.subject}
      data-dual-stage={simState.secondaryEnabled ? 'true' : 'false'}
      data-testid="mud-viewport-root"
    >
      <div ref={mountRef} className="w-full h-full" />
      {contextLost && (
        <div className="absolute inset-0 flex items-center justify-center bg-[#111214]/90 z-30">
          <div className="max-w-sm rounded-lg border border-white/10 bg-[#17191d] p-6 text-center">
            <p className="text-sm font-semibold text-white">
              WebGL context paused
            </p>
            <p className="mt-2 text-xs text-[#a1a7b3]">
              The browser temporarily reclaimed the graphics context. Refresh the page if rendering does not resume automatically.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
