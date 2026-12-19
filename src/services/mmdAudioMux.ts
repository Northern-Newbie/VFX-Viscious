import {
  computeSyncedAudioTime,
  selectSupportedMuxMimeType,
} from '../utils/coatingMath';

export interface RecordedMuxResult {
  blob: Blob;
  fileName: string;
  extension: 'mp4' | 'webm';
}

/**
 * Browser-native MMD song playback & WebGL-canvas + audio muxing recorder.
 * Uses HTMLAudioElement + Web Audio API MediaStreamDestination + MediaRecorder
 * so users can play synced dance tracks and export muxed video+music files.
 */
export class MmdAudioMuxController {
  private audioEl: HTMLAudioElement;
  private audioCtx: AudioContext | null = null;
  private mediaSource: MediaElementAudioSourceNode | null = null;
  private streamDest: MediaStreamAudioDestinationNode | null = null;
  private recorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private activeExtension: 'mp4' | 'webm' = 'webm';
  private hasTrack = false;
  private trackName = '';

  constructor() {
    this.audioEl = document.createElement('audio');
    this.audioEl.crossOrigin = 'anonymous';
    this.audioEl.preload = 'auto';
    this.audioEl.loop = true;
  }

  private ensureAudioGraph(): void {
    if (this.audioCtx) {
      if (this.audioCtx.state === 'suspended') {
        void this.audioCtx.resume().catch(() => {});
      }
      return;
    }
    const AudioCtxCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtxCtor) return;

    const ctx = new AudioCtxCtor();
    const source = ctx.createMediaElementSource(this.audioEl);
    const dest = ctx.createMediaStreamDestination();
    // Route audio simultaneously to speakers AND MediaRecorder mux stream
    source.connect(ctx.destination);
    source.connect(dest);

    this.audioCtx = ctx;
    this.mediaSource = source;
    this.streamDest = dest;
  }

  loadTrack(url: string, name: string): void {
    this.audioEl.pause();
    this.audioEl.src = url;
    this.audioEl.currentTime = 0;
    this.audioEl.load();
    this.hasTrack = true;
    this.trackName = name;
  }

  clearTrack(): void {
    this.audioEl.pause();
    this.audioEl.removeAttribute('src');
    this.audioEl.load();
    this.hasTrack = false;
    this.trackName = '';
  }

  getHasTrack(): boolean {
    return this.hasTrack;
  }

  getDuration(): number {
    const d = this.audioEl.duration;
    return Number.isFinite(d) && d > 0 ? d : 0;
  }

  getCurrentTime(): number {
    return this.hasTrack ? this.audioEl.currentTime : 0;
  }

  setSettings(options: {
    volume: number;
    muted: boolean;
    playbackRate: number;
  }): void {
    this.audioEl.volume = Math.max(0, Math.min(1, options.volume));
    this.audioEl.muted = options.muted;
    this.audioEl.playbackRate = Math.max(0.25, Math.min(4, options.playbackRate));
  }

  async play(): Promise<void> {
    if (!this.hasTrack) return;
    this.ensureAudioGraph();
    try {
      await this.audioEl.play();
    } catch {
      // Autoplay policies may require user gesture; will start cleanly on next Play click
    }
  }

  pause(): void {
    if (!this.hasTrack) return;
    this.audioEl.pause();
  }

  seekToMotionTime(motionTimeSec: number, audioOffsetSec: number): void {
    if (!this.hasTrack) return;
    const target = computeSyncedAudioTime(
      motionTimeSec,
      audioOffsetSec,
      this.getDuration(),
    );
    if (Math.abs(this.audioEl.currentTime - target) > 0.04) {
      this.audioEl.currentTime = target;
    }
  }

  /**
   * Starts recording the WebGL viewport canvas muxed with the active song's audio stream.
   */
  startMuxRecording(canvas: HTMLCanvasElement): {
    extension: 'mp4' | 'webm';
    includesAudio: boolean;
  } {
    if (typeof MediaRecorder === 'undefined') {
      throw new Error('This browser does not support MediaRecorder video muxing.');
    }

    const chosen = selectSupportedMuxMimeType((m) =>
      MediaRecorder.isTypeSupported(m),
    );
    if (!chosen) {
      throw new Error('No supported video/audio muxing codec found in this browser.');
    }

    const videoStream = canvas.captureStream(30);
    const tracks: MediaStreamTrack[] = [...videoStream.getVideoTracks()];
    let includesAudio = false;

    if (this.hasTrack) {
      this.ensureAudioGraph();
      if (this.streamDest) {
        const audioTracks = this.streamDest.stream.getAudioTracks();
        if (audioTracks.length > 0) {
          tracks.push(...audioTracks);
          includesAudio = true;
        }
      }
    }

    const combined = new MediaStream(tracks);
    this.recordedChunks = [];
    this.activeExtension = chosen.extension;

    const recorder = new MediaRecorder(combined, {
      mimeType: chosen.mimeType,
      videoBitsPerSecond: 6_500_000,
      audioBitsPerSecond: 192_000,
    });

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.recordedChunks.push(ev.data);
      }
    };

    recorder.start(250);
    this.recorder = recorder;
    return { extension: chosen.extension, includesAudio };
  }

  stopMuxRecording(): Promise<RecordedMuxResult | null> {
    return new Promise((resolve) => {
      const rec = this.recorder;
      if (!rec || rec.state === 'inactive') {
        this.recorder = null;
        resolve(null);
        return;
      }
      rec.onstop = () => {
        const mime = rec.mimeType || `video/${this.activeExtension}`;
        const blob = new Blob(this.recordedChunks, { type: mime });
        this.recordedChunks = [];
        this.recorder = null;
        const base = this.trackName
          ? this.trackName.replace(/\.[^.]+$/, '')
          : 'viscousfx_mmd_stage';
        const safeBase = base.replace(/[^a-z0-9_-]+/gi, '_').slice(0, 48);
        resolve({
          blob,
          fileName: `${safeBase}_mux.${this.activeExtension}`,
          extension: this.activeExtension,
        });
      };
      rec.stop();
    });
  }

  dispose(): void {
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        // Ignore stop errors on unmount
      }
    }
    this.recorder = null;
    this.audioEl.pause();
    this.audioEl.removeAttribute('src');
    this.mediaSource?.disconnect();
    this.streamDest?.disconnect();
    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      void this.audioCtx.close().catch(() => {});
    }
    this.audioCtx = null;
  }
}
