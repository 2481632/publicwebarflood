import { DebugState } from './DebugState.js';

export class HitTestManager {
    constructor(xrSessionManager) {
        this.sessionManager = xrSessionManager;
        this.hitTestSource = null;
        this.hitPose = null;
        this.viewerSpace = null;
    }

    async init() {
        if (!this.sessionManager.session) return;

        try {
            this.viewerSpace = await this.sessionManager.session.requestReferenceSpace('viewer');
            
            this.hitTestSource = await this.sessionManager.session.requestHitTestSource({
                space: this.viewerSpace
            });
            console.log('Hit-test initialized successfully');
        } catch (e) {
            console.warn('Hit-test not available:', e);
            DebugState.hitTestActive = false;
        }
    }

    update(frame) {
        if (!this.hitTestSource) return;

        const results = frame.getHitTestResults(this.hitTestSource);
        DebugState.hitTestActive = results.length > 0;

        if (results.length > 0) {
            this.hitPose = results[0].getPose(this.sessionManager.referenceSpace);
            DebugState.hitTestValid = true;
        } else {
            this.hitPose = null;
            DebugState.hitTestValid = false;
        }
    }

    getHitPose() {
        return this.hitPose;
    }
}