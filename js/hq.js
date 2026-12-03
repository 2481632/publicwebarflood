import { AnchorManager, MIN_WATER_PLANE_SIZE_METERS, MAX_WATER_PLANE_SIZE_METERS } from './AnchorManager.js';
import { getWaterPlaneSizeMeters } from './waterPlaneSettings.js';
import { DebugState } from './DebugState.js';
import { DepthSensingManager } from './DepthSensingManager.js';
import { HitTestManager } from './HitTestManager.js';
import { UnderwaterEffectManager } from './UnderwaterEffectManager.js';
import { XRSessionManager } from './XRSessionManager.js';
import { DEFAULT_HQ_SCENARIO, HqFloodModel, HQ_SCENARIOS, PANKE_TEST_LOCATION } from './HqFloodModel.js';
import { HqMap } from './HqMap.js';

const GPS_OPTIONS = { enableHighAccuracy: true, maximumAge: 0, timeout: 15_000 };
const MAX_FIX_AGE_MS = 20_000;
const MIN_GROUND_UP = 0.9;
const WAITING_FOR_GPS = 'Standort wird ermittelt …';
const GROUND_HINT = 'Richte die Kamera auf den Boden und tippe, sobald die Zielmarke erscheint.';
const ACCURACY = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 });
const CLASS_DEPTH = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const ESTIMATE_DEPTH = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const byId = id => document.getElementById(id);

const root = byId('hq-xr');
const start = byId('hq-start');
const startTest = byId('hq-start-test');
const testBadge = byId('hq-test-badge');
const recenter = byId('hq-recenter');
const exit = byId('hq-exit');
const startStatus = byId('hq-start-status');
const help = byId('hq-help');
const info = byId('hq-info');
const reanchor = byId('hq-reanchor');
const retryData = byId('hq-retry-data');
const hint = byId('hq-hint');
const switches = root.querySelectorAll('button[data-scenario]');
const model = new HqFloodModel();
let datasetStatus = 'idle';
let active = null;

function showMessage(element, message) {
    element.textContent = message;
    element.hidden = !message;
}

function renderInfo() {
    const { status, estimate, minimum, maximum } = model.result;
    let notice = '';
    let depthClass = '–';
    switch (status) {
        case 'flooded':
            depthClass = `${minimum > 0 ? '> ' : ''}${CLASS_DEPTH.format(minimum)}–${CLASS_DEPTH.format(maximum)} m`;
            break;
        case 'dry':
            depthClass = notice = 'Keine Überflutung kartiert';
            break;
        case 'outside':
            depthClass = notice = 'Außerhalb des Pilotgebiets';
            break;
        case 'water':
            depthClass = notice = 'Gewässer ohne Tiefenklasse';
            break;
        case 'unavailable':
            depthClass = notice = datasetStatus === 'loading' ? 'HQ-Daten werden geladen …' : 'HQ-Daten nicht verfügbar';
            break;
        default:
            notice = active?.gpsMessage || GROUND_HINT;
    }

    byId('hq-estimate').textContent = status === 'flooded' ? `≈ ${ESTIMATE_DEPTH.format(estimate)} m` : '–';
    byId('hq-depth-class').textContent = depthClass;
    byId('hq-anchor-status').textContent = model.anchor ? 'Bodenpunkt gesetzt' : 'Noch nicht gesetzt';
    byId('hq-location-label').textContent = active?.testLocation ? 'Teststandort' : 'GPS am Anker';
    byId('hq-accuracy').textContent = active?.testLocation?.name
        ?? (model.anchor ? `± ${ACCURACY.format(model.anchor.accuracy)} m` : '–');
    reanchor.hidden = !model.anchor;
    retryData.hidden = datasetStatus !== 'error';
    // Keep instructions and errors available when the info panel is collapsed.
    showMessage(hint, !model.anchor || info.hidden ? notice : '');
}

function renderScenario() {
    for (const button of switches) {
        button.setAttribute('aria-pressed', String(button.dataset.scenario === model.scenario));
    }
    const { label, color } = HQ_SCENARIOS[model.scenario];
    byId('hq-map-scenario').textContent = label;
    byId('hq-map-swatch').style.background = color;
    active?.map?.setScenario(model.dataset, model.scenario);
    renderInfo();
}

