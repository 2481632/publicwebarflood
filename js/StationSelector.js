export class StationSelector {
    constructor() {
        this.userLocation = null;
        this.stations = [];
        this.selectedStation = null;
    }

    async getUserLocation() {
        return new Promise((resolve, reject) => {
            if (!navigator.geolocation) {
                reject(new Error('Geolocation not supported'));
                return;
            }

            navigator.geolocation.getCurrentPosition(
                (position) => {
                    this.userLocation = {
                        lat: position.coords.latitude,
                        lon: position.coords.longitude,
                        altitude: position.coords.altitude
                    };
                    resolve(this.userLocation);
                },
                (error) => {
                    reject(error);
                }
            );
        });
    }

    async fetchStations() {
        try {
            const response = await fetch('https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json');
            if (!response.ok) {
                throw new Error('Failed to fetch stations');
            }
            const data = await response.json();
            this.stations = data.filter(station => station.latitude && station.longitude);
            return this.stations;
        } catch (error) {
            console.error('Error fetching stations:', error);
            throw error;
        }
    }

    calculateDistance(lat1, lon1, lat2, lon2) {
        // Haversine formula for calculating distance between two coordinates
        const R = 6371; // Earth's radius in kilometers
        const dLat = this.toRad(lat2 - lat1);
        const dLon = this.toRad(lon2 - lon1);
        
        const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
                  Math.cos(this.toRad(lat1)) * Math.cos(this.toRad(lat2)) *
                  Math.sin(dLon / 2) * Math.sin(dLon / 2);
        
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        const distance = R * c;
        
        return distance;
    }

    toRad(degrees) {
        return degrees * (Math.PI / 180);
    }

    getClosestStations(count = 3) {
        if (!this.userLocation || this.stations.length === 0) {
            return [];
        }

        const stationsWithDistance = this.stations.map(station => ({
            ...station,
            distance: this.calculateDistance(
                this.userLocation.lat,
                this.userLocation.lon,
                station.latitude,
                station.longitude
            )
        }));

        stationsWithDistance.sort((a, b) => a.distance - b.distance);
        return stationsWithDistance.slice(0, count);
    }

    setSelectedStation(station) {
        this.selectedStation = station;
    }

    getSelectedStation() {
        return this.selectedStation;
    }

    async fetchWaterLevelData(stationUuid) {
        try {
            // Fetch measurements (includes both actual measurements and forecasts)
            const response = await fetch(
                `https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations/${stationUuid}/W/measurements.json?start=P1D`
            );
            
            if (!response.ok) {
                throw new Error('Failed to fetch water level data');
            }
            
            const data = await response.json();
            return data;
        } catch (error) {
            console.error('Error fetching water level data:', error);
            return null;
        }
    }

    parseWaterLevelData(measurements) {
        if (!measurements || measurements.length === 0) {
            return {
                currentLevel: null,
                maxPredicted12h: null
            };
        }

        const now = new Date();
        const next12Hours = new Date(now.getTime() + 12 * 60 * 60 * 1000);

        let currentLevel = null;
        let maxPredicted = null;

        measurements.forEach(measurement => {
            const timestamp = new Date(measurement.timestamp);

            // Find the most recent actual measurement or current forecast
            if (!currentLevel && measurement.value !== null) {
                currentLevel = measurement.value;
            }

            // Find max predicted value in next 12 hours
            if (timestamp <= next12Hours && measurement.value !== null) {
                if (maxPredicted === null || measurement.value > maxPredicted) {
                    maxPredicted = measurement.value;
                }
            }
        });

        return {
            currentLevel: currentLevel,
            maxPredicted12h: maxPredicted
        };
    }

    async fetchStationDetails(stationUuid) {
        try {
            const response = await fetch(
                `https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations/${stationUuid}.json?includeTimeseries=true`
            );
            
            if (!response.ok) {
                throw new Error('Failed to fetch station details');
            }
            
            const data = await response.json();
            return data;
        } catch (error) {
            console.error('Error fetching station details:', error);
            return null;
        }
    }

    extractGaugeZero(stationDetails) {
        if (!stationDetails || !stationDetails.timeseries) {
            return null;
        }

        // Find the water level timeseries (shortname: 'W')
        const waterTimeseries = stationDetails.timeseries.find(ts => ts.shortname === 'W');
        
        if (waterTimeseries && waterTimeseries.gaugeZero && waterTimeseries.gaugeZero.value !== undefined) {
            // gaugeZero is in meters, convert to cm for consistency
            return waterTimeseries.gaugeZero.value * 100;
        }

        return null;
    }

    async getWaterLevels(stationUuid) {
        // Fetch both measurements and station details in parallel
        const [measurements, stationDetails] = await Promise.all([
            this.fetchWaterLevelData(stationUuid),
            this.fetchStationDetails(stationUuid)
        ]);

        const waterLevels = this.parseWaterLevelData(measurements);
        const gaugeZero = this.extractGaugeZero(stationDetails);

        // Store gaugeZero on the station object for later retrieval
        const station = this.stations.find(s => s.uuid === stationUuid);
        if (station && gaugeZero !== null) {
            station.gaugeZero = gaugeZero;
        }

        return {
            ...waterLevels,
            gaugeZero: gaugeZero
        };
    }

    /**
     * Get the gaugeZero (station reference height) for a station
     * @param {string} stationUuid - The station UUID
     * @returns {number|null} The gaugeZero value in cm, or null if not found
     */
    getStationHeight(stationUuid) {
        const station = this.stations.find(s => s.uuid === stationUuid);
        if (station && station.gaugeZero !== undefined && station.gaugeZero !== null) {
            return station.gaugeZero;
        }
        return null;
    }

    /**
     * Get full measurement data for graph rendering
     * @param {string} stationUuid - The station UUID
     * @returns {Array|null} Full measurement array with timestamps and values, or null if not available
     */
    async getFullMeasurements(stationUuid) {
        // First check if we already have measurements cached on the station
        const station = this.stations.find(s => s.uuid === stationUuid);
        if (station && station.measurements && station.measurements.length > 0) {
            return station.measurements;
        }
        
        // Fetch fresh data from API
        const measurements = await this.fetchWaterLevelData(stationUuid);
        
        // Cache the measurements on the station for future access
        if (station && measurements) {
            station.measurements = measurements;
        }
        
        return measurements;
    }
}
