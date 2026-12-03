import * as THREE from './three.js';

const SECTION_HEIGHT = 2;
const STAFF_WIDTH = 0.15;
const STAFF_DEPTH = 0.035;
const SECTION_DECIMETERS = SECTION_HEIGHT * 10;
const meterLabel = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1 });

function drawSection(firstDecimeter) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 2048;
    const ctx = canvas.getContext('2d');
    const step = canvas.height / SECTION_DECIMETERS;
    ctx.fillStyle = '#fcfbf5';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.textBaseline = 'middle';

    for (let decimeter = 0; decimeter < SECTION_DECIMETERS; decimeter++) {
        const top = canvas.height - (decimeter + 1) * step;
        ctx.fillStyle = '#171a1d';
        const spine = Math.floor(decimeter / 5) % 2 === 0 ? 13 : 83;
        ctx.fillRect(spine, top, 19, step);
        for (const fraction of [0, 0.4, 0.8]) {
            ctx.fillRect(13, top + fraction * step, 89, step / 5);
        }
    }

    for (let decimeter = 0; decimeter <= SECTION_DECIMETERS; decimeter++) {
        const height = firstDecimeter + decimeter;
        const isMajor = height % 5 === 0;
        const y = canvas.height - decimeter * step;
        if (isMajor) {
            ctx.fillStyle = '#b7252c';
            ctx.fillRect(11, Math.max(0, Math.min(canvas.height - 8, y - 4)), 94, 8);
        }
        // The shared 2 m mark is printed on the lower section only.
        if (firstDecimeter > 0 && decimeter === 0) continue;
        ctx.fillStyle = '#171a1d';
        ctx.font = isMajor ? 'bold 43px sans-serif' : '34px sans-serif';
        const label = meterLabel.format(height / 10);
        ctx.fillText(isMajor ? `${label} m` : label, 117, Math.max(28, Math.min(canvas.height - 28, y)));
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
}

function createSection(firstDecimeter) {
    const section = new THREE.Group();
    section.position.y = firstDecimeter / 10 + SECTION_HEIGHT / 2;
    const body = new THREE.Mesh(
        new THREE.BoxGeometry(STAFF_WIDTH, SECTION_HEIGHT, STAFF_DEPTH),
        new THREE.MeshBasicMaterial({ color: 0xb9bec1 })
    );
    section.add(body);
    const geometry = new THREE.PlaneGeometry(STAFF_WIDTH, SECTION_HEIGHT);
    const material = new THREE.MeshBasicMaterial({ map: drawSection(firstDecimeter), toneMapped: false });
    for (const side of [1, -1]) {
        const face = new THREE.Mesh(geometry, material);
        face.position.z = side * (STAFF_DEPTH / 2 + 0.001);
        if (side < 0) face.rotation.y = Math.PI;
        section.add(face);
    }
    return section;
}

export class LevelingStaff extends THREE.Group {
    constructor() {
        super();
        this.extension = createSection(SECTION_DECIMETERS);
        this.extension.visible = false;
        this.add(createSection(0), this.extension);
    }

    setWaterHeight(height) {
        this.extension.visible = height > SECTION_HEIGHT;
    }
}
