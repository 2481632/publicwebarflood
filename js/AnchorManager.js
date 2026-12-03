import { DebugState } from './DebugState.js';
import { LevelingStaff } from './LevelingStaff.js';
import * as THREE from './three.js';

export const DEFAULT_WATER_PLANE_SIZE_METERS = 8;
export const MIN_WATER_PLANE_SIZE_METERS = 1;
export const MAX_WATER_PLANE_SIZE_METERS = 50;
export const DEFAULT_CONTOUR_SMOOTHING = 1;
export const MIN_CONTOUR_SMOOTHING = 0;
export const MAX_CONTOUR_SMOOTHING = 10;
const WATER_PLANE_SEGMENTS = 64;
const WATER_FOLLOW_DAMPING = 8;
const WATER_HEIGHT_DAMPING = 4;
const DEPTH_BLEND_DAMPING = 12;

function disposeObjects(root) {
    const geometries = new Set();
    const materials = new Set();
    const textures = new Set();
    root.removeFromParent();
    root.traverse(object => {
        if (object.geometry && !object.isSprite) geometries.add(object.geometry);
        if (object.material) materials.add(object.material);
    });
    for (const material of materials) {
        if (material.map) textures.add(material.map);
        material.dispose();
    }
    for (const geometry of geometries) geometry.dispose();
    for (const texture of textures) texture.dispose();
}

