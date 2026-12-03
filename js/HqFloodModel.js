export const DEFAULT_HQ_SCENARIO = 'hq100';

// Public park path west of the Schönholzer Brücke (OpenStreetMap way 24324658).
export const PANKE_TEST_LOCATION = Object.freeze({
    latitude: 52.5705222,
    longitude: 13.39769168,
    name: 'Bürgerpark Pankow'
});

export const HQ_SCENARIOS = {
    frequent: { label: 'HQhäufig', color: '#47ba9f' },
    hq100: { label: 'HQ100', color: '#2daacf' },
    rare: { label: 'HQselten', color: '#e9a23d' }
};

// GeoJSON positions are [longitude, latitude]. Return 0 outside, 1 inside,
// and 2 on a segment so an island boundary still belongs to the polygon.
function locateInRing([x, y], ring) {
    let inside = false;
    for (let i = 1; i < ring.length; i++) {
        const [ax, ay] = ring[i - 1];
        const [bx, by] = ring[i];
        const cross = (x - ax) * (by - ay) - (y - ay) * (bx - ax);
        if (Math.abs(cross) <= 1e-14
            && x >= Math.min(ax, bx) && x <= Math.max(ax, bx)
            && y >= Math.min(ay, by) && y <= Math.max(ay, by)) {
            return 2;
        }
        if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) {
            inside = !inside;
        }
    }
    return Number(inside);
}

function contains(geometry, position) {
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    return polygons.some(([outline, ...holes]) =>
        locateInRing(position, outline) !== 0
        && holes.every(hole => locateInRing(position, hole) !== 1)
    );
}

export class HqFloodModel {
    constructor() {
        this.scenario = DEFAULT_HQ_SCENARIO;
        this.dataset = null;
        this.anchor = null;
        this.result = { status: 'unplaced' };
    }

    setDataset(dataset) {
        this.dataset = dataset;
        this.refresh();
    }

    setAnchor(position) {
        this.anchor = position ? { ...position } : null;
        this.refresh();
    }

    setScenario(scenario) {
        this.scenario = scenario;
        this.refresh();
    }

    refresh() {
        if (!this.anchor) {
            this.result = { status: 'unplaced' };
            return;
        }
        if (!this.dataset) {
            this.result = { status: 'unavailable' };
            return;
        }

        const position = [this.anchor.longitude, this.anchor.latitude];
        if (!contains(this.dataset.pilot, position)) {
            this.result = { status: 'outside' };
            return;
        }

        // The deeper class wins when the point lies on a shared class boundary.
        let depth;
        for (const { properties, geometry } of this.dataset.features) {
            if (properties.scenario === this.scenario
                && (!depth || properties.maximum > depth.maximum)
                && contains(geometry, position)) {
                depth = properties;
            }
        }
        if (depth) {
            const { minimum, maximum } = depth;
            this.result = { status: 'flooded', minimum, maximum, estimate: (minimum + maximum) / 2 };
            return;
        }

        const inWater = this.dataset.features.some(({ properties, geometry }) =>
            properties.scenario === 'water' && contains(geometry, position)
        );
        this.result = { status: inWater ? 'water' : 'dry' };
    }

    start() {}

    update() {
        return this.result.estimate ?? null;
    }
}
