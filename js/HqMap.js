import { HQ_SCENARIOS } from './HqFloodModel.js';

const AERIAL_URL = 'https://gdi.berlin.de/services/wms/dop_2025_fruehjahr';
const PILOT_CENTER = [52.5668, 13.3874];

export class HqMap {
    constructor({ sheet, container, handle, recenter, status }) {
        this.sheet = sheet;
        this.handle = handle;
        this.recenterButton = recenter;
        this.status = status;
        this.expanded = false;
        this.follow = true;
        this.position = null;
        this.flood = null;
        this.drag = null;
        this.ignoreHandleClick = false;
        this.listeners = new AbortController();
        const listenerOptions = { signal: this.listeners.signal };
        const L = window.L;

        this.map = L.map(container, {
            attributionControl: true,
            preferCanvas: true,
            zoomControl: false,
            zoomSnap: 0.5,
            minZoom: 12,
            maxZoom: 21
        }).setView(PILOT_CENTER, 16.5);
        this.map.attributionControl.setPrefix(false);
        const aerial = L.tileLayer.wms(AERIAL_URL, {
            layers: 'dop_2025',
            version: '1.1.1',
            format: 'image/jpeg',
            maxNativeZoom: 20,
            maxZoom: 21,
            attribution: '<a href="https://daten.berlin.de/datensaetze/digitale-farbige-orthophotos-2025-dop20rgbi-wms-6529de5a">Luftbild © Geoportal Berlin</a>'
        }).addTo(this.map);
        aerial.on('tileerror', this.onTileError, this);
        aerial.on('tileload', this.onTileLoad, this);

        this.uncertainty = L.circle(PILOT_CENTER, {
            radius: 0, color: '#1074d4', weight: 1, fillOpacity: 0.14, interactive: false
        });
        this.marker = L.circleMarker(PILOT_CENTER, {
            radius: 7, color: '#fff', weight: 2, fillColor: '#1074d4', fillOpacity: 1, interactive: false
        });
        this.anchorMarker = L.circleMarker(PILOT_CENTER, {
            radius: 10, color: '#fff', weight: 2, fillColor: '#182b42', fillOpacity: 0.82, interactive: false
        });
        this.map.on('dragstart', () => { this.follow = false; });

        handle.addEventListener('pointerdown', event => this.beginResize(event), listenerOptions);
        handle.addEventListener('pointermove', event => this.resize(event), listenerOptions);
        handle.addEventListener('pointerup', event => this.endResize(event), listenerOptions);
        handle.addEventListener('pointercancel', event => this.endResize(event), listenerOptions);
        handle.addEventListener('click', event => {
            if (!this.ignoreHandleClick || event.detail === 0) this.setExpanded(!this.expanded);
            this.ignoreHandleClick = false;
        }, listenerOptions);
        recenter.addEventListener('click', () => {
            this.follow = true;
            this.centerOnPosition();
        }, listenerOptions);
        this.observer = new ResizeObserver(() => {
            this.map.invalidateSize({ pan: this.follow, animate: false, debounceMoveend: true });
        });
        this.observer.observe(container);
        this.setExpanded(false);
        this.updateStatus();
    }

    beginResize(event) {
        if (!event.isPrimary || event.button !== 0) return;
        this.ignoreHandleClick = false;
        this.drag = { pointerId: event.pointerId, y: event.clientY, height: this.sheet.offsetHeight };
        this.handle.setPointerCapture(event.pointerId);
    }

    resize(event) {
        if (this.drag?.pointerId !== event.pointerId) return;
        const distance = this.drag.y - event.clientY;
        if (Math.abs(distance) < 6 && !this.ignoreHandleClick) return;
        this.ignoreHandleClick = true;
        const height = Math.max(100, Math.min(window.innerHeight * 0.65, this.drag.height + distance));
        this.sheet.style.setProperty('--hq-map-size', `${height}px`);
    }

    endResize(event) {
        if (this.drag?.pointerId !== event.pointerId) return;
        const distance = this.drag.y - event.clientY;
        this.drag = null;
        this.sheet.style.removeProperty('--hq-map-size');
        if (event.type !== 'pointercancel' && Math.abs(distance) > 24) this.setExpanded(distance > 0);
    }

    setExpanded(expanded) {
        this.expanded = expanded;
        this.sheet.classList.toggle('is-expanded', expanded);
        this.handle.setAttribute('aria-expanded', String(expanded));
        this.handle.setAttribute('aria-label', expanded ? 'Karte verkleinern' : 'Karte vergrößern');
        for (const handler of [this.map.dragging, this.map.touchZoom, this.map.doubleClickZoom, this.map.scrollWheelZoom, this.map.keyboard]) {
            if (expanded) handler.enable();
            else handler.disable();
        }
        if (!expanded) this.follow = true;
        if (this.follow) this.centerOnPosition();
    }

    centerOnPosition() {
        if (!this.position) return;
        this.map.panTo([this.position.latitude, this.position.longitude], { animate: false });
    }

    setPosition(position, message = '') {
        this.position = position;
        this.locationMessage = message;
        this.recenterButton.disabled = !position;
        if (position) {
            const coordinates = [position.latitude, position.longitude];
            const firstFix = !this.map.hasLayer(this.marker);
            if (Number.isFinite(position.accuracy)) {
                this.uncertainty.setLatLng(coordinates).setRadius(position.accuracy).addTo(this.map);
            } else {
                this.uncertainty.remove();
            }
            this.marker.setLatLng(coordinates).addTo(this.map).bringToFront();
            if (firstFix && this.follow) this.map.setView(coordinates, 18);
            else if (this.follow) this.centerOnPosition();
        } else {
            this.marker.remove();
            this.uncertainty.remove();
        }
        this.updateStatus();
    }

    setAnchor(position) {
        if (position) {
            this.anchorMarker.setLatLng([position.latitude, position.longitude]).addTo(this.map);
            this.marker.bringToFront();
        } else {
            this.anchorMarker.remove();
        }
    }

    setScenario(dataset, scenario) {
        this.flood?.remove();
        this.flood = null;
        if (!dataset) return;
        const color = HQ_SCENARIOS[scenario].color;
        this.flood = window.L.geoJSON(dataset.features.filter(feature => feature.properties.scenario === scenario), {
            interactive: false,
            style: { color, weight: 1, opacity: 0.95, fillColor: color, fillOpacity: 0.57 }
        }).addTo(this.map).bringToBack();
    }

    onTileError() {
        this.tileError = true;
        this.updateStatus();
    }

    onTileLoad() {
        if (!this.tileError) return;
        this.tileError = false;
        this.updateStatus();
    }

    updateStatus() {
        const message = this.locationMessage || (this.tileError ? 'Luftbild nicht verfügbar' : '');
        this.status.textContent = message;
        this.status.hidden = !message;
    }

    dispose() {
        this.listeners.abort();
        this.observer.disconnect();
        this.map.remove();
        this.recenterButton.disabled = true;
        this.sheet.classList.remove('is-expanded');
        this.sheet.style.removeProperty('--hq-map-size');
        this.handle.setAttribute('aria-expanded', 'false');
        this.handle.setAttribute('aria-label', 'Karte vergrößern');
    }
}
