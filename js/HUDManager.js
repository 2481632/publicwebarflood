import { DebugState } from './DebugState.js';
import * as THREE from './three.js';

export class HUDManager {
    constructor(scene, camera) {
        this.scene = scene;
        this.camera = camera;
        this.canvas = document.createElement('canvas');
        this.canvas.width = 1500;
        this.canvas.height = 1500;
        this.ctx = this.canvas.getContext('2d');

        // Create plane with canvas texture
        this.texture = new THREE.CanvasTexture(this.canvas);
        this.texture.generateMipmaps = false;
        this.texture.minFilter = THREE.LinearFilter; // Ensure sharp text
        this.texture.magFilter = THREE.LinearFilter;
        this.material = new THREE.SpriteMaterial({ map: this.texture, transparent: true });
        this.sprite = new THREE.Sprite(this.material);
        this.sprite.scale.set(0.5, 0.5, 1); // Adjust size
        this.scene.add(this.sprite);

        // Position in front of camera
        this.sprite.position.set(0, 0, -1);
        this.sprite.visible = false; // Show only in AR
        this.lastCanvasUpdate = 0;
        this.canvasUpdateInterval = 250;
    }

    update() {
        const now = performance.now();
        if (now - this.lastCanvasUpdate >= this.canvasUpdateInterval) {
            this.lastCanvasUpdate = now;
            this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
            this.ctx.fillStyle = 'white';
            this.ctx.font = 'bold 64px Arial';
            this.ctx.textBaseline = 'top';
            this.ctx.fillText(`Dummy Mode: ${DebugState.dummyMode ? 'ON' : 'OFF'}`, 20, 40);
            this.ctx.fillText(`XR Session: ${DebugState.xrActive ? 'active' : 'inactive'}`, 20, 140);
            this.ctx.fillText(`Hit-Test: ${DebugState.hitTestActive ? 'active' : 'inactive'}, ${DebugState.hitTestValid ? 'valid' : 'invalid'}`, 20, 240);
            this.ctx.fillText(`Anchor: ${DebugState.anchorSet ? 'set' : 'not set'}`, 20, 340);
            this.ctx.fillText(`Tracking State: ${DebugState.trackingState}`, 20, 440);
            this.ctx.fillText(`Depth Support: ${DebugState.depthSupported ? 'available' : 'unavailable'}`, 20, 540);
            this.ctx.fillText(`Depth Data: ${DebugState.depthActive ? 'active' : 'inactive'}`, 20, 640);
            this.ctx.fillText(`Depth Mode: ${DebugState.depthUsage} / ${DebugState.depthDataFormat}`, 20, 740);
            const depthSize = DebugState.depthWidth && DebugState.depthHeight
                ? `${DebugState.depthWidth}x${DebugState.depthHeight}`
                : 'N/A';
            this.ctx.fillText(`Depth Size: ${depthSize}`, 20, 840);
            this.ctx.fillText(`Depth Occlusion: ${DebugState.depthOcclusionActive ? 'active' : 'inactive'}`, 20, 940);
            this.ctx.fillText(`Depth Error: ${DebugState.depthError || 'none'}`, 20, 1040);
            this.ctx.fillText(`Camera Height: ${DebugState.cameraHeight ? DebugState.cameraHeight.toFixed(2) + 'm' : 'N/A'}`, 20, 1140);
            this.ctx.fillText(`Water Height: ${DebugState.waterHeight.toFixed(2)}m`, 20, 1240);
            this.ctx.fillText(`FPS: ${DebugState.fps}`, 20, 1340);

            this.texture.needsUpdate = true;
        }

        // Extract position and quaternion from camera matrix (since matrixAutoUpdate is false)
        const cameraPosition = new THREE.Vector3();
        const cameraQuaternion = new THREE.Quaternion();
        const cameraScale = new THREE.Vector3();
        this.camera.matrix.decompose(cameraPosition, cameraQuaternion, cameraScale);

        // Update sprite position to camera - slightly lower for better viewing
        this.sprite.position.copy(cameraPosition);
        this.sprite.position.add(new THREE.Vector3(0, -0.3, -1).applyQuaternion(cameraQuaternion));
        this.sprite.quaternion.copy(cameraQuaternion);
    }

    show() {
        this.sprite.visible = true;
    }

    hide() {
        this.sprite.visible = false;
    }
}
