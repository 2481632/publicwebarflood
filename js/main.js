import { XRSessionManager } from './XRSessionManager.js';
import { HitTestManager } from './HitTestManager.js';
import {
    AnchorManager,
    DEFAULT_WATER_PLANE_SIZE_METERS,
    MIN_WATER_PLANE_SIZE_METERS,
    MAX_WATER_PLANE_SIZE_METERS,
    DEFAULT_CONTOUR_SMOOTHING,
    MIN_CONTOUR_SMOOTHING,
    MAX_CONTOUR_SMOOTHING
} from './AnchorManager.js';
import { HUDManager } from './HUDManager.js';
import { DummyFloodModel } from './DummyFloodModel.js';
import { RealFloodModel } from './RealFloodModel.js';
import { DebugState } from './DebugState.js';
import { StationSelector } from './StationSelector.js';
import { DepthSensingManager } from './DepthSensingManager.js';
import { UnderwaterEffectManager } from './UnderwaterEffectManager.js';

let xrSessionManager;
let hitTestManager;
let anchorManager;
let hudManager;
let depthSensingManager;
let underwaterEffectManager;
let floodModel;
let lastTime = 0;
let fpsCounter = 0;
let stationSelector;
let selectedStation = null;
let detectedAltitude = null;
let isHeightManuallyEntered = false;

function getWaterPlaneSizeMeters() {
    const input = document.getElementById('waterPlaneSizeInput');
    const value = Number(input?.value ?? DEFAULT_WATER_PLANE_SIZE_METERS);

    if (!Number.isFinite(value)
        || value < MIN_WATER_PLANE_SIZE_METERS
        || value > MAX_WATER_PLANE_SIZE_METERS) {
        return null;
    }

    return value;
}

function getContourSmoothing() {
    const input = document.getElementById('contourSmoothingInput');
    const value = Number(input?.value ?? DEFAULT_CONTOUR_SMOOTHING);

    if (!Number.isFinite(value)
        || value < MIN_CONTOUR_SMOOTHING
        || value > MAX_CONTOUR_SMOOTHING) {
        return null;
    }

    return value;
}

function validateRealModeData() {
    if (DebugState.dummyMode) {
        return null;
    }

    if (!selectedStation) {
        return { valid: false, message: 'No station selected. Please select a water level station.' };
    }

    const stationHeight = stationSelector.getStationHeight(selectedStation.uuid);
    if (stationHeight === null) {
        return { valid: false, message: `Station "${selectedStation.longname || selectedStation.shortname}" has no height data (gaugeZero). Please select a different station or enable Demo Mode.` };
    }

    if (selectedStation.maxPredicted12h === null || selectedStation.maxPredicted12h === undefined) {
        return { valid: false, message: `No 12-hour water level forecast available for "${selectedStation.longname || selectedStation.shortname}". Please select a different station or enable Demo Mode.` };
    }

    const locationHeightInput = document.getElementById('locationHeightInput');
    const userLocationHeight = locationHeightInput ? parseFloat(locationHeightInput.value) : null;
    if (userLocationHeight === null || isNaN(userLocationHeight)) {
        return { valid: false, message: 'Please enter your location height in the Advanced Settings, or enable Demo Mode to use simulated data.' };
    }

    return null;
}

function getUserLocationHeightCm() {
    const locationHeightInput = document.getElementById('locationHeightInput');
    if (locationHeightInput) {
        const value = parseFloat(locationHeightInput.value);
        if (!isNaN(value)) {
            return value * 100;
        }
    }
    return null;
}

function showARHint() {
    const hint = document.getElementById('ar-hint');
    if (hint) {
        hint.classList.add('show');
    }
}

function hideARHint() {
    const hint = document.getElementById('ar-hint');
    if (hint) {
        hint.classList.remove('show');
    }
}

function showStationInfo() {
    const info = document.getElementById('station-info');
    if (info) {
        info.classList.add('show');
    }
}

function hideStationInfo() {
    const info = document.getElementById('station-info');
    if (info) {
        info.classList.remove('show');
    }
}

