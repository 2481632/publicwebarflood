import { DebugState } from './DebugState.js';
import * as THREE from './three.js';

export class XRSessionManager {
    constructor(container) {
        this.container = container;
        this.session = null;
        this.renderer = null;
        this.scene = null;
        this.camera = null;
        this.controller = null;
        this.referenceSpace = null;
        this.onSessionEndCallback = null;
        this.environmentMap = null;
        this.environmentTarget = null;
        this.nativeLayer = null;
        this.nativeTarget = null;
        this.xrWebGLBinding = null;
    }

    async initAR({ useNativeLayer = false, reportError } = {}) {
        if (!navigator.xr) {
            if (reportError) reportError();
            else alert('WebXR not supported');
            return false;
        }

        try {
            // Use container as domOverlay root so only container elements are visible
            const interactionFeatures = ['hit-test', 'dom-overlay'];
            const session = await navigator.xr.requestSession('immersive-ar', {
                requiredFeatures: useNativeLayer ? interactionFeatures : [],
                optionalFeatures: useNativeLayer
                    ? ['local-floor', 'depth-sensing']
                    : [...interactionFeatures, 'local-floor', 'depth-sensing'],
                depthSensing: {
                    // CPU depth can be uploaded to a regular THREE.DataTexture in
                    // the MVP without relying on Three.js renderer internals.
                    usagePreference: ['cpu-optimized', 'gpu-optimized'],
                    dataFormatPreference: ['float32', 'luminance-alpha'],
                    // Prefer a temporally stabilized platform result where the
                    // browser supports this newer WebXR hint.
                    depthTypeRequest: ['smooth', 'raw'],
                    matchDepthView: true
                },
                domOverlay: { root: this.container }
            });

            this.session = session;
            session.addEventListener('end', () => this.onSessionEnd(), { once: true });
            this.updateDepthDebugState();

            this.renderer = new THREE.WebGLRenderer({ 
                antialias: true, 
                alpha: true,
                preserveDrawingBuffer: true
            });
            this.renderer.xr.enabled = true;
            this.renderer.setSize(window.innerWidth, window.innerHeight);
            this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
            this.renderer.toneMappingExposure = 1.0;
            if (useNativeLayer) this.renderer.setClearColor(0x000000, 0);
            else this.container.appendChild(this.renderer.domElement);

            this.scene = new THREE.Scene();
            this.camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.01, 20);
            this.camera.matrixAutoUpdate = false;

            // Add lighting to the scene
            // Ambient light for base illumination
            const ambientLight = new THREE.AmbientLight(0x404040, 0.6);
            this.scene.add(ambientLight);

            // Directional light (sun) for shadows and highlights
            const sunLight = new THREE.DirectionalLight(0xffffff, 0.8);
            sunLight.position.set(5, 10, 7);
            sunLight.castShadow = true;
            this.scene.add(sunLight);

            // Hemisphere light for natural sky/ground color blending
            const hemisphereLight = new THREE.HemisphereLight(0x87ceeb, 0x362d1d, 0.5);
            this.scene.add(hemisphereLight);

            // Generate environment map procedurally
            this.createEnvironmentMap();

            const gl = this.renderer.getContext();
            await gl.makeXRCompatible();

            try {
                this.referenceSpace = await session.requestReferenceSpace('local-floor');
            } catch (e) {
                console.warn('local-floor not supported, using local reference space');
                this.referenceSpace = await session.requestReferenceSpace('local');
            }

            if (this.session !== session) return false;
            const glLayer = new XRWebGLLayer(session, gl, { alpha: true });
            if (useNativeLayer) {
                // The HQ DOM overlay contains only controls. Render the scene to
                // the compositor framebuffer supplied by WebXR for each frame.
                this.nativeLayer = glLayer;
                this.nativeTarget = new THREE.WebGLRenderTarget(
                    glLayer.framebufferWidth, glLayer.framebufferHeight,
                    { colorSpace: this.renderer.outputColorSpace }
                );
                this.nativeTarget.isXRRenderTarget = true;
                this.nativeTarget.scissorTest = true;
            }
            // WebXR supplies its own projection matrix each frame, so the XR
            // render state's clipping range (not only camera.near) must be set.
            // A larger default near plane visibly cuts a horizontal water plane
            // when the phone is tilted towards it.
            session.updateRenderState({
                baseLayer: glLayer,
                depthNear: 0.01,
                depthFar: 20
            });

            if (DebugState.depthUsage === 'gpu-optimized') {
                if (typeof XRWebGLBinding === 'undefined') {
                    DebugState.depthError = 'XRWebGLBinding is unavailable';
                } else {
                    try {
                        this.xrWebGLBinding = new XRWebGLBinding(this.session, gl);
                    } catch (e) {
                        DebugState.depthError = e.message;
                        console.warn('Could not create XRWebGLBinding for depth sensing:', e);
                    }
                }
            }

            DebugState.xrActive = true;
            this.updateDebugState();

            return true;
        } catch (e) {
            console.error('AR Session Error:', e);
            if (this.session) {
                try {
                    await this.session.end();
                } catch {
                    this.onSessionEnd();
                }
            }
            if (reportError) reportError(e);
            else alert('Could not start AR session: ' + e.message);
            return false;
        }
    }

    createEnvironmentMap() {
        // Create a cube render target for environment map
        const cubeRenderTarget = new THREE.WebGLCubeRenderTarget(256, {
            format: THREE.RGBAFormat,
            type: THREE.UnsignedByteType
        });
        
        // Create an environment scene with colored planes and lights
        const envScene = new THREE.Scene();
        
        // Sky blue top
        const skyPlane = new THREE.Mesh(
            new THREE.PlaneGeometry(20, 20),
            new THREE.MeshBasicMaterial({ color: 0x87ceeb, side: THREE.DoubleSide })
        );
        skyPlane.position.y = 10;
        skyPlane.rotation.x = Math.PI / 2;
        envScene.add(skyPlane);
        
        // Ground brown bottom
        const groundPlane = new THREE.Mesh(
            new THREE.PlaneGeometry(20, 20),
            new THREE.MeshBasicMaterial({ color: 0x362d1d, side: THREE.DoubleSide })
        );
        groundPlane.position.y = -10;
        groundPlane.rotation.x = -Math.PI / 2;
        envScene.add(groundPlane);
        
        // Front wall - warm orange
        const frontPlane = new THREE.Mesh(
            new THREE.PlaneGeometry(20, 20),
            new THREE.MeshBasicMaterial({ color: 0xffaa77, side: THREE.DoubleSide })
        );
        frontPlane.position.z = -10;
        envScene.add(frontPlane);
        
        // Back wall - cool blue
        const backPlane = new THREE.Mesh(
            new THREE.PlaneGeometry(20, 20),
            new THREE.MeshBasicMaterial({ color: 0x77aaff, side: THREE.DoubleSide })
        );
        backPlane.position.z = 10;
        backPlane.rotation.y = Math.PI;
        envScene.add(backPlane);
        
        // Left wall - green
        const leftPlane = new THREE.Mesh(
            new THREE.PlaneGeometry(20, 20),
            new THREE.MeshBasicMaterial({ color: 0x77ffaa, side: THREE.DoubleSide })
        );
        leftPlane.position.x = -10;
        leftPlane.rotation.y = Math.PI / 2;
        envScene.add(leftPlane);
        
        // Right wall - purple
        const rightPlane = new THREE.Mesh(
            new THREE.PlaneGeometry(20, 20),
            new THREE.MeshBasicMaterial({ color: 0xaa77ff, side: THREE.DoubleSide })
        );
        rightPlane.position.x = 10;
        rightPlane.rotation.y = -Math.PI / 2;
        envScene.add(rightPlane);
        
        // Add bright lights for reflections
        const light1 = new THREE.PointLight(0xffffff, 2, 30);
        light1.position.set(5, 8, 5);
        envScene.add(light1);
        
        const light2 = new THREE.PointLight(0xffffee, 1.5, 30);
        light2.position.set(-5, 5, -5);
        envScene.add(light2);
        
        const light3 = new THREE.PointLight(0xeeeeff, 1, 30);
        light3.position.set(0, 8, 0);
        envScene.add(light3);
        
        // Use CubeCamera to capture the environment
        const cubeCamera = new THREE.CubeCamera(0.1, 1000, cubeRenderTarget);
        cubeCamera.update(this.renderer, envScene);
        
        this.environmentTarget = cubeRenderTarget;
        this.environmentMap = cubeRenderTarget.texture;
        this.scene.environment = this.environmentMap;
        
        console.log('Environment map created successfully');
    }

    updateDebugState() {
        if (this.session) {
            DebugState.trackingState = this.session.trackingState;
        }
    }

    updateDepthDebugState() {
        const depthUsage = this.session?.depthUsage;
        const depthDataFormat = this.session?.depthDataFormat;

        DebugState.depthSupported = Boolean(depthUsage && depthDataFormat);
        DebugState.depthActive = false;
        DebugState.depthUsage = depthUsage || 'unavailable';
        DebugState.depthDataFormat = depthDataFormat || 'unavailable';
        DebugState.depthWidth = null;
        DebugState.depthHeight = null;
        DebugState.depthError = null;

        if (DebugState.depthSupported) {
            console.info('WebXR Depth Sensing configured:', {
                usage: DebugState.depthUsage,
                dataFormat: DebugState.depthDataFormat
            });
        } else {
            console.info('WebXR Depth Sensing is not available; using the non-occluding fallback.');
        }
    }

    onSessionEnd() {
        if (!this.session) return;
        DebugState.xrActive = false;
        DebugState.anchorSet = false;
        DebugState.cameraHeight = null;
        DebugState.hitTestActive = false;
        DebugState.hitTestValid = false;
        DebugState.depthSupported = false;
        DebugState.depthActive = false;
        DebugState.depthUsage = 'unavailable';
        DebugState.depthDataFormat = 'unavailable';
        DebugState.depthWidth = null;
        DebugState.depthHeight = null;
        DebugState.depthError = null;
        DebugState.depthOcclusionActive = false;
        this.xrWebGLBinding = null;
        this.session = null;
        if (this.onSessionEndCallback) this.onSessionEndCallback();
        this.nativeTarget?.dispose();
        this.environmentTarget?.dispose();
        this.renderer?.domElement.remove();
        this.renderer?.dispose();
    }

    renderFrame(deltaTime, onFrame) {
        if (!this.session) return;

        this.session.requestAnimationFrame((timestamp, frame) => {
            if (!this.session) return;

            const pose = frame.getViewerPose(this.referenceSpace);
            let view = null;
            if (pose) {
                view = pose.views[0];
                this.camera.matrix.fromArray(view.transform.matrix);
                this.camera.projectionMatrix.fromArray(view.projectionMatrix);
                this.camera.updateMatrixWorld(true);
            }

            if (onFrame) onFrame(frame, deltaTime, view);

            if (this.nativeLayer) {
                for (const eyeView of pose?.views ?? []) this.renderNativeView(eyeView);
            } else {
                this.renderer.render(this.scene, this.camera);
            }

            this.renderFrame(deltaTime, onFrame);
        });
    }

    renderNativeView(view) {
        const viewport = this.nativeLayer.getViewport(view);
        if (!viewport) return;
        this.camera.matrix.fromArray(view.transform.matrix);
        this.camera.projectionMatrix.fromArray(view.projectionMatrix);
        this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
        this.camera.updateMatrixWorld(true);
        this.nativeTarget.viewport.set(viewport.x, viewport.y, viewport.width, viewport.height);
        this.nativeTarget.scissor.copy(this.nativeTarget.viewport);
        this.renderer.setRenderTargetFramebuffer(this.nativeTarget, this.nativeLayer.framebuffer);
        this.renderer.setRenderTarget(this.nativeTarget);
        this.renderer.render(this.scene, this.camera);
    }
}
