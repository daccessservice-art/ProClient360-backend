const https = require('https');
const EngineerLocation = require('../models/engineerLocationModel');
const ServiceAction = require('../models/serviceActionModel');

// Location of the engineer at the moment he submits the work form.
// Nothing in this file may ever block or fail the work submit.

const TRACKING_MAX_AGE_MS = 10 * 60 * 1000; // use a live tracking point only if it is < 10 min old
const ADDRESS_TIMEOUT_MS = 8000;

// null / "" must not become 0
const toNumber = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));

const isValidLatLng = (lat, lng) =>
    Number.isFinite(lat) && Number.isFinite(lng) &&
    lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 &&
    !(lat === 0 && lng === 0);

// 1) location sent by the mobile form   2) else last live tracking point   3) else null
const resolveSubmitLocation = async (bodyLocation, employeeId) => {
    try {
        const lat = toNumber(bodyLocation?.lat);
        const lng = toNumber(bodyLocation?.lng);

        if (isValidLatLng(lat, lng)) {
            const accuracy = toNumber(bodyLocation.accuracy);
            const captured = bodyLocation.capturedAt ? new Date(bodyLocation.capturedAt) : new Date();
            const validTime = !isNaN(captured.getTime()) && captured.getTime() <= Date.now();
            return {
                lat,
                lng,
                accuracy: Number.isFinite(accuracy) ? accuracy : undefined,
                address: typeof bodyLocation.address === 'string' ? bodyLocation.address.trim().slice(0, 300) : '',
                capturedAt: validTime ? captured : new Date(),
                source: 'form',
            };
        }

        const point = await EngineerLocation.findOne({
            employee: employeeId,
            recordedAt: { $gte: new Date(Date.now() - TRACKING_MAX_AGE_MS) },
        }).sort({ recordedAt: -1 }).lean();

        if (!point) return null;
        return {
            lat: point.lat,
            lng: point.lng,
            accuracy: point.accuracy,
            address: '',
            capturedAt: point.recordedAt,
            source: 'tracking',
        };
    } catch (error) {
        console.error('Submit location error:', error.message);
        return null;
    }
};

// lat/lng -> address text (OpenStreetMap). Used only when the app did not send an address.
const reverseGeocode = (lat, lng) =>
    new Promise((resolve) => {
        const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&lat=${lat}&lon=${lng}`;
        const req = https.get(
            url,
            { headers: { 'User-Agent': 'ProClient360/1.0 (https://proclient360.com)', 'Accept-Language': 'en' } },
            (res) => {
                let body = '';
                res.setEncoding('utf8');
                res.on('data', (chunk) => { body += chunk; });
                res.on('error', () => resolve(''));
                res.on('end', () => {
                    try { resolve(String(JSON.parse(body).display_name || '').slice(0, 300)); }
                    catch (e) { resolve(''); }
                });
            }
        );
        req.setTimeout(ADDRESS_TIMEOUT_MS, () => req.destroy(new Error('timeout')));
        req.on('error', (e) => { console.error('Address lookup failed:', e.message); resolve(''); });
    });

// Runs after the submit is saved (not awaited), so the engineer never waits for it
const fillMissingAddress = async (actionId, location) => {
    try {
        if (!location || location.address) return;
        const address = await reverseGeocode(location.lat, location.lng);
        if (address) {
            await ServiceAction.updateOne({ _id: actionId }, { $set: { 'submitLocation.address': address } });
        }
    } catch (error) {
        console.error('Address save failed:', error.message);
    }
};

module.exports = { resolveSubmitLocation, fillMissingAddress };