function updateStationInfo() {
    if (!selectedStation) return;

    const nameEl = document.getElementById('info-station-name');
    const currentEl = document.getElementById('info-current-level');
    const forecastEl = document.getElementById('info-max-forecast');
    const arHeightEl = document.getElementById('info-ar-height');

    if (nameEl) {
        nameEl.textContent = selectedStation.longname || selectedStation.shortname || 'Unknown Station';
    }

    if (currentEl) {
        const currentLevel = selectedStation.currentLevel;
        currentEl.textContent = currentLevel !== null ? `${currentLevel.toFixed(0)} cm` : 'N/A';
    }

    if (forecastEl) {
        const maxPredicted = selectedStation.maxPredicted12h;
        forecastEl.textContent = maxPredicted !== null ? `${maxPredicted.toFixed(0)} cm` : 'N/A';
    }

    if (arHeightEl && floodModel) {
        const waterHeight = floodModel.update();
        arHeightEl.textContent = waterHeight !== null ? `${waterHeight.toFixed(2)} m` : '-- m';
    }
}

/**
 * Render water level graph on canvas
 * @param {string} canvasId - The canvas element ID
 * @param {Array} measurements - Array of measurement objects with timestamp and value
 * @param {number} maxPredicted - Maximum predicted water level for 12h forecast
 */
