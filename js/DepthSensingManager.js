import { DebugState } from './DebugState.js';
import * as THREE from './three.js';

const DEBUG_MIN_DEPTH_METERS = 0.2;
const DEBUG_MAX_DEPTH_METERS = 5.0;
const DEBUG_UPDATE_INTERVAL_MS = 100;
const TEMPORAL_HISTORY_LENGTH = 3;
const TEMPORAL_RESET_DISTANCE_METERS = 0.025;
const TEMPORAL_RESET_ANGLE_RADIANS = THREE.MathUtils.degToRad(2);
const TEMPORAL_SMOOTH_CHANGE_METERS = 0.04;
const TEMPORAL_CANDIDATE_MATCH_METERS = 0.08;
const TEMPORAL_SMOOTHING_FACTOR = 0.35;
const TEMPORAL_CHANGE_CONFIRMATIONS = 2;
const DEPTH_DATA_GRACE_PERIOD_MS = 120;

export class DepthSensingManager {
    constructor(xrSessionManager, container) {
        this.sessionManager = xrSessionManager;
        this.container = container;
        this.texture = null;
        this.textureData = null;
        this.textureDepthFormat = null;
        this.width = 0;
        this.height = 0;
        this.rawValueToMeters = 1;
        this.normDepthBufferFromNormView = new THREE.Matrix4();
        this.lastDebugUpdate = 0;
        this.debugVisible = false;
        this.temporalHistory = [];
        this.temporalHistoryIndex = 0;
        this.temporalFrameCount = 0;
        this.temporalReferencePose = null;
        this.stabilizedDepth = null;
        this.temporalCandidateDepth = null;
        this.temporalCandidateCount = null;
        this.temporalStableInitialized = false;
        this.lastDepthDataTime = null;

        this.createDebugView();
    }

    createDebugView() {
        this.debugView = document.createElement('div');
        this.debugView.setAttribute('aria-hidden', 'true');
        Object.assign(this.debugView.style, {
            position: 'absolute',
            right: '16px',
            top: '16px',
            zIndex: '90',
            display: 'none',
            padding: '6px',
            color: '#00ffff',
            background: 'rgba(0, 0, 0, 0.75)',
            border: '1px solid #00ffff',
            borderRadius: '4px',
            font: '11px Courier New, monospace',
            pointerEvents: 'none'
        });

        this.debugLabel = document.createElement('div');
        this.debugLabel.textContent = 'DEPTH: waiting for data';
        this.debugLabel.style.marginBottom = '4px';

        this.debugCanvas = document.createElement('canvas');
        this.debugCanvas.width = 1;
        this.debugCanvas.height = 1;
        Object.assign(this.debugCanvas.style, {
            display: 'block',
            width: '180px',
            height: 'auto',
            maxHeight: '140px',
            opacity: '0.8',
            imageRendering: 'pixelated'
        });
        this.debugContext = this.debugCanvas.getContext('2d');

        this.debugView.appendChild(this.debugLabel);
        this.debugView.appendChild(this.debugCanvas);
        this.container.appendChild(this.debugView);
    }

    setDebugVisible(visible) {
        this.debugVisible = visible;
        if (this.debugView) {
            this.debugView.style.display = visible ? 'block' : 'none';
        }
    }

    hasRecentDepthData(now = performance.now()) {
        return Boolean(
            this.texture
            && this.lastDepthDataTime !== null
            && now - this.lastDepthDataTime <= DEPTH_DATA_GRACE_PERIOD_MS
        );
    }

    getDepthInformation(frame, view) {
        if (DebugState.depthUsage === 'cpu-optimized') {
            if (typeof frame.getDepthInformation !== 'function') {
                throw new Error('XRFrame.getDepthInformation is unavailable');
            }
            return frame.getDepthInformation(view);
        }

        if (DebugState.depthUsage === 'gpu-optimized') {
            const binding = this.sessionManager.xrWebGLBinding;
            if (!binding) {
                throw new Error('XRWebGLBinding is unavailable');
            }
            return binding.getDepthInformation(view);
        }

        return null;
    }

