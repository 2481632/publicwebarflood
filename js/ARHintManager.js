import * as THREE from './three.js';

/**
 * ARHintManager - Displays hint text at the bottom of the AR screen
 * Uses canvas-based text texture rendered as a Three.js Sprite
 */
export class ARHintManager {
    constructor(scene, camera) {
        this.scene = scene;
        this.camera = camera;
        this.sprite = null;
        this.texture = null;
        this.canvas = null;
        this.ctx = null;
        
        this.init();
    }
    
    init() {
        // Create canvas for text rendering
        this.canvas = document.createElement('canvas');
        this.canvas.width = 1024;
        this.canvas.height = 128;
        this.ctx = this.canvas.getContext('2d');
        
        // Create texture from canvas
        this.texture = new THREE.CanvasTexture(this.canvas);
        this.texture.generateMipmaps = false;
        this.texture.minFilter = THREE.LinearFilter;
        this.texture.magFilter = THREE.LinearFilter;
        
        // Create sprite material
        const material = new THREE.SpriteMaterial({
            map: this.texture,
            transparent: true,
            opacity: 0.9
        });
        
        // Create sprite
        this.sprite = new THREE.Sprite(material);
        this.sprite.scale.set(1.2, 0.15, 1);
        this.sprite.visible = false;
        
        this.scene.add(this.sprite);
        
        // Initial render
        this.updateText("Wait until cursor is visible, then tap to place anchor");
    }
    
    /**
     * Update the hint text
     * @param {string} text - The text to display
     */
    updateText(text) {
        if (!this.ctx) return;
        
        const ctx = this.ctx;
        const width = this.canvas.width;
        const height = this.canvas.height;
        
        // Clear canvas
        ctx.clearRect(0, 0, width, height);
        
        // Draw semi-transparent background
        ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
        ctx.fillRect(0, 0, width, height);
        
        // Draw cyberpunk-style border
        ctx.strokeStyle = '#00ffff';
        ctx.lineWidth = 4;
        ctx.strokeRect(2, 2, width - 4, height - 4);
        
        // Draw inner glow effect
        ctx.shadowColor = '#00ffff';
        ctx.shadowBlur = 10;
        ctx.strokeStyle = 'rgba(0, 255, 255, 0.3)';
        ctx.lineWidth = 2;
        ctx.strokeRect(8, 8, width - 16, height - 16);
        ctx.shadowBlur = 0;
        
        // Draw text
        ctx.fillStyle = '#00ffff';
        ctx.font = 'bold 32px "Courier New", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        
        // Add text glow
        ctx.shadowColor = '#00ffff';
        ctx.shadowBlur = 15;
        ctx.fillText(text, width / 2, height / 2);
        ctx.shadowBlur = 0;
        
        // Update texture
        this.texture.needsUpdate = true;
    }
    
    /**
     * Show the hint
     */
    show() {
        if (this.sprite) {
            this.sprite.visible = true;
        }
    }
    
    /**
     * Hide the hint
     */
    hide() {
        if (this.sprite) {
            this.sprite.visible = false;
        }
    }
    
    /**
     * Update position to stay at bottom of screen
     * Should be called in the render loop
     */
    update() {
        if (!this.sprite.visible || !this.camera) return;
        
        // Get camera position and direction
        const cameraPosition = new THREE.Vector3();
        const cameraQuaternion = new THREE.Quaternion();
        const cameraScale = new THREE.Vector3();
        this.camera.matrix.decompose(cameraPosition, cameraQuaternion, cameraScale);
        
        // Position at bottom center of view
        // Move down and forward from camera
        const offset = new THREE.Vector3(0, -0.25, -0.8);
        offset.applyQuaternion(cameraQuaternion);
        
        this.sprite.position.copy(cameraPosition).add(offset);
        this.sprite.quaternion.copy(cameraQuaternion);
    }
}
