import * as THREE from './three.js';

const SURFACE_MARGIN_METERS = 0.02;
const FULL_EFFECT_DEPTH_METERS = 0.6;
const EFFECT_DAMPING = 7;

export class UnderwaterEffectManager {
    constructor(scene, camera = null) {
        this.scene = scene;
        this.camera = camera;
        this.enabled = true;
        this.strength = 0;
        this.lastUpdateTime = null;
        this.worldLightDirection = new THREE.Vector3(-0.25, -1, -0.35).normalize();
        this.cameraPosition = new THREE.Vector3();
        this.cameraQuaternion = new THREE.Quaternion();
        this.cameraScale = new THREE.Vector3();
        this.inverseCameraQuaternion = new THREE.Quaternion();
        this.viewLightDirection = new THREE.Vector3();
        this.projectedRayDirection = new THREE.Vector2();

        this.material = new THREE.ShaderMaterial({
            uniforms: {
                time: { value: 0 },
                strength: { value: 0 },
                hazeStrength: { value: 1.35 },
                lightRayStrength: { value: 0.8 },
                rayDirection: { value: new THREE.Vector2(0, -1) },
                rayVisibility: { value: 1 },
                raySeed: { value: Math.random() * 1000 }
            },
            vertexShader: `
                varying vec2 vUv;

                void main() {
                    vUv = uv;
                    gl_Position = vec4(position.xy, 0.0, 1.0);
                }
            `,
            fragmentShader: `
                uniform float time;
                uniform float strength;
                uniform float hazeStrength;
                uniform float lightRayStrength;
                uniform vec2 rayDirection;
                uniform float rayVisibility;
                uniform float raySeed;
                varying vec2 vUv;

                float randomValue(float value) {
                    return fract(sin(value * 127.1) * 43758.5453123);
                }

                float smoothRandom(float value) {
                    float base = floor(value);
                    float offset = fract(value);
                    float blend = offset * offset * (3.0 - 2.0 * offset);
                    return mix(
                        randomValue(base),
                        randomValue(base + 1.0),
                        blend
                    );
                }

                void main() {
                    float verticalFog = smoothstep(0.0, 1.0, 1.0 - vUv.y);
                    float vignette = smoothstep(
                        0.2,
                        0.85,
                        length((vUv - 0.5) * vec2(1.1, 0.9))
                    );
                    float movingHaze = 0.5 + 0.5
                        * sin(vUv.x * 12.0 - time * 0.28)
                        * sin(vUv.y * 18.0 + time * 0.35);

                    // Projected world-space direction keeps the shafts aligned
                    // with the environment when the device rolls. Smooth value
                    // noise moves their source, angle, spacing and brightness
                    // irregularly without introducing frame-to-frame flicker.
                    vec2 rayTravel = normalize(rayDirection);
                    vec2 rayPerpendicular = vec2(-rayTravel.y, rayTravel.x);
                    float sourceDrift = smoothRandom(
                        time * 0.16 + raySeed
                    ) - 0.5;
                    float angleDrift = (
                        smoothRandom(time * 0.11 + raySeed * 1.73) - 0.5
                    ) * 0.14;
                    rayTravel = normalize(
                        rayTravel + rayPerpendicular * angleDrift
                    );
                    rayPerpendicular = vec2(-rayTravel.y, rayTravel.x);

                    vec2 rayOrigin = vec2(0.5)
                        - rayTravel * 0.85
                        + rayPerpendicular * sourceDrift * 0.38;
                    vec2 fromRayOrigin = vUv - rayOrigin;
                    float distanceAlongRay = dot(fromRayOrigin, rayTravel);
                    float distanceAcrossRay = dot(
                        fromRayOrigin,
                        rayPerpendicular
                    );
                    float rayCoordinate = distanceAcrossRay
                        / max(distanceAlongRay + 0.08, 0.12);
                    float primaryPhase = smoothRandom(
                        time * 0.20 + raySeed * 2.31
                    ) * 6.2831853;
                    float secondaryPhase = smoothRandom(
                        time * 0.14 + raySeed * 3.17
                    ) * 6.2831853;
                    float spacingVariation = mix(
                        0.82,
                        1.18,
                        smoothRandom(time * 0.09 + raySeed * 4.07)
                    );
                    float primaryRays = pow(
                        max(0.0, 0.5 + 0.5 * sin(
                            rayCoordinate * 7.0 * spacingVariation
                            + primaryPhase
                        )),
                        5.0
                    );
                    float secondaryRays = pow(
                        max(0.0, 0.5 + 0.5 * sin(
                            rayCoordinate * 11.0 / spacingVariation
                            - secondaryPhase + 1.7
                        )),
                        8.0
                    );
                    float rayEnvelope = smoothstep(
                        0.02,
                        0.20,
                        distanceAlongRay
                    ) * (1.0 - smoothstep(
                        0.85,
                        1.55,
                        distanceAlongRay
                    ));
                    float intensityVariation = mix(
                        0.65,
                        1.0,
                        smoothRandom(time * 0.13 + raySeed * 5.11)
                    );
                    float lightRays = clamp(
                        primaryRays + secondaryRays * 0.45,
                        0.0,
                        1.0
                    ) * rayEnvelope * rayVisibility * intensityVariation;

                    vec3 shallowTint = vec3(0.015, 0.20, 0.25);
                    vec3 deepTint = vec3(0.0, 0.045, 0.09);
                    vec3 fogColor = mix(shallowTint, deepTint, verticalFog * 0.75);
                    fogColor += vec3(0.0, 0.025, 0.03) * movingHaze;
                    fogColor += vec3(0.14, 0.34, 0.30)
                        * lightRays * lightRayStrength;

                    float fogAlpha = strength * hazeStrength * (
                        0.31
                        + verticalFog * 0.14
                        + vignette * 0.12
                        + movingHaze * 0.03
                    ) + strength * lightRays * lightRayStrength * 0.03;
                    fogAlpha = min(fogAlpha, 0.82);
                    gl_FragColor = vec4(fogColor, fogAlpha);
                }
            `,
            transparent: true,
            depthTest: false,
            depthWrite: false,
            toneMapped: false
        });

        this.geometry = new THREE.PlaneGeometry(2, 2);
        this.mesh = new THREE.Mesh(this.geometry, this.material);
        this.mesh.frustumCulled = false;
        this.mesh.renderOrder = 10000;
        this.mesh.visible = false;
        this.scene.add(this.mesh);
    }