function renderWaterLevelGraph(canvasId, measurements, maxPredicted = null) {
    const canvas = document.getElementById(canvasId);
    if (!canvas) return;
    
    const ctx = canvas.getContext('2d');
    const width = canvas.width;
    const height = canvas.height;
    
    // Parse measurement data
    const dataPoints = measurements
        .map(m => ({
            time: new Date(m.timestamp),
            value: m.value
        }))
        .filter(p => p.value !== null && !isNaN(p.value))
        .sort((a, b) => a.time.getTime() - b.time.getTime());
    
    if (dataPoints.length === 0) {
        // Draw empty state
        ctx.fillStyle = 'rgba(0, 0, 0, 0.9)';
        ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = '#888';
        ctx.font = '12px Courier New';
        ctx.textAlign = 'center';
        ctx.fillText('No data available', width / 2, height / 2);
        return;
    }
    
    // Time range: 36 hours (24h past + 12h forecast)
    const now = new Date();
    const minTime = new Date(now.getTime() - 24 * 60 * 60 * 1000); // 24 hours ago
    const forecastTime = new Date(now.getTime() + 12 * 60 * 60 * 1000); // 12 hours ahead
    const timeRange = 36 * 60 * 60 * 1000; // 36 hours total
    
    // Calculate value range
    const values = dataPoints.map(d => d.value);
    let minValue = Math.min(...values);
    let maxValue = Math.max(...values);
    
    // Include max predicted value in range if available
    if (maxPredicted !== null && maxPredicted > maxValue) {
        maxValue = maxPredicted;
    }
    
    // Add some padding to value range
    const valuePadding = (maxValue - minValue) * 0.1 || 10;
    minValue = minValue - valuePadding;
    maxValue = maxValue + valuePadding;
    const valueRange = maxValue - minValue;
    
    // Clear canvas
    ctx.fillStyle = 'rgba(0, 0, 0, 0.95)';
    ctx.fillRect(0, 0, width, height);
    
    // Padding
    const padding = { left: 35, right: 10, top: 15, bottom: 25 };
    const graphWidth = width - padding.left - padding.right;
    const graphHeight = height - padding.top - padding.bottom;
    
    // Draw grid lines (horizontal)
    ctx.strokeStyle = 'rgba(0, 255, 255, 0.15)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
        const y = padding.top + (i / 4) * graphHeight;
        ctx.beginPath();
        ctx.moveTo(padding.left, y);
        ctx.lineTo(width - padding.right, y);
        ctx.stroke();
        
        // Y-axis labels
        const value = maxValue - (i / 4) * valueRange;
        ctx.fillStyle = 'rgba(0, 255, 255, 0.6)';
        ctx.font = '9px Courier New';
        ctx.textAlign = 'right';
        ctx.fillText(`${value.toFixed(0)}`, padding.left - 5, y + 3);
    }
    
    // Draw time labels (bottom)
    ctx.fillStyle = 'rgba(0, 255, 255, 0.6)';
    ctx.textAlign = 'center';
    const hours = [-24, -18, -12, -6, 0, 6, 12];
    hours.forEach(h => {
        const time = new Date(now.getTime() + h * 60 * 60 * 1000);
        const x = padding.left + ((time.getTime() - minTime.getTime()) / timeRange) * graphWidth;
        if (x >= padding.left && x <= width - padding.right) {
            ctx.fillText(`${h >= 0 ? '+' : ''}${h}h`, x, height - 8);
        }
    });
    
    // Draw vertical line at current time (transition from history to forecast)
    const currentX = padding.left + ((now.getTime() - minTime.getTime()) / timeRange) * graphWidth;
    ctx.strokeStyle = 'rgba(255, 0, 255, 0.5)';
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    ctx.moveTo(currentX, padding.top);
    ctx.lineTo(currentX, height - padding.bottom);
    ctx.stroke();
    ctx.setLineDash([]);
    
    // Label for current time
    ctx.fillStyle = 'rgba(255, 0, 255, 0.8)';
    ctx.font = '9px Courier New';
    ctx.fillText('NOW', currentX, padding.top - 2);
    
    // Draw Y-axis line
    ctx.strokeStyle = 'rgba(0, 255, 255, 0.3)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padding.left, padding.top);
    ctx.lineTo(padding.left, height - padding.bottom);
    ctx.stroke();
    
    // Draw X-axis line
    ctx.beginPath();
    ctx.moveTo(padding.left, height - padding.bottom);
    ctx.lineTo(width - padding.right, height - padding.bottom);
    ctx.stroke();
    
    // Draw historical data (green line)
    ctx.beginPath();
    ctx.strokeStyle = '#00ff00';
    ctx.lineWidth = 2;
    ctx.shadowColor = '#00ff00';
    ctx.shadowBlur = 8;
    
    let historicalPoints = 0;
    dataPoints.forEach((point, index) => {
        const x = padding.left + ((point.time.getTime() - minTime.getTime()) / timeRange) * graphWidth;
        const y = padding.top + graphHeight - ((point.value - minValue) / valueRange) * graphHeight;
        
        if (point.time <= now) {
            if (historicalPoints === 0) {
                ctx.moveTo(x, y);
            } else {
                ctx.lineTo(x, y);
            }
            historicalPoints++;
        }
    });
    ctx.stroke();
    
    // Draw forecast line (cyan, dashed)
    const lastHistorical = dataPoints.filter(p => p.time <= now).pop();
    if (lastHistorical || maxPredicted !== null) {
        ctx.beginPath();
        ctx.strokeStyle = '#00ffff';
        ctx.lineWidth = 2;
        ctx.shadowColor = '#00ffff';
        ctx.shadowBlur = 8;
        ctx.setLineDash([4, 4]);
        
        const startX = padding.left + ((now.getTime() - minTime.getTime()) / timeRange) * graphWidth;
        const startY = padding.top + graphHeight - ((lastHistorical ? lastHistorical.value : minValue) - minValue) / valueRange * graphHeight;
        ctx.moveTo(startX, startY);
        
        // Project to max predicted value over 12 hours
        if (maxPredicted !== null) {
            const endX = padding.left + ((forecastTime.getTime() - minTime.getTime()) / timeRange) * graphWidth;
            const endY = padding.top + graphHeight - ((maxPredicted - minValue) / valueRange) * graphHeight;
            ctx.lineTo(endX, endY);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.shadowBlur = 0;
        
        // Draw max predicted point
        if (maxPredicted !== null) {
            const endX = padding.left + ((forecastTime.getTime() - minTime.getTime()) / timeRange) * graphWidth;
            const endY = padding.top + graphHeight - ((maxPredicted - minValue) / valueRange) * graphHeight;
            
            ctx.beginPath();
            ctx.arc(endX, endY, 5, 0, Math.PI * 2);
            ctx.fillStyle = '#00ffff';
            ctx.shadowColor = '#00ffff';
            ctx.shadowBlur = 12;
            ctx.fill();
            ctx.shadowBlur = 0;
            
            // Label for max prediction
            ctx.fillStyle = 'rgba(0, 255, 255, 0.9)';
            ctx.font = '9px Courier New';
            ctx.textAlign = 'left';
            ctx.fillText(`Max: ${maxPredicted.toFixed(0)}`, endX + 8, endY + 3);
        }
    }
    
    // Draw current value dot
    const currentPoint = dataPoints.filter(p => p.time <= now).pop();
    if (currentPoint) {
        const currentX = padding.left + ((currentPoint.time.getTime() - minTime.getTime()) / timeRange) * graphWidth;
        const currentY = padding.top + graphHeight - ((currentPoint.value - minValue) / valueRange) * graphHeight;
        
        ctx.beginPath();
        ctx.arc(currentX, currentY, 4, 0, Math.PI * 2);
        ctx.fillStyle = '#00ff00';
        ctx.shadowColor = '#00ff00';
        ctx.shadowBlur = 12;
        ctx.fill();
        ctx.shadowBlur = 0;
    }
    
    // Draw legend
    ctx.font = '9px Courier New';
    ctx.textAlign = 'left';
    
    // Historical legend
    ctx.fillStyle = '#00ff00';
    ctx.fillText('● Messung', padding.left + 5, 12);
    
    // Forecast legend
    ctx.fillStyle = '#00ffff';
    ctx.fillText('--- Vorhersage', padding.left + 65, 12);
}