export class AnchorManager {
    constructor(
        scene,
        hitTestManager,
        floodModel,
        camera,
        depthSensingManager = null,
        waterPlaneSizeMeters = DEFAULT_WATER_PLANE_SIZE_METERS,
        contourSmoothing = DEFAULT_CONTOUR_SMOOTHING,
        { useLevelingStaff = false } = {}
    ) {
        this.scene = scene;
        this.hitTestManager = hitTestManager;
        this.floodModel = floodModel;
        this.camera = camera;
        this.depthSensingManager = depthSensingManager;
        this.useLevelingStaff = useLevelingStaff;
        const requestedWaterPlaneSize = Number(waterPlaneSizeMeters);
        this.waterPlaneSizeMeters = Number.isFinite(requestedWaterPlaneSize)
            ? THREE.MathUtils.clamp(
                requestedWaterPlaneSize,
                MIN_WATER_PLANE_SIZE_METERS,
                MAX_WATER_PLANE_SIZE_METERS
            )
            : DEFAULT_WATER_PLANE_SIZE_METERS;
        const requestedContourSmoothing = Number(contourSmoothing);
        this.contourSmoothing = Number.isFinite(requestedContourSmoothing)
            ? THREE.MathUtils.clamp(
                requestedContourSmoothing,
                MIN_CONTOUR_SMOOTHING,
                MAX_CONTOUR_SMOOTHING
            )
            : DEFAULT_CONTOUR_SMOOTHING;
        this.anchor = null;
        this.anchorRoot = null;
        this.groundY = 0;
        this.waterMaterial = null;
        this.startTime = performance.now();
        this.waterHeightLabelOffset = 0.1;
        this.waterFollowInitialized = false;
        this.lastWaterFollowTime = null;
        this.displayedWaterHeight = null;
        this.lastWaterHeightTime = null;
        this.depthOcclusionBlend = 0;
        this.lastDepthBlendTime = null;
        
        // Reticle for preview - improved design
        const reticleGroup = new THREE.Group();
        
        // Outer ring with glow effect
        const outerRing = new THREE.Mesh(
            new THREE.RingGeometry(0.25, 0.3, 64),
            new THREE.MeshBasicMaterial({ color: 0x00ffff, transparent: true, opacity: 0.8, side: THREE.DoubleSide })
        );
        reticleGroup.add(outerRing);
        
        // Inner ring
        const innerRing = new THREE.Mesh(
            new THREE.RingGeometry(0.15, 0.18, 64),
            new THREE.MeshBasicMaterial({ color: 0x00ffff, transparent: true, opacity: 0.6, side: THREE.DoubleSide })
        );
        reticleGroup.add(innerRing);
        
        // Center dot
        const centerDot = new THREE.Mesh(
            new THREE.CircleGeometry(0.03, 32),
            new THREE.MeshBasicMaterial({ color: 0x00ffff })
        );
        reticleGroup.add(centerDot);
        
        // Crosshair lines
        const lineMaterial = new THREE.LineBasicMaterial({ color: 0x00ffff, transparent: true, opacity: 0.5 });
        
        // Horizontal line
        const hGeom = new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(-0.1, 0, 0),
            new THREE.Vector3(0.1, 0, 0)
        ]);
        reticleGroup.add(new THREE.Line(hGeom, lineMaterial));
        
        // Vertical line
        const vGeom = new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(0, 0, -0.1),
            new THREE.Vector3(0, 0, 0.1)
        ]);
        reticleGroup.add(new THREE.Line(vGeom, lineMaterial));
        
        this.reticle = reticleGroup;
        this.reticle.rotation.x = -Math.PI / 2;
        this.scene.add(this.reticle);
        
        // Store reference to outer ring for pulsing effect
        this.reticleOuterRing = outerRing;
    }

    setAnchor(hitPose, camera) {
        if (!hitPose) return;

        const transform = hitPose.transform;
        this.groundY = transform.position.y;
        
        // Extract camera position from matrix for initial height
        const cameraPosition = new THREE.Vector3();
        const cameraQuaternion = new THREE.Quaternion();
        const cameraScale = new THREE.Vector3();
        camera.matrix.decompose(cameraPosition, cameraQuaternion, cameraScale);
        DebugState.cameraHeight = cameraPosition.y - this.groundY;

        this.anchor = hitPose;
        DebugState.anchorSet = true;

        this.anchorRoot = new THREE.Object3D();
        this.anchorRoot.matrixAutoUpdate = false;
        this.anchorRoot.position.set(transform.position.x, transform.position.y, transform.position.z);
        if (!this.useLevelingStaff) {
            this.anchorRoot.quaternion.set(transform.orientation.x, transform.orientation.y, transform.orientation.z, transform.orientation.w);
        }
        this.anchorRoot.updateMatrix();

        const groundMarker = this.useLevelingStaff
            ? new THREE.Mesh(new THREE.RingGeometry(0.16, 0.175, 48), new THREE.MeshBasicMaterial({ color: 0x41c7ef }))
            : new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.01), new THREE.MeshBasicMaterial({ color: 0x00ff00 }));
        if (this.useLevelingStaff) {
            groundMarker.rotation.x = -Math.PI / 2;
            groundMarker.position.y = 0.005;
        }
        groundMarker.matrixAutoUpdate = false;
        groundMarker.updateMatrix();
        this.anchorRoot.add(groundMarker);

        // Enhanced water material with environment reflections
        this.waterMaterial = new THREE.ShaderMaterial({
            uniforms: {
                time: { value: 0 },
                deepColor: { value: new THREE.Color(0x003366) },      // Deep ocean blue
                shallowColor: { value: new THREE.Color(0x0099cc) },   // Lighter cyan
                highlightColor: { value: new THREE.Color(0xccffff) }, // Sparkle/foam color
                sunDirection: { value: new THREE.Vector3(0.3, 1.0, 0.5).normalize() },
                envMap: { value: this.scene.environment },
                envMapIntensity: { value: 0.8 },
                depthTexture: { value: null },
                depthAvailable: { value: false },
                depthOcclusionBlend: { value: 0.0 },
                rawValueToMeters: { value: 1.0 },
                normDepthBufferFromNormView: { value: new THREE.Matrix4() },
                depthDataFormat: { value: 0 },
                depthBias: { value: 0.03 },
                depthTextureSize: { value: new THREE.Vector2(1, 1) },
                occlusionOutlineColor: { value: new THREE.Color(0x00141f) },
                occlusionOutlineWidth: { value: 3.5 },
                occlusionOutlineStrength: { value: 0.85 },
                planeOutlineWidth: { value: 3.5 },
                contourSmoothing: { value: this.contourSmoothing }
            },
            vertexShader: `
                uniform float time;
                varying vec2 vUv;
                varying vec3 vWorldPosition;
                varying vec3 vNormal;
                varying float vWaveHeight;
                varying vec4 vClipPosition;
                varying float vVirtualDepth;
                
                // Simplex noise function for more natural waves
                vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
                vec2 mod289(vec2 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
                vec3 permute(vec3 x) { return mod289(((x*34.0)+1.0)*x); }
                
                float snoise(vec2 v) {
                    const vec4 C = vec4(0.211324865405187, 0.366025403784439,
                                       -0.577350269189626, 0.024390243902439);
                    vec2 i  = floor(v + dot(v, C.yy));
                    vec2 x0 = v -   i + dot(i, C.xx);
                    vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
                    vec4 x12 = x0.xyxy + C.xxzz;
                    x12.xy -= i1;
                    i = mod289(i);
                    vec3 p = permute(permute(i.y + vec3(0.0, i1.y, 1.0))
                                           + i.x + vec3(0.0, i1.x, 1.0));
                    vec3 m = max(0.5 - vec3(dot(x0,x0), dot(x12.xy,x12.xy),
                                           dot(x12.zw,x12.zw)), 0.0);
                    m = m*m; m = m*m;
                    vec3 x = 2.0 * fract(p * C.www) - 1.0;
                    vec3 h = abs(x) - 0.5;
                    vec3 ox = floor(x + 0.5);
                    vec3 a0 = x - ox;
                    m *= 1.79284291400159 - 0.85373472095314 * (a0*a0 + h*h);
                    vec3 g;
                    g.x = a0.x * x0.x + h.x * x0.y;
                    g.yz = a0.yz * x12.xz + h.yz * x12.yw;
                    return 130.0 * dot(m, g);
                }
                
                void main() {
                    vUv = uv;
                    vec3 pos = position;
                    vec3 baseWorldPosition = (modelMatrix * vec4(position, 1.0)).xyz;
                    vec2 waveCoord = baseWorldPosition.xz;
                    
                    // Create multi-layered wave animation
                    float time1 = time * 0.8;
                    float time2 = time * 1.2;
                    float time3 = time * 0.5;
                    
                    // Large rolling waves
                    float wave1 = snoise(vec2(waveCoord.x * 0.5 + time1 * 0.3, waveCoord.y * 0.5 + time1 * 0.2)) * 0.03;
                    // Medium waves
                    float wave2 = snoise(vec2(waveCoord.x * 1.0 - time2 * 0.4, waveCoord.y * 1.0 + time2 * 0.3)) * 0.02;
                    // Small ripples
                    float wave3 = snoise(vec2(waveCoord.x * 2.5 + time3 * 0.5, waveCoord.y * 2.5 - time3 * 0.4)) * 0.01;
                    
                    vWaveHeight = wave1 + wave2 + wave3;
                    pos.z += vWaveHeight;
                    
                    // Calculate approximate normal for lighting
                    float offset = 0.01;
                    float waveRight = snoise(vec2((waveCoord.x + offset) * 0.5 + time1 * 0.3, waveCoord.y * 0.5 + time1 * 0.2)) * 0.03
                                    + snoise(vec2((waveCoord.x + offset) * 1.0 - time2 * 0.4, waveCoord.y * 1.0 + time2 * 0.3)) * 0.02
                                    + snoise(vec2((waveCoord.x + offset) * 2.5 + time3 * 0.5, waveCoord.y * 2.5 - time3 * 0.4)) * 0.01;
                    float waveUp = snoise(vec2(waveCoord.x * 0.5 + time1 * 0.3, (waveCoord.y + offset) * 0.5 + time1 * 0.2)) * 0.03
                                 + snoise(vec2(waveCoord.x * 1.0 - time2 * 0.4, (waveCoord.y + offset) * 1.0 + time2 * 0.3)) * 0.02
                                 + snoise(vec2(waveCoord.x * 2.5 + time3 * 0.5, (waveCoord.y + offset) * 2.5 - time3 * 0.4)) * 0.01;
                    
                    vec3 tangentX = vec3(offset, 0.0, waveRight - vWaveHeight);
                    vec3 tangentY = vec3(0.0, offset, waveUp - vWaveHeight);
                    vec3 localNormal = normalize(cross(tangentX, tangentY));
                    vNormal = normalize(mat3(modelMatrix) * localNormal);
                    
                    vWorldPosition = (modelMatrix * vec4(pos, 1.0)).xyz;
                    vec4 viewPosition = modelViewMatrix * vec4(pos, 1.0);
                    vVirtualDepth = -viewPosition.z;
                    vClipPosition = projectionMatrix * viewPosition;
                    gl_Position = vClipPosition;
                }
            `,
            fragmentShader: `
                uniform vec3 deepColor;
                uniform vec3 shallowColor;
                uniform vec3 highlightColor;
                uniform vec3 sunDirection;
                uniform samplerCube envMap;
                uniform float envMapIntensity;
                uniform sampler2D depthTexture;
                uniform bool depthAvailable;
                uniform float depthOcclusionBlend;
                uniform float rawValueToMeters;
                uniform mat4 normDepthBufferFromNormView;
                uniform int depthDataFormat;
                uniform float depthBias;
                uniform vec2 depthTextureSize;
                uniform vec3 occlusionOutlineColor;
                uniform float occlusionOutlineWidth;
                uniform float occlusionOutlineStrength;
                uniform float planeOutlineWidth;
                uniform float contourSmoothing;
                
                varying vec2 vUv;
                varying vec3 vWorldPosition;
                varying vec3 vNormal;
                varying float vWaveHeight;
                varying vec4 vClipPosition;
                varying float vVirtualDepth;

                float decodeDepth(vec4 packedDepth) {
                    if (depthDataFormat == 1) {
                        return (
                            packedDepth.r * 255.0
                            + packedDepth.g * 255.0 * 256.0
                        ) * rawValueToMeters;
                    }

                    return packedDepth.r * rawValueToMeters;
                }

                float getOcclusion(vec2 uv, float virtualDepth) {
                    float realDepth = decodeDepth(texture2D(depthTexture, uv));
                    if (realDepth <= 0.0) return 0.0;

                    return smoothstep(
                        0.0,
                        depthBias,
                        virtualDepth - realDepth
                    );
                }

                vec4 cubicSplineWeights(float t) {
                    float t2 = t * t;
                    float t3 = t2 * t;
                    float oneMinusT = 1.0 - t;

                    return vec4(
                        oneMinusT * oneMinusT * oneMinusT / 6.0,
                        (3.0 * t3 - 6.0 * t2 + 4.0) / 6.0,
                        (-3.0 * t3 + 3.0 * t2 + 3.0 * t + 1.0) / 6.0,
                        t3 / 6.0
                    );
                }

                float getSplineRow(
                    vec2 basePixel,
                    float rowOffset,
                    vec2 texelSize,
                    vec2 halfTexel,
                    vec4 weightsX,
                    float virtualDepth
                ) {
                    vec2 minUv = halfTexel;
                    vec2 maxUv = vec2(1.0) - halfTexel;
                    vec2 rowPixel = basePixel + vec2(0.0, rowOffset);
                    vec2 uv0 = clamp(
                        (rowPixel + vec2(-1.0, 0.0) + vec2(0.5)) * texelSize,
                        minUv,
                        maxUv
                    );
                    vec2 uv1 = clamp(
                        (rowPixel + vec2( 0.0, 0.0) + vec2(0.5)) * texelSize,
                        minUv,
                        maxUv
                    );
                    vec2 uv2 = clamp(
                        (rowPixel + vec2( 1.0, 0.0) + vec2(0.5)) * texelSize,
                        minUv,
                        maxUv
                    );
                    vec2 uv3 = clamp(
                        (rowPixel + vec2( 2.0, 0.0) + vec2(0.5)) * texelSize,
                        minUv,
                        maxUv
                    );

                    return dot(vec4(
                        getOcclusion(uv0, virtualDepth),
                        getOcclusion(uv1, virtualDepth),
                        getOcclusion(uv2, virtualDepth),
                        getOcclusion(uv3, virtualDepth)
                    ), weightsX);
                }

                float getSplineCoverage(vec2 uv, float virtualDepth) {
                    vec2 safeDepthTextureSize = max(depthTextureSize, vec2(1.0));
                    vec2 texelSize = 1.0 / safeDepthTextureSize;
                    vec2 pixelPosition = uv * safeDepthTextureSize - 0.5;
                    vec2 basePixel = floor(pixelPosition);
                    vec2 subpixelOffset = fract(pixelPosition);
                    vec2 halfTexel = texelSize * 0.5;
                    vec4 weightsX = cubicSplineWeights(subpixelOffset.x);
                    vec4 weightsY = cubicSplineWeights(subpixelOffset.y);

                    // A cubic 4 x 4 B-spline creates a C2-continuous mask:
                    // position, slope and curvature remain smooth across depth
                    // texel boundaries.
                    float row0 = getSplineRow(
                        basePixel, -1.0, texelSize, halfTexel, weightsX, virtualDepth
                    );
                    float row1 = getSplineRow(
                        basePixel,  0.0, texelSize, halfTexel, weightsX, virtualDepth
                    );
                    float row2 = getSplineRow(
                        basePixel,  1.0, texelSize, halfTexel, weightsX, virtualDepth
                    );
                    float row3 = getSplineRow(
                        basePixel,  2.0, texelSize, halfTexel, weightsX, virtualDepth
                    );

                    return dot(vec4(row0, row1, row2, row3), weightsY);
                }

                float getSmoothSplineCoverage(vec2 uv, float virtualDepth) {
                    vec2 texelSize = 1.0 / max(depthTextureSize, vec2(1.0));
                    float center = getSplineCoverage(uv, virtualDepth);

                    if (contourSmoothing <= 0.001) return center;

                    float smoothingRadius = 0.75
                        + min(max(contourSmoothing - 1.0, 0.0), 2.0) * 0.625
                        + max(contourSmoothing - 3.0, 0.0) * 0.25;
                    vec2 sampleOffset = texelSize * smoothingRadius;

                    // Overlapping bicubic fields form a wider contour without
                    // averaging unrelated physical depth values. Factor 1 is
                    // the original five-field cross; larger factors expand the
                    // radius and blend in diagonals for stronger isotropic
                    // smoothing of low-resolution WebXR silhouettes. Above 3,
                    // an inner sample ring fills the wider kernel.
                    float horizontal = getSplineCoverage(
                        uv - vec2(sampleOffset.x, 0.0),
                        virtualDepth
                    ) + getSplineCoverage(
                        uv + vec2(sampleOffset.x, 0.0),
                        virtualDepth
                    );
                    float vertical = getSplineCoverage(
                        uv - vec2(0.0, sampleOffset.y),
                        virtualDepth
                    ) + getSplineCoverage(
                        uv + vec2(0.0, sampleOffset.y),
                        virtualDepth
                    );
                    float crossCoverage = (
                        center * 4.0 + horizontal + vertical
                    ) / 8.0;

                    if (contourSmoothing <= 1.0) {
                        return mix(center, crossCoverage, contourSmoothing);
                    }

                    float diagonals = getSplineCoverage(
                        uv + vec2(-sampleOffset.x, -sampleOffset.y),
                        virtualDepth
                    ) + getSplineCoverage(
                        uv + vec2( sampleOffset.x, -sampleOffset.y),
                        virtualDepth
                    ) + getSplineCoverage(
                        uv + vec2(-sampleOffset.x,  sampleOffset.y),
                        virtualDepth
                    ) + getSplineCoverage(
                        uv + vec2( sampleOffset.x,  sampleOffset.y),
                        virtualDepth
                    );
                    float isotropicCoverage = (
                        center * 4.0
                        + (horizontal + vertical) * 2.0
                        + diagonals
                    ) / 16.0;

                    float isotropicResult = mix(
                        crossCoverage,
                        isotropicCoverage,
                        clamp((contourSmoothing - 1.0) * 0.5, 0.0, 1.0)
                    );

                    if (contourSmoothing <= 3.0) return isotropicResult;

                    vec2 innerOffset = sampleOffset * 0.5;
                    float innerAxes = getSplineCoverage(
                        uv - vec2(innerOffset.x, 0.0),
                        virtualDepth
                    ) + getSplineCoverage(
                        uv + vec2(innerOffset.x, 0.0),
                        virtualDepth
                    ) + getSplineCoverage(
                        uv - vec2(0.0, innerOffset.y),
                        virtualDepth
                    ) + getSplineCoverage(
                        uv + vec2(0.0, innerOffset.y),
                        virtualDepth
                    );
                    float wideCoverage = (
                        center * 4.0
                        + innerAxes * 2.0
                        + horizontal
                        + vertical
                        + diagonals
                    ) / 20.0;

                    return mix(
                        isotropicResult,
                        wideCoverage,
                        clamp((contourSmoothing - 3.0) / 7.0, 0.0, 1.0)
                    );
                }
                
                void main() {
                    // Base color gradient based on wave height
                    float heightFactor = smoothstep(-0.04, 0.04, vWaveHeight);
                    vec3 baseColor = mix(deepColor, shallowColor, heightFactor);
                    
                    // View direction
                    vec3 viewDirection = normalize(cameraPosition - vWorldPosition);
                    
                    // Fresnel effect (more reflective at grazing angles)
                    float fresnel = pow(1.0 - abs(dot(viewDirection, vNormal)), 2.0);
                    fresnel = clamp(fresnel, 0.0, 1.0);
                    
                    // Environment reflection
                    vec3 reflectDir = reflect(-viewDirection, vNormal);
                    vec3 envColor = textureCube(envMap, reflectDir).rgb * envMapIntensity;
                    
                    // Specular highlight
                    vec3 halfVector = normalize(viewDirection + sunDirection);
                    float NdotH = max(dot(vNormal, halfVector), 0.0);
                    float specular = pow(NdotH, 128.0) * 0.6;
                    
                    // Add sparkles on wave crests
                    float sparkle = 0.0;
                    if (vWaveHeight > 0.02) {
                        float sparkleNoise = fract(sin(dot(vWorldPosition.xz, vec2(12.9898, 78.233))) * 43758.5453);
                        sparkle = smoothstep(0.85, 1.0, sparkleNoise) * (vWaveHeight - 0.02) * 8.0;
                    }
                    
                    // Combine all effects
                    vec3 finalColor = baseColor;
                    // Mix in environment reflection based on fresnel
                    finalColor = mix(finalColor, envColor, fresnel * 0.5);
                    finalColor = mix(finalColor, highlightColor, fresnel * 0.2);
                    finalColor += highlightColor * specular;
                    finalColor += highlightColor * sparkle * 0.5;
                    
                    // Variable transparency - more transparent at edges for depth
                    float alpha = 0.75 + fresnel * 0.15;
                    alpha = clamp(alpha, 0.6, 0.9);
                    float depthVisibility = 1.0;
                    
                    if (depthAvailable && vVirtualDepth > 0.0) {
                        vec2 normView = (vClipPosition.xy / vClipPosition.w) * 0.5 + 0.5;

                        // WebGL NDC has its origin at the bottom left, while
                        // WebXR normalized view coordinates are defined with
                        // their origin at the top left and Y growing downwards.
                        normView.y = 1.0 - normView.y;

                        vec4 transformedDepthCoord = normDepthBufferFromNormView
                            * vec4(normView, 0.0, 1.0);
                        vec2 depthUv = transformedDepthCoord.xy / transformedDepthCoord.w;

                        if (depthUv.x >= 0.0 && depthUv.x <= 1.0
                                && depthUv.y >= 0.0 && depthUv.y <= 1.0) {
                            // Filter the occlusion result instead of averaging
                            // depth itself. This smooths silhouettes without
                            // inventing false distances between foreground and
                            // background surfaces.
                            float splineCoverage = getSmoothSplineCoverage(
                                depthUv,
                                vVirtualDepth
                            );

                            // Convert the continuous spline field into an
                            // antialiased signed screen-space distance. This
                            // keeps the line width stable when the camera moves
                            // closer to or farther away from the object.
                            float contourThreshold = 0.35;
                            float coveragePerPixel = max(
                                length(vec2(
                                    dFdx(splineCoverage),
                                    dFdy(splineCoverage)
                                )),
                                0.002
                            );
                            float signedContourDistance = (
                                splineCoverage - contourThreshold
                            ) / coveragePerPixel;

                            float occlusion = smoothstep(
                                -0.5,
                                0.5,
                                signedContourDistance
                            );
                            float waterSideDistance = max(
                                -signedContourDistance,
                                0.0
                            );
                            float outlineBand = 1.0 - smoothstep(
                                max(occlusionOutlineWidth - 1.0, 0.0),
                                occlusionOutlineWidth,
                                waterSideDistance
                            );
                            occlusion *= depthOcclusionBlend;
                            outlineBand *= depthOcclusionBlend;
                            float visibleWater = 1.0 - occlusion;
                            depthVisibility = visibleWater;

                            if (visibleWater <= 0.005) discard;

                            finalColor = mix(
                                finalColor,
                                occlusionOutlineColor,
                                outlineBand * occlusionOutlineStrength
                            );
                            alpha = max(alpha, outlineBand * 0.9);
                        }
                    }

                    // Clip the square mesh to a circular, analytically smooth
                    // perimeter. Its signed screen-space distance produces the
                    // same dark water-side contour used around real objects.
                    float normalizedPlaneRadius = length((vUv - 0.5) * 2.0);
                    float planeDistancePerPixel = max(
                        length(vec2(
                            dFdx(normalizedPlaneRadius),
                            dFdy(normalizedPlaneRadius)
                        )),
                        0.0001
                    );
                    float signedPlaneDistance = (
                        1.0 - normalizedPlaneRadius
                    ) / planeDistancePerPixel;
                    float planeCoverage = smoothstep(
                        -0.5,
                        0.5,
                        signedPlaneDistance
                    );
                    float planeOutlineBand = 1.0 - smoothstep(
                        max(planeOutlineWidth - 1.0, 0.0),
                        planeOutlineWidth,
                        max(signedPlaneDistance, 0.0)
                    );
                    finalColor = mix(
                        finalColor,
                        occlusionOutlineColor,
                        planeOutlineBand * occlusionOutlineStrength
                    );
                    alpha = max(alpha, planeOutlineBand * 0.9);
                    // Apply depth visibility last. Otherwise the outer outline
                    // can raise alpha again after a real object occluded it.
                    alpha *= planeCoverage * depthVisibility;
                    if (alpha <= 0.001) discard;

                    gl_FragColor = vec4(finalColor, alpha);
                }
            `,
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide
        });
        
        // The surface follows the user horizontally, so its edge remains well
        // outside the immediate interaction area without creating a huge mesh.
        this.waterPlane = new THREE.Mesh(
            new THREE.PlaneGeometry(
                this.waterPlaneSizeMeters,
                this.waterPlaneSizeMeters,
                WATER_PLANE_SEGMENTS,
                WATER_PLANE_SEGMENTS
            ),
            this.waterMaterial
        );
        this.waterPlane.matrixAutoUpdate = false;
        this.waterPlane.rotation.x = -Math.PI / 2;
        // Shader displacement and a plane crossing the near edge of the view can
        // make Three.js' CPU-side bounding-volume test too aggressive.
        this.waterPlane.frustumCulled = false;
        this.waterPlane.updateMatrix();
        this.anchorRoot.add(this.waterPlane);

        if (this.useLevelingStaff) {
            this.levelingStaff = new LevelingStaff();
            const facing = cameraPosition.clone().sub(this.anchorRoot.position);
            this.levelingStaff.rotation.y = Math.atan2(facing.x, facing.z);
            this.anchorRoot.add(this.levelingStaff);
            this.waterPlane.visible = false;
        } else {
            this.addLegacyStaff();
        }

        this.scene.add(this.anchorRoot);
        this.anchorRoot.updateMatrixWorld(true);
        this.floodModel.start();
    }

    addLegacyStaff() {
        // Water Scale (for visualization, but required as in hierarchy)
        this.waterScale = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1, 0.1), new THREE.MeshBasicMaterial({ color: 0xff0000 }));
        this.waterScale.matrixAutoUpdate = false;
        this.waterScale.updateMatrix();
        this.anchorRoot.add(this.waterScale);

        // Staff Gauge (Pegelstock) - 1.5m height
        const staffGroup = new THREE.Group();
        staffGroup.matrixAutoUpdate = false;
        
        // Main pole (white with black stripes)
        const poleHeight = 1.5;
        const poleWidth = 0.06;
        const poleDepth = 0.06;
        const pole = new THREE.Mesh(
            new THREE.BoxGeometry(poleWidth, poleHeight, poleDepth),
            new THREE.MeshBasicMaterial({ color: 0xffffff })
        );
        pole.position.y = poleHeight / 2;
        staffGroup.add(pole);
        
        // Add measurement markings (every 10cm)
        for (let i = 0; i <= 15; i++) {
            const height = i * 0.1; // 10cm increments
            const isMajor = i % 5 === 0; // Every 50cm is major
            
            const markWidth = isMajor ? 0.08 : 0.05;
            const markHeight = 0.01;
            const markDepth = isMajor ? 0.006 : 0.004;
            
            const mark = new THREE.Mesh(
                new THREE.BoxGeometry(markWidth, markHeight, markDepth),
                new THREE.MeshBasicMaterial({ color: isMajor ? 0xff0000 : 0x000000 })
            );
            mark.position.set(0, height, poleDepth / 2 + 0.002);
            staffGroup.add(mark);
        }
        
        staffGroup.updateMatrix();
        this.anchorRoot.add(staffGroup);

        // Water height label (3D text next to gauge)
        this.labelCanvas = document.createElement('canvas');
        this.labelCanvas.width = 256;
        this.labelCanvas.height = 128;
        this.labelCtx = this.labelCanvas.getContext('2d');
        
        this.labelTexture = new THREE.CanvasTexture(this.labelCanvas);
        this.labelTexture.generateMipmaps = false;
        this.labelTexture.minFilter = THREE.LinearFilter;
        this.labelTexture.magFilter = THREE.LinearFilter;
        
        this.labelSprite = new THREE.Sprite(new THREE.SpriteMaterial({ 
            map: this.labelTexture,
            transparent: true
        }));
        this.labelSprite.scale.set(0.3, 0.15, 1);
        this.labelSprite.position.set(0.2, 0.5, 0); // Position to the right of gauge
        this.anchorRoot.add(this.labelSprite);
    }

    clearAnchor() {
        if (this.anchorRoot) disposeObjects(this.anchorRoot);
        this.anchor = null;
        this.anchorRoot = null;
        this.waterMaterial = null;
        this.waterPlane = null;
        this.waterScale = null;
        this.levelingStaff = null;
        this.labelCanvas = null;
        this.labelCtx = null;
        this.labelSprite = null;
        this.labelTexture = null;
        this.groundY = 0;
        this.waterFollowInitialized = false;
        this.lastWaterFollowTime = null;
        this.displayedWaterHeight = null;
        this.lastWaterHeightTime = null;
        this.depthOcclusionBlend = 0;
        this.lastDepthBlendTime = null;
        DebugState.anchorSet = false;
        DebugState.cameraHeight = null;
        DebugState.waterHeight = 0;
        DebugState.depthOcclusionActive = false;
    }

    dispose() {
        this.clearAnchor();
        disposeObjects(this.reticle);
    }

    update() {
        // Update reticle position and rotation to match surface
        const hitPose = this.hitTestManager.getHitPose();
        if (!DebugState.anchorSet && hitPose && DebugState.hitTestValid) {
            const transform = hitPose.transform;
            this.reticle.position.set(transform.position.x, transform.position.y, transform.position.z);
            
            // Create a quaternion for the "up" orientation (facing the surface)
            const upQuaternion = new THREE.Quaternion();
            upQuaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
            
            // Apply the hit pose orientation, then apply up rotation
            const hitQuaternion = new THREE.Quaternion(
                transform.orientation.x,
                transform.orientation.y,
                transform.orientation.z,
                transform.orientation.w
            );
            this.reticle.quaternion.multiplyQuaternions(hitQuaternion, upQuaternion);
            
            this.reticle.visible = true;
        } else {
            this.reticle.visible = false;
        }

        if (!this.anchorRoot) {
            DebugState.cameraHeight = null;
            DebugState.depthOcclusionActive = false;
            return;
        }

        // Extract camera position from matrix (since matrixAutoUpdate is false)
        const cameraPosition = new THREE.Vector3();
        const cameraQuaternion = new THREE.Quaternion();
        const cameraScale = new THREE.Vector3();
        this.camera.matrix.decompose(cameraPosition, cameraQuaternion, cameraScale);
        
        DebugState.cameraHeight = cameraPosition.y - this.groundY;

        const targetWaterHeight = this.floodModel.update();
        if (targetWaterHeight === null) {
            this.waterPlane.visible = false;
            this.levelingStaff?.setWaterHeight(0);
            this.displayedWaterHeight = null;
            this.lastWaterHeightTime = null;
            DebugState.waterHeight = 0;
            DebugState.depthOcclusionActive = false;
            return;
        }
        this.waterPlane.visible = true;
        this.levelingStaff?.setWaterHeight(Math.max(targetWaterHeight, this.displayedWaterHeight ?? 0));
        const waterHeightTime = performance.now();

        if (this.displayedWaterHeight === null || this.lastWaterHeightTime === null) {
            this.displayedWaterHeight = targetWaterHeight;
        } else {
            const waterHeightDeltaSeconds = Math.min(
                (waterHeightTime - this.lastWaterHeightTime) / 1000,
                0.05
            );
            this.displayedWaterHeight = THREE.MathUtils.damp(
                this.displayedWaterHeight,
                targetWaterHeight,
                WATER_HEIGHT_DAMPING,
                waterHeightDeltaSeconds
            );
        }

        this.lastWaterHeightTime = waterHeightTime;
        const waterHeight = this.displayedWaterHeight;
        DebugState.waterHeight = waterHeight;

        // Update water animation shader time
        if (this.waterMaterial) {
            const updateTime = performance.now();
            this.waterMaterial.uniforms.time.value = (updateTime - this.startTime) / 1000;

            const depthManager = this.depthSensingManager;
            const depthTextureAvailable = Boolean(depthManager && depthManager.texture);
            const depthFrameActive = depthTextureAvailable && (
                typeof depthManager.hasRecentDepthData === 'function'
                    ? depthManager.hasRecentDepthData(updateTime)
                    : DebugState.depthActive
            );
            const depthBlendDeltaSeconds = this.lastDepthBlendTime === null
                ? 1 / 60
                : Math.min((updateTime - this.lastDepthBlendTime) / 1000, 0.05);
            this.depthOcclusionBlend = THREE.MathUtils.damp(
                this.depthOcclusionBlend,
                depthFrameActive ? 1 : 0,
                DEPTH_BLEND_DAMPING,
                depthBlendDeltaSeconds
            );
            this.lastDepthBlendTime = updateTime;

            const uniforms = this.waterMaterial.uniforms;
            uniforms.depthAvailable.value = depthTextureAvailable
                && this.depthOcclusionBlend > 0.001;
            uniforms.depthOcclusionBlend.value = this.depthOcclusionBlend;
            DebugState.depthOcclusionActive = depthTextureAvailable
                && this.depthOcclusionBlend > 0.01;

            if (depthTextureAvailable) {
                uniforms.depthTexture.value = depthManager.texture;
                uniforms.rawValueToMeters.value = depthManager.rawValueToMeters;
                uniforms.normDepthBufferFromNormView.value.copy(
                    depthManager.normDepthBufferFromNormView
                );
                uniforms.depthDataFormat.value = DebugState.depthDataFormat === 'luminance-alpha'
                    ? 1
                    : 0;
                uniforms.depthTextureSize.value.set(
                    depthManager.width,
                    depthManager.height
                );
            }
        }

        // Update water height label
        if (this.labelCtx) {
            this.labelCtx.clearRect(0, 0, this.labelCanvas.width, this.labelCanvas.height);
            this.labelCtx.fillStyle = 'rgba(0, 0, 0, 0.7)';
            this.labelCtx.fillRect(0, 0, this.labelCanvas.width, this.labelCanvas.height);
            this.labelCtx.fillStyle = 'white';
            this.labelCtx.font = 'bold 48px Arial';
            this.labelCtx.textAlign = 'center';
            this.labelCtx.textBaseline = 'middle';
            this.labelCtx.fillText(`${waterHeight.toFixed(2)} m`, this.labelCanvas.width / 2, this.labelCanvas.height / 2);
            this.labelTexture.needsUpdate = true;
            
            // Position label at current water height
            this.labelSprite.position.y = waterHeight + this.waterHeightLabelOffset;
        }

        // Keep the water height anchored, but move its centre horizontally with
        // the user. Time-based damping avoids both handheld tracking jitter and
        // the visible jumps caused by the previous 25 cm snapping grid.
        const cameraInAnchorSpace = this.anchorRoot.worldToLocal(cameraPosition.clone());
        const followTime = performance.now();

        if (!this.waterFollowInitialized || this.lastWaterFollowTime === null) {
            this.waterPlane.position.x = cameraInAnchorSpace.x;
            this.waterPlane.position.z = cameraInAnchorSpace.z;
            this.waterFollowInitialized = true;
        } else {
            const followDeltaSeconds = Math.min(
                (followTime - this.lastWaterFollowTime) / 1000,
                0.05
            );
            this.waterPlane.position.x = THREE.MathUtils.damp(
                this.waterPlane.position.x,
                cameraInAnchorSpace.x,
                WATER_FOLLOW_DAMPING,
                followDeltaSeconds
            );
            this.waterPlane.position.z = THREE.MathUtils.damp(
                this.waterPlane.position.z,
                cameraInAnchorSpace.z,
                WATER_FOLLOW_DAMPING,
                followDeltaSeconds
            );
        }

        this.lastWaterFollowTime = followTime;
        this.waterPlane.position.y = waterHeight;
        this.waterPlane.updateMatrix();
        this.waterPlane.updateMatrixWorld(true);
        
        // Update water scale position/scale and rebuild its matrix
        if (this.waterScale) {
            this.waterScale.scale.y = waterHeight / 1.2; // normalize
            this.waterScale.position.y = waterHeight / 2;
            this.waterScale.updateMatrix();
            this.waterScale.updateMatrixWorld(true);
        }
    }
}
