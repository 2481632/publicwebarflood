import {
    DEFAULT_WATER_PLANE_SIZE_METERS,
    MIN_WATER_PLANE_SIZE_METERS,
    MAX_WATER_PLANE_SIZE_METERS
} from './AnchorManager.js';

export function getWaterPlaneSizeMeters(input = document.getElementById('waterPlaneSizeInput')) {
    const value = Number(input?.value ?? DEFAULT_WATER_PLANE_SIZE_METERS);
    return Number.isFinite(value)
        && value >= MIN_WATER_PLANE_SIZE_METERS
        && value <= MAX_WATER_PLANE_SIZE_METERS ? value : null;
}