async function loadDataset() {
    retryData.disabled = true;
    datasetStatus = 'loading';
    renderInfo();
    try {
        const response = await fetch(new URL('../data/panke-hq.geojson', import.meta.url));
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const dataset = await response.json();
        if (dataset.type !== 'FeatureCollection' || !dataset.pilot || !dataset.features?.length) {
            throw new Error('Unvollständiger Panke-Datensatz');
        }
        model.setDataset(dataset);
        datasetStatus = 'ready';
    } catch (error) {
        console.error('Panke-Datensatz konnte nicht geladen werden:', error);
        model.setDataset(null);
        datasetStatus = 'error';
    } finally {
        retryData.disabled = false;
        renderScenario();
    }
}

function gpsErrorMessage(error) {
    return error.code === 1 ? 'Standortzugriff im Browser erlauben' : 'GPS-Position gerade nicht verfügbar';
}

function acceptFix(session, position) {
    if (active !== session) return;
    const { latitude, longitude, accuracy } = position.coords;
    if (![latitude, longitude, accuracy, position.timestamp].every(Number.isFinite)) return;
    if (session.location && position.timestamp < session.location.timestamp) return;
    session.location = { latitude, longitude, accuracy, timestamp: position.timestamp };
    session.gpsMessage = '';
    session.map.setPosition(session.location);
    if (!model.anchor) renderInfo();
}

function showGpsError(session, message) {
    if (active !== session) return;
    session.location = null;
    session.gpsMessage = message;
    session.map.setPosition(null, message);
    if (!model.anchor) renderInfo();
}

function startLocationWatch(session) {
    if (!navigator.geolocation) {
        showGpsError(session, 'Dieses Gerät stellt keinen Standort bereit');
        return;
    }
    showGpsError(session, WAITING_FOR_GPS);
    session.watch = navigator.geolocation.watchPosition(
        position => acceptFix(session, position),
        error => showGpsError(session, gpsErrorMessage(error)),
        GPS_OPTIONS
    );
}

function requestFreshLocation(session) {
    if (!navigator.geolocation || session.refreshing) return;
    session.refreshing = true;
    const since = Date.now();
    showGpsError(session, WAITING_FOR_GPS);
    navigator.geolocation.getCurrentPosition(
        position => {
            session.refreshing = false;
            acceptFix(session, position);
        },
        error => {
            session.refreshing = false;
            if ((session.location?.timestamp ?? 0) < since) showGpsError(session, gpsErrorMessage(error));
        },
        GPS_OPTIONS
    );
}

function placeStaff(session) {
    if (active !== session || model.anchor) return;
    const pose = session.hitTest.getHitPose();
    if (!pose) return;
    const { x, z } = pose.transform.orientation;
    if (1 - 2 * (x * x + z * z) < MIN_GROUND_UP) {
        showMessage(hint, 'Wähle eine ebene Stelle auf dem Boden.');
        return;
    }
    const fix = session.location;
    if (!fix || (!session.testLocation && Date.now() - fix.timestamp > MAX_FIX_AGE_MS)) {
        requestFreshLocation(session);
        return;
    }
    model.setAnchor(fix);
    session.anchor.setAnchor(pose, session.xr.camera);
    session.map.setAnchor(fix);
    renderInfo();
}

function finish(session) {
    if (active !== session) return;
    active = null;
    if (session.watch !== undefined) navigator.geolocation.clearWatch(session.watch);
    session.map?.dispose();
    session.anchor?.dispose();
    session.underwater?.dispose();
    session.depth?.dispose();
    model.setAnchor(null);
    root.hidden = true;
    start.disabled = false;
    startTest.disabled = false;
    session.trigger.focus({ preventScroll: true });
}

function reportXrError(error) {
    const message = error?.name === 'NotAllowedError'
        ? 'Der AR-Start wurde abgelehnt. Prüfe die Kamerafreigabe deines Browsers.'
        : 'AR konnte nicht gestartet werden. Verwende ein WebXR-fähiges Android-Gerät mit AR-Unterstützung.';
    showMessage(startStatus, message);
}