/**
 * Initialize graph toggle button functionality
 */
function initGraphToggle() {
    const toggleBtn = document.getElementById('graph-toggle');
    const infoContent = document.getElementById('info-content');
    const graphContent = document.getElementById('graph-content');
    
    if (!toggleBtn || !infoContent || !graphContent) return;
    
    toggleBtn.addEventListener('click', async () => {
        const isGraphVisible = !graphContent.classList.contains('hidden');
        
        if (isGraphVisible) {
            // Switch back to info view
            graphContent.classList.add('hidden');
            infoContent.classList.remove('hidden');
            toggleBtn.classList.remove('active');
        } else {
            // Switch to graph view
            // Fetch measurements if not already available
            if (selectedStation && !selectedStation.measurements) {
                try {
                    selectedStation.measurements = await stationSelector.getFullMeasurements(selectedStation.uuid);
                } catch (error) {
                    console.error('Error fetching measurements:', error);
                }
            }
            
            infoContent.classList.add('hidden');
            graphContent.classList.remove('hidden');
            toggleBtn.classList.add('active');
            
            // Render graph
            if (selectedStation && selectedStation.measurements) {
                renderWaterLevelGraph('water-level-graph', selectedStation.measurements, selectedStation.maxPredicted12h);
            } else {
                // Draw empty state
                const canvas = document.getElementById('water-level-graph');
                if (canvas) {
                    const ctx = canvas.getContext('2d');
                    ctx.fillStyle = 'rgba(0, 0, 0, 0.95)';
                    ctx.fillRect(0, 0, canvas.width, canvas.height);
                    ctx.fillStyle = '#888';
                    ctx.font = '12px Courier New';
                    ctx.textAlign = 'center';
                    ctx.fillText('Loading data...', canvas.width / 2, canvas.height / 2);
                }
            }
        }
    });
}

function onAREnded() {
    console.log('AR session ended');

    if (depthSensingManager) {
        depthSensingManager.dispose();
    }
    if (underwaterEffectManager) {
        underwaterEffectManager.dispose();
    }

    hideARHint();
    hideStationInfo();

    const startARButton = document.getElementById('startAR');
    if (startARButton) {
        startARButton.style.display = 'inline-block';
        startARButton.textContent = 'Re-enter AR';
    }

    const container = document.getElementById('container');
    if (container) {
        container.style.display = 'none';
    }

    xrSessionManager = null;
    hitTestManager = null;
    anchorManager = null;
    hudManager = null;
    depthSensingManager = null;
    underwaterEffectManager = null;
    floodModel = null;
}