    update(frame, view) {
        if (!DebugState.depthSupported || !frame || !view) {
            DebugState.depthActive = false;
            return false;
        }

        try {
            const depthInfo = this.getDepthInformation(frame, view);
            DebugState.depthActive = Boolean(depthInfo);

            if (!depthInfo) return false;

            DebugState.depthWidth = depthInfo.width;
            DebugState.depthHeight = depthInfo.height;
            DebugState.depthError = null;

            this.width = depthInfo.width;
            this.height = depthInfo.height;
            this.rawValueToMeters = depthInfo.rawValueToMeters || 1;

            const depthTransform = depthInfo.normDepthBufferFromNormView;
            if (depthTransform?.matrix) {
                this.normDepthBufferFromNormView.fromArray(depthTransform.matrix);
            }

            if (DebugState.depthUsage === 'cpu-optimized') {
                this.updateCPUTexture(depthInfo, view);
                this.updateDebugImage();
            } else if (this.debugVisible) {
                this.debugLabel.textContent = `DEPTH: GPU ${this.width}x${this.height}`;
            }

            return true;
        } catch (e) {
            DebugState.depthActive = false;
            if (DebugState.depthError !== e.message) {
                console.warn('Could not update WebXR depth information:', e);
            }
            DebugState.depthError = e.message;
            if (this.debugVisible) {
                this.debugLabel.textContent = `DEPTH ERROR: ${e.message}`;
            }
            return false;
        }
    }

    getViewPose(view) {
        const position = view?.transform?.position;
        const orientation = view?.transform?.orientation;
        if (!position || !orientation) return null;

        return {
            position: [position.x, position.y, position.z],
            orientation: [orientation.x, orientation.y, orientation.z, orientation.w]
        };
    }

    shouldResetTemporalHistory(view) {
        const pose = this.getViewPose(view);
        if (!pose) return false;
        if (!this.temporalReferencePose) {
            this.temporalReferencePose = pose;
            return false;
        }

        const previousPosition = this.temporalReferencePose.position;
        const dx = pose.position[0] - previousPosition[0];
        const dy = pose.position[1] - previousPosition[1];
        const dz = pose.position[2] - previousPosition[2];
        const distance = Math.hypot(dx, dy, dz);

        const previousOrientation = this.temporalReferencePose.orientation;
        const quaternionDot = Math.abs(
            pose.orientation[0] * previousOrientation[0]
            + pose.orientation[1] * previousOrientation[1]
            + pose.orientation[2] * previousOrientation[2]
            + pose.orientation[3] * previousOrientation[3]
        );
        const angle = 2 * Math.acos(Math.min(1, Math.max(-1, quaternionDot)));

        return distance > TEMPORAL_RESET_DISTANCE_METERS
            || angle > TEMPORAL_RESET_ANGLE_RADIANS;
    }

    resetTemporalHistory(view, releaseBuffers = false) {
        this.temporalHistoryIndex = 0;
        this.temporalFrameCount = 0;
        this.temporalReferencePose = this.getViewPose(view);
        this.temporalStableInitialized = false;

        if (releaseBuffers) {
            this.temporalHistory = [];
            this.stabilizedDepth = null;
            this.temporalCandidateDepth = null;
            this.temporalCandidateCount = null;
        } else if (this.temporalCandidateCount) {
            this.temporalCandidateCount.fill(0);
        }
    }

    ensureTemporalHistory(pixelCount) {
        if (this.temporalHistory.length === TEMPORAL_HISTORY_LENGTH
                && this.temporalHistory[0].length === pixelCount) {
            return;
        }

        this.temporalHistory = Array.from(
            { length: TEMPORAL_HISTORY_LENGTH },
            () => new Float32Array(pixelCount)
        );
        this.stabilizedDepth = new Float32Array(pixelCount);
        this.temporalCandidateDepth = new Float32Array(pixelCount);
        this.temporalCandidateCount = new Uint8Array(pixelCount);
        this.temporalHistoryIndex = 0;
        this.temporalFrameCount = 0;
        this.temporalStableInitialized = false;
    }