async function startAr(trigger, testLocation = null) {
    if (active) return;
    showMessage(startStatus, '');
    const waterPlaneSizeMeters = getWaterPlaneSizeMeters();
    if (waterPlaneSizeMeters === null) {
        showMessage(startStatus, `Bitte eine Wasserflächengröße zwischen ${MIN_WATER_PLANE_SIZE_METERS} und ${MAX_WATER_PLANE_SIZE_METERS} Metern eingeben.`);
        return;
    }
    if (!navigator.xr) {
        reportXrError();
        return;
    }

    const session = {
        xr: new XRSessionManager(root),
        trigger,
        testLocation,
        location: testLocation,
        gpsMessage: testLocation ? '' : WAITING_FOR_GPS
    };
    active = session;
    start.disabled = true;
    startTest.disabled = true;
    exit.disabled = true;
    testBadge.hidden = !testLocation;
    recenter.setAttribute('aria-label', testLocation
        ? 'Auf Teststandort zentrieren'
        : 'Auf meinen Standort zentrieren');
    root.hidden = false;
    info.hidden = false;
    help.setAttribute('aria-expanded', 'true');
    model.setScenario(DEFAULT_HQ_SCENARIO);
    renderScenario();
    session.xr.onSessionEndCallback = () => finish(session);

    // Request WebXR directly in the button gesture, independently of data and GPS requests.
    const initializing = session.xr.initAR({ useNativeLayer: true, reportError: reportXrError });
    if (datasetStatus === 'idle' || datasetStatus === 'error') loadDataset();
    if (!await initializing) {
        finish(session);
        return;
    }
    if (active !== session) {
        await endAr(session);
        return;
    }
    exit.disabled = false;

    try {
        session.hitTest = new HitTestManager(session.xr);
        await session.hitTest.init();
        if (active !== session) return;
        if (!session.hitTest.hitTestSource) throw new Error('WebXR hit testing is unavailable');

        session.depth = new DepthSensingManager(session.xr, root);
        session.underwater = new UnderwaterEffectManager(session.xr.scene, session.xr.camera);
        session.anchor = new AnchorManager(session.xr.scene, session.hitTest, model, session.xr.camera,
            session.depth, waterPlaneSizeMeters, undefined, { useLevelingStaff: true });
        session.map = new HqMap({
            sheet: byId('hq-map-sheet'), container: byId('hq-map'), handle: byId('hq-map-handle'),
            recenter, status: byId('hq-map-status')
        });
        if (testLocation) session.map.setPosition(testLocation);
        else startLocationWatch(session);
        renderScenario();
        session.xr.session.addEventListener('select', () => placeStaff(session));
        session.xr.renderFrame(0, (frame, deltaTime, view) => {
            session.depth.update(frame, view);
            session.hitTest.update(frame);
            if (!view) return;
            session.anchor.update();
            session.underwater.update(DebugState.cameraHeight, DebugState.waterHeight,
                DebugState.anchorSet && model.update() !== null);
        });
    } catch (error) {
        console.error('HQ-AR konnte nicht initialisiert werden:', error);
        reportXrError(error);
        await endAr(session);
    }
}

async function endAr(session) {
    try {
        await session?.xr.session?.end();
    } catch (error) {
        console.error('Die AR-Sitzung konnte nicht beendet werden:', error);
    }
}

start.addEventListener('click', () => startAr(start));
startTest.addEventListener('click', () => startAr(startTest, PANKE_TEST_LOCATION));
start.disabled = false;
startTest.disabled = false;
const testLocationLink = byId('hq-test-location-link');
const { latitude, longitude } = PANKE_TEST_LOCATION;
testLocationLink.href = `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=19/${latitude}/${longitude}`;
testLocationLink.hidden = false;
exit.addEventListener('click', () => endAr(active));
root.addEventListener('beforexrselect', event => {
    if (event.target.closest?.('[data-xr-ui]')) event.preventDefault();
});
help.addEventListener('click', () => {
    info.hidden = !info.hidden;
    help.setAttribute('aria-expanded', String(!info.hidden));
    renderInfo();
});
retryData.addEventListener('click', loadDataset);
reanchor.addEventListener('click', () => {
    active.anchor.clearAnchor();
    active.map.setAnchor(null);
    model.setAnchor(null);
    renderInfo();
});
for (const button of switches) {
    button.addEventListener('click', () => {
        if (model.scenario === button.dataset.scenario) return;
        model.setScenario(button.dataset.scenario);
        renderScenario();
    });
}