    setEnabled(enabled) {
        this.enabled = Boolean(enabled);
        if (!this.enabled) {
            this.strength = 0;
            this.lastUpdateTime = null;
            this.material.uniforms.strength.value = 0;
            this.mesh.visible = false;
        }
    }

    getTargetStrength(cameraHeight, waterHeight, anchorSet) {
        if (!this.enabled
                || !anchorSet
                || !Number.isFinite(cameraHeight)
                || !Number.isFinite(waterHeight)) {
            return 0;
        }

        const submergedDepth = waterHeight - cameraHeight - SURFACE_MARGIN_METERS;
        if (submergedDepth <= 0) return 0;

        const normalizedDepth = THREE.MathUtils.clamp(
            submergedDepth / FULL_EFFECT_DEPTH_METERS,
            0,
            1
        );
        const smoothDepth = normalizedDepth * normalizedDepth
            * (3 - 2 * normalizedDepth);

        // A small base haze makes crossing the surface perceptible, while the
        // remaining strength grows smoothly with the actual submersion depth.
        return 0.25 + smoothDepth * 0.75;
    }

    updateRayOrientation() {
        if (!this.camera) return;

        this.camera.matrix.decompose(
            this.cameraPosition,
            this.cameraQuaternion,
            this.cameraScale
        );
        this.inverseCameraQuaternion.copy(this.cameraQuaternion).invert();
        this.viewLightDirection.copy(this.worldLightDirection).applyQuaternion(
            this.inverseCameraQuaternion
        );

        const projection = this.camera.projectionMatrix.elements;
        this.projectedRayDirection.set(
            this.viewLightDirection.x * projection[0],
            this.viewLightDirection.y * projection[5]
        );
        const projectedLength = this.projectedRayDirection.length();
        const viewPlaneLength = Math.hypot(
            this.viewLightDirection.x,
            this.viewLightDirection.y
        );

        if (projectedLength > 0.001) {
            this.projectedRayDirection.multiplyScalar(1 / projectedLength);
            this.material.uniforms.rayDirection.value.copy(
                this.projectedRayDirection
            );
        }

        this.material.uniforms.rayVisibility.value = THREE.MathUtils.smoothstep(
            viewPlaneLength,
            0.05,
            0.35
        );
    }

    update(cameraHeight, waterHeight, anchorSet, now = performance.now()) {
        const targetStrength = this.getTargetStrength(
            cameraHeight,
            waterHeight,
            anchorSet
        );
        const deltaSeconds = this.lastUpdateTime === null
            ? 1 / 60
            : Math.min(Math.max((now - this.lastUpdateTime) / 1000, 0), 0.05);

        this.strength = THREE.MathUtils.damp(
            this.strength,
            targetStrength,
            EFFECT_DAMPING,
            deltaSeconds
        );
        this.lastUpdateTime = now;

        this.updateRayOrientation();
        this.material.uniforms.time.value = now / 1000;
        this.material.uniforms.strength.value = this.strength;
        this.mesh.visible = targetStrength > 0 || this.strength > 0.002;

        return this.strength;
    }

    dispose() {
        this.scene.remove(this.mesh);
        this.geometry.dispose();
        this.material.dispose();
    }
}