    updateCPUTexture(depthInfo, view) {
        const isFloat = DebugState.depthDataFormat === 'float32';
        const SourceArray = isFloat ? Float32Array : Uint8Array;
        const source = new SourceArray(depthInfo.data);
        const pixelCount = depthInfo.width * depthInfo.height;
        const expectedSourceLength = isFloat ? pixelCount : pixelCount * 2;

        if (source.length !== expectedSourceLength) {
            throw new Error('Unexpected WebXR depth buffer size');
        }

        const needsNewTexture = !this.texture
            || this.texture.image.width !== depthInfo.width
            || this.texture.image.height !== depthInfo.height
            || this.textureDepthFormat !== DebugState.depthDataFormat;

        if (needsNewTexture) {
            if (this.texture) this.texture.dispose();

            this.textureData = new SourceArray(source.length);
            // Modern Three.js/WebGL2 uses one- and two-channel formats instead
            // of the removed legacy Luminance formats.
            const format = isFloat ? THREE.RedFormat : THREE.RGFormat;
            const type = isFloat ? THREE.FloatType : THREE.UnsignedByteType;

            this.texture = new THREE.DataTexture(
                this.textureData,
                depthInfo.width,
                depthInfo.height,
                format,
                type
            );
            this.textureDepthFormat = DebugState.depthDataFormat;
            this.texture.generateMipmaps = false;
            this.texture.flipY = false;
            this.texture.minFilter = THREE.NearestFilter;
            this.texture.magFilter = THREE.NearestFilter;
            this.texture.unpackAlignment = 1;
            this.resetTemporalHistory(view, true);
        } else if (this.textureData.length !== source.length) {
            throw new Error('Unexpected WebXR depth buffer size');
        }

        if (this.shouldResetTemporalHistory(view)) {
            this.resetTemporalHistory(view);
        }

        this.ensureTemporalHistory(pixelCount);
        const currentDepth = this.temporalHistory[this.temporalHistoryIndex];

        if (isFloat) {
            currentDepth.set(source);
        } else {
            for (let i = 0; i < pixelCount; i++) {
                currentDepth[i] = source[i * 2] + source[i * 2 + 1] * 256;
            }
        }

        this.temporalHistoryIndex = (this.temporalHistoryIndex + 1) % TEMPORAL_HISTORY_LENGTH;
        this.temporalFrameCount = Math.min(
            this.temporalFrameCount + 1,
            TEMPORAL_HISTORY_LENGTH
        );

        const historyReady = this.temporalFrameCount === TEMPORAL_HISTORY_LENGTH;
        const first = this.temporalHistory[0];
        const second = this.temporalHistory[1];
        const third = this.temporalHistory[2];
        const initializeStableDepth = !this.temporalStableInitialized;

        for (let i = 0; i < pixelCount; i++) {
            let filteredDepth = currentDepth[i];

            if (historyReady) {
                // Reject a one-frame foreground/background flip without
                // averaging two unrelated physical distances.
                const a = first[i];
                const b = second[i];
                const c = third[i];
                filteredDepth = a + b + c
                    - Math.min(a, b, c)
                    - Math.max(a, b, c);
            }

            if (initializeStableDepth) {
                this.stabilizedDepth[i] = filteredDepth;
                this.temporalCandidateCount[i] = 0;
            } else {
                const stableDepth = this.stabilizedDepth[i];
                const invalidMeasurement = filteredDepth <= 0;

                // A missing per-pixel measurement means "unknown", not that
                // the real surface disappeared. Retain the last stable value
                // until tracking moves far enough to reset the temporal field.
                if (invalidMeasurement && stableDepth > 0) {
                    filteredDepth = stableDepth;
                    this.temporalCandidateCount[i] = 0;
                } else {
                    const changeMeters = Math.abs(filteredDepth - stableDepth)
                        * this.rawValueToMeters;

                    if (changeMeters <= TEMPORAL_SMOOTH_CHANGE_METERS) {
                        this.stabilizedDepth[i] = stableDepth
                            + (filteredDepth - stableDepth) * TEMPORAL_SMOOTHING_FACTOR;
                        this.temporalCandidateCount[i] = 0;
                    } else {
                        const candidateCount = this.temporalCandidateCount[i];
                        const candidateMatches = candidateCount > 0
                            && Math.abs(filteredDepth - this.temporalCandidateDepth[i])
                                * this.rawValueToMeters <= TEMPORAL_CANDIDATE_MATCH_METERS;

                        if (candidateMatches) {
                            this.temporalCandidateCount[i] = Math.min(
                                candidateCount + 1,
                                TEMPORAL_CHANGE_CONFIRMATIONS
                            );
                        } else {
                            this.temporalCandidateDepth[i] = filteredDepth;
                            this.temporalCandidateCount[i] = 1;
                        }

                        if (this.temporalCandidateCount[i] >= TEMPORAL_CHANGE_CONFIRMATIONS) {
                            this.stabilizedDepth[i] = this.temporalCandidateDepth[i];
                            this.temporalCandidateCount[i] = 0;
                        }
                    }
                }
            }

            filteredDepth = this.stabilizedDepth[i];

            if (isFloat) {
                this.textureData[i] = filteredDepth;
            } else {
                const packedDepth = Math.min(65535, Math.max(0, Math.round(filteredDepth)));
                this.textureData[i * 2] = packedDepth & 0xff;
                this.textureData[i * 2 + 1] = packedDepth >> 8;
            }
        }

        this.temporalStableInitialized = true;

        // Keep our own filtered buffer because XR depth data is only guaranteed
        // for the lifetime of the current XR frame.
        this.texture.needsUpdate = true;
        this.lastDepthDataTime = performance.now();
    }