window.addEventListener('DOMContentLoaded', () => {
    const underwaterEffectToggle = document.getElementById('underwaterEffectToggle');
    if (underwaterEffectToggle) {
        underwaterEffectToggle.addEventListener('change', () => {
            underwaterEffectManager?.setEnabled(underwaterEffectToggle.checked);
        });
    }

    const arSection = document.getElementById('arSection');
    const demoModeToggle = document.getElementById('demoModeToggle');
    if (demoModeToggle) {
        DebugState.dummyMode = demoModeToggle.checked;
        if (DebugState.dummyMode) arSection.style.display = 'block';

        demoModeToggle.addEventListener('change', () => {
            DebugState.dummyMode = demoModeToggle.checked;
            arSection.style.display = DebugState.dummyMode || selectedStation ? 'block' : 'none';
        });
    }

    stationSelector = new StationSelector();
    const loadButton = document.getElementById('loadStations');
    loadButton.disabled = false;
    loadButton.addEventListener('click', () => loadNearbyStations(loadButton));
    navigator.permissions?.query({ name: 'geolocation' })
        .then(({ state }) => {
            if (state === 'granted') loadNearbyStations(loadButton);
        })
        .catch(() => {});

    const resetHeightBtn = document.getElementById('resetHeightBtn');
    const locationHeightInput = document.getElementById('locationHeightInput');
    resetHeightBtn.disabled = true;
    resetHeightBtn.addEventListener('click', () => {
        locationHeightInput.value = detectedAltitude.toFixed(1);
        isHeightManuallyEntered = false;
    });
    locationHeightInput.addEventListener('input', () => {
        isHeightManuallyEntered = true;
    });
});

// A fresh location prompt belongs to the station flow. HQ also supports a fixed test point.
async function loadNearbyStations(loadButton) {
    if (loadButton.disabled || loadButton.hidden) return;
    loadButton.disabled = true;
    const stationList = document.getElementById('stationList');

    try {
        stationList.innerHTML = '<div class="loading show">Getting your location...</div>';
        const location = await stationSelector.getUserLocation();

        document.getElementById('locationInfo').style.display = 'block';
        document.getElementById('userCoords').textContent =
            `${location.lat.toFixed(4)}°, ${location.lon.toFixed(4)}°`;

        if (Number.isFinite(location.altitude)) {
            detectedAltitude = location.altitude;
            document.getElementById('resetHeightBtn').disabled = false;
            if (!isHeightManuallyEntered) {
                document.getElementById('locationHeightInput').value = detectedAltitude.toFixed(1);
            }
        }

        stationList.innerHTML = '<div class="loading show">Fetching water level stations...</div>';
        await stationSelector.fetchStations();

        const closestStations = stationSelector.getClosestStations(3);

        if (closestStations.length === 0) {
            stationList.innerHTML = '<p style="color: var(--neon-red);">No stations found nearby.</p>';
            return;
        }

        stationList.innerHTML = '';

        const stationsWithWaterLevels = await Promise.all(
            closestStations.map(async (station) => {
                const waterLevels = await stationSelector.getWaterLevels(station.uuid);
                const measurements = await stationSelector.getFullMeasurements(station.uuid);
                return {
                    ...station,
                    ...waterLevels,
                    measurements: measurements || []
                };
            })
        );

        stationsWithWaterLevels.forEach((station, index) => {
            const stationItem = document.createElement('div');
            stationItem.className = 'station-item';

            const closestLabel = index === 0 ? '<span class="closest-label">CLOSEST</span>' : '';

            const currentLevelText = station.currentLevel !== null
                ? `${station.currentLevel.toFixed(0)} cm`
                : 'N/A';
            const maxPredictedText = station.maxPredicted12h !== null
                ? `${station.maxPredicted12h.toFixed(0)} cm`
                : 'N/A';

            const stationHeight = stationSelector.getStationHeight(station.uuid);
            const stationHeightText = stationHeight !== null
                ? `${stationHeight.toFixed(0)} cm`
                : 'N/A';

            stationItem.innerHTML = `
                ${closestLabel}
                <h4>${station.longname || station.shortname}</h4>
                <div class="station-distance">📍 Distance: ${station.distance.toFixed(2)} km</div>
                <div class="station-info">
                    Water: ${station.water ? station.water.longname : 'N/A'} |
                    Location: ${station.km ? station.km.toFixed(1) : 'N/A'} km
                </div>
                <div class="water-level-info">
                    <div class="water-level-row">
                        <span class="water-level-label">💧 Current Level:</span>
                        <span class="water-level-value">${currentLevelText}</span>
                    </div>
                    <div class="water-level-row">
                        <span class="water-level-label">📈 Max 12h Forecast:</span>
                        <span class="water-level-value">${maxPredictedText}</span>
                    </div>
                    <div class="water-level-row">
                        <span class="water-level-label">📊 Station Height (gaugeZero):</span>
                        <span class="water-level-value">${stationHeightText}</span>
                    </div>
                </div>
            `;

            stationItem.addEventListener('click', () => {
                document.querySelectorAll('.station-item').forEach(item => {
                    item.style.borderColor = 'var(--neon-blue)';
                    item.style.background = 'rgba(0, 255, 255, 0.1)';
                });

                stationItem.style.borderColor = 'var(--neon-green)';
                stationItem.style.background = 'rgba(0, 255, 0, 0.2)';

                selectedStation = station;
                stationSelector.setSelectedStation(station);

                document.getElementById('arSection').style.display = 'block';
                document.getElementById('arSection').scrollIntoView({ behavior: 'smooth' });
            });

            stationList.appendChild(stationItem);
        });

        if (stationsWithWaterLevels.length > 0) {
            const firstStationItem = stationList.querySelector('.station-item');
            firstStationItem.style.borderColor = 'var(--neon-green)';
            firstStationItem.style.background = 'rgba(0, 255, 0, 0.2)';
            selectedStation = stationsWithWaterLevels[0];
            stationSelector.setSelectedStation(stationsWithWaterLevels[0]);
            loadButton.hidden = true;

            document.getElementById('arSection').style.display = 'block';
        }

    } catch (error) {
        console.error('Error loading stations:', error);
        const warning = document.createElement('p');
        warning.className = 'warning';
        warning.textContent = 'Could not load nearby stations. Try again or enable Demo Mode.';
        stationList.replaceChildren(warning);
    } finally {
        loadButton.disabled = false;
    }
}

