export class DummyFloodModel {
    constructor() {
        this.startHeight = 0.0;
        this.endHeight = 1.2;
        this.duration = 60000; // 60 seconds in ms
        this.startTime = null;
    }

    start() {
        this.startTime = performance.now();
    }

    update() {
        if (!this.startTime) return this.startHeight;
        const elapsed = performance.now() - this.startTime;
        const progress = Math.min(elapsed / this.duration, 1.0);
        return this.startHeight + (this.endHeight - this.startHeight) * progress;
    }
}