    updateDebugImage() {
        if (!this.debugVisible || !this.textureData) return;

        const now = performance.now();
        if (now - this.lastDebugUpdate < DEBUG_UPDATE_INTERVAL_MS) return;
        this.lastDebugUpdate = now;

        if (this.debugCanvas.width !== this.width || this.debugCanvas.height !== this.height) {
            this.debugCanvas.width = this.width;
            this.debugCanvas.height = this.height;
        }

        const imageData = this.debugContext.createImageData(this.width, this.height);
        const pixels = imageData.data;
        const isFloat = DebugState.depthDataFormat === 'float32';
        const range = DEBUG_MAX_DEPTH_METERS - DEBUG_MIN_DEPTH_METERS;

        for (let i = 0; i < this.width * this.height; i++) {
            const rawDepth = isFloat
                ? this.textureData[i]
                : this.textureData[i * 2] + this.textureData[i * 2 + 1] * 256;
            const depthMeters = rawDepth * this.rawValueToMeters;
            const normalized = Math.min(1, Math.max(0, (depthMeters - DEBUG_MIN_DEPTH_METERS) / range));
            const intensity = depthMeters > 0 ? Math.round((1 - normalized) * 255) : 0;
            const offset = i * 4;
            pixels[offset] = intensity;
            pixels[offset + 1] = intensity;
            pixels[offset + 2] = intensity;
            pixels[offset + 3] = depthMeters > 0 ? 255 : 0;
        }

        this.debugContext.putImageData(imageData, 0, 0);
        this.debugLabel.textContent = `FILTERED DEPTH: ${this.width}x${this.height} | 0.2-5.0 m`;
    }

    dispose() {
        if (this.texture) {
            this.texture.dispose();
            this.texture = null;
        }
        this.textureData = null;
        this.textureDepthFormat = null;
        this.temporalHistory = [];
        this.temporalReferencePose = null;
        this.stabilizedDepth = null;
        this.temporalCandidateDepth = null;
        this.temporalCandidateCount = null;
        this.temporalStableInitialized = false;
        this.lastDepthDataTime = null;
        if (this.debugView?.parentNode) {
            this.debugView.parentNode.removeChild(this.debugView);
        }
    }
}
