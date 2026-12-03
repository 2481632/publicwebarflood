/**
 * RealFloodModel - Calculates water plane height based on real station data
 * 
 * The water plane should be placed at the height the water will actually reach
 * relative to the user's ground level.
 * 
 * Calculation when height is auto-detected (GPS):
 * - Ground elevation = User location height - Camera height at anchor placement
 * - Water elevation above sea level = Station height (gaugeZero) + Water level
 * - Water height above ground = Water elevation - Ground elevation
 * 
 * Calculation when height is manually entered (this IS ground height):
 * - Ground elevation = User location height (used directly as ground height)
 * - Water elevation above sea level = Station height (gaugeZero) + Water level
 * - Water height above ground = Water elevation - Ground elevation
 */
export class RealFloodModel {
    constructor(stationHeight, maxWaterLevel, userLocationHeight, isHeightManuallyEntered = false) {
        // All values should be in the same units (cm)
        this.stationHeight = stationHeight;           // gaugeZero - station reference height
        this.maxWaterLevel = maxWaterLevel;           // Max predicted water level (12h)
        this.userLocationHeight = userLocationHeight; // User's location/ground height above sea level
        this.isHeightManuallyEntered = isHeightManuallyEntered; // true = userLocationHeight is ground height
        this.cameraHeightAtAnchor = null;             // Will be set when anchor is placed
        this.groundHeight = null;                     // Calculated ground elevation
    }

    /**
     * Called when AR session starts - required by AnchorManager
     * For RealFloodModel, this is a no-op as we don't have animation
     */
    start() {
        // RealFloodModel doesn't need start initialization
        // Water height is calculated based on real data, not animated
    }

    /**
     * Called when the anchor is set - captures the camera height at that moment
     * @param {number} cameraHeight - The camera height above the anchor point (ground)
     */
    setAnchor(cameraHeight) {
        this.cameraHeightAtAnchor = cameraHeight;
        
        // Calculate ground elevation based on whether height was manually entered or auto-detected
        if (this.isHeightManuallyEntered) {
            // When manually entered, userLocationHeight IS the ground height
            this.groundHeight = this.userLocationHeight;
        } else {
            // When auto-detected (GPS), userLocationHeight is device height
            // Ground is below the user's location by the camera height
            this.groundHeight = this.userLocationHeight - this.cameraHeightAtAnchor;
        }
    }

    /**
     * Updates and returns the current water plane height above ground
     * @returns {number} Water height above ground in meters
     */
    update() {
        if (this.cameraHeightAtAnchor === null || this.groundHeight === null) {
            return 0;
        }

        // Calculate water elevation above sea level
        // Station height (gaugeZero) is the reference point, water level is measured from there
        const waterElevation = this.stationHeight + this.maxWaterLevel;

        // Calculate water height above the user's ground
        const waterHeightAboveGround = waterElevation - this.groundHeight;

        // Convert to meters for the AR visualization
        return waterHeightAboveGround / 100;
    }

    /**
     * Get debug information for display
     * @returns {Object} Debug information
     */
    getDebugInfo() {
        return {
            stationHeight: this.stationHeight,
            maxWaterLevel: this.maxWaterLevel,
            userLocationHeight: this.userLocationHeight,
            isHeightManuallyEntered: this.isHeightManuallyEntered,
            cameraHeightAtAnchor: this.cameraHeightAtAnchor,
            groundHeight: this.groundHeight,
            waterElevation: this.stationHeight + this.maxWaterLevel,
            waterHeightAboveGround: this.cameraHeightAtAnchor !== null ? 
                (this.stationHeight + this.maxWaterLevel - this.groundHeight) / 100 : null
        };
    }
}
