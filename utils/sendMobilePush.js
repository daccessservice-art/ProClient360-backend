const { mobileApp, iosApp } = require('./firebase');

async function sendMobilePush(message) {
    const payload = {
        android: { priority: 'high', notification: { sound: 'default' } },
        apns: { payload: { aps: { sound: 'default' } } },
        ...message
    };

    try {
        return await mobileApp.messaging().send(payload);
    } catch (err) {
        // Token belongs to the other Firebase project
        if (iosApp && err.code === 'messaging/mismatched-credential') {
            return iosApp.messaging().send(payload);
        }
        throw err;
    }
}

module.exports = { sendMobilePush };