document.getElementById('startAR').addEventListener('click', async (event) => {
    console.log('Starting AR... Demo mode:', DebugState.dummyMode, 'Manual height:', isHeightManuallyEntered);

    const waterPlaneSizeMeters = getWaterPlaneSizeMeters();
    if (waterPlaneSizeMeters === null) {
        event.stopImmediatePropagation();
        alert(`Please enter a water plane size between ${MIN_WATER_PLANE_SIZE_METERS} and ${MAX_WATER_PLANE_SIZE_METERS} meters.`);
        document.getElementById('waterPlaneSizeInput')?.focus();
        return;
    }

    const contourSmoothing = getContourSmoothing();
    if (contourSmoothing === null) {
        event.stopImmediatePropagation();
        alert(`Please enter a contour smoothing factor between ${MIN_CONTOUR_SMOOTHING} and ${MAX_CONTOUR_SMOOTHING}.`);
        document.getElementById('contourSmoothingInput')?.focus();
        return;
    }

    const validationError = validateRealModeData();
    if (validationError) {
        event.stopImmediatePropagation();
        alert(validationError.message);
        return;
    }

    const container = document.getElementById('container');
    xrSessionManager = new XRSessionManager(container);

    xrSessionManager.onSessionEndCallback = onAREnded;

    if (await xrSessionManager.initAR()) {
        hitTestManager = new HitTestManager(xrSessionManager);
        await hitTestManager.init();

        if (DebugState.dummyMode) {
            console.log('Using DummyFloodModel');
            floodModel = new DummyFloodModel();
        } else {
            const stationHeight = stationSelector.getStationHeight(selectedStation.uuid);
            const userLocationHeight = getUserLocationHeightCm();
            console.log('Using RealFloodModel:', {
                stationHeight,
                maxPredicted12h: selectedStation.maxPredicted12h,
                userLocationHeight,
                isHeightManuallyEntered
            });
            floodModel = new RealFloodModel(
                stationHeight,
                selectedStation.maxPredicted12h,
                userLocationHeight,
                isHeightManuallyEntered
            );
        }

        depthSensingManager = new DepthSensingManager(xrSessionManager, container);
        underwaterEffectManager = new UnderwaterEffectManager(
            xrSessionManager.scene,
            xrSessionManager.camera
        );
        const underwaterEffectToggle = document.getElementById('underwaterEffectToggle');
        underwaterEffectManager.setEnabled(underwaterEffectToggle?.checked ?? true);
        anchorManager = new AnchorManager(
            xrSessionManager.scene,
            hitTestManager,
            floodModel,
            xrSessionManager.camera,
            depthSensingManager,
            waterPlaneSizeMeters,
            contourSmoothing
        );
        hudManager = new HUDManager(xrSessionManager.scene, xrSessionManager.camera);
        
        // Handle back button to exit AR
        const arBackBtn = document.getElementById('ar-back-btn');
        if (arBackBtn) {
            arBackBtn.addEventListener('click', () => {
                if (xrSessionManager && xrSessionManager.session) {
                    xrSessionManager.session.end();
                }
            });
        }
        
        // Check HUD toggle setting
        const hudToggle = document.getElementById('hudToggle');
        const hudEnabled = hudToggle ? hudToggle.checked : true;
        
        if (hudEnabled) {
            hudManager.show();
        } else {
            hudManager.hide();
        }

        // The processed depth image is a diagnostic tool and is independent from the
        // HUD. Occlusion remains active even while this preview is hidden.
        const depthMapToggle = document.getElementById('depthMapToggle');
        depthSensingManager.setDebugVisible(depthMapToggle?.checked ?? false);
        
        // Update HUD visibility if user toggles it during AR session
        if (hudToggle) {
            hudToggle.addEventListener('change', () => {
                if (hudManager) {
                    if (hudToggle.checked) {
                        hudManager.show();
                    } else {
                        hudManager.hide();
                    }
                }
            });
        }

        if (depthMapToggle) {
            depthMapToggle.addEventListener('change', () => {
                if (depthSensingManager) {
                    depthSensingManager.setDebugVisible(depthMapToggle.checked);
                }
            });
        }

        showARHint();

        xrSessionManager.session.addEventListener('select', (event) => {
            if (!DebugState.anchorSet && hitTestManager.getHitPose()) {
                anchorManager.setAnchor(hitTestManager.getHitPose(), xrSessionManager.camera);

                hideARHint();
                updateStationInfo();
                showStationInfo();
                
                // Initialize graph toggle button
                initGraphToggle();

                if (!DebugState.dummyMode && DebugState.cameraHeight != null) {
                    const cameraHeightCm = DebugState.cameraHeight * 100;
                    console.log('Setting anchor with camera height:', DebugState.cameraHeight, 'm =', cameraHeightCm, 'cm');
                    floodModel.setAnchor(cameraHeightCm);
                    console.log('Water height above ground:', floodModel.update(), 'm');
                }
            }
        });

        xrSessionManager.renderFrame(0, (frame, deltaTime, view) => {
            depthSensingManager.update(frame, view);
            hitTestManager.update(frame);
            anchorManager.update();
            underwaterEffectManager.update(
                DebugState.cameraHeight,
                DebugState.waterHeight,
                DebugState.anchorSet
            );
            hudManager.update();

            // Update the water height display in the station-info panel
            if (DebugState.anchorSet && floodModel) {
                const arHeightEl = document.getElementById('info-ar-height');
                if (arHeightEl) {
                    const waterHeight = floodModel.update();
                    arHeightEl.textContent = waterHeight !== null ? `${waterHeight.toFixed(2)} m` : '-- m';
                }
            }

            const now = performance.now();
            fpsCounter++;
            if (now - lastTime > 1000) {
                DebugState.fps = Math.round((fpsCounter * 1000) / (now - lastTime));
                fpsCounter = 0;
                lastTime = now;
            }
        });

        document.getElementById('startAR').style.display = 'none';
        document.getElementById('container').style.display = 'block';
    }
}, { capture: true });
