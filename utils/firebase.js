const admin = require('firebase-admin');

// ─────────────────────────────────────────────
// 1. Existing project (storage etc.)
// ─────────────────────────────────────────────
const serviceAccountVar = process.env.FIREBASE_SERVICE_ACCOUNT;

const serviceAccount = serviceAccountVar
    ? JSON.parse(serviceAccountVar)
    : require('../serviceAccountKey.json');

admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
    storageBucket: process.env.Firebase_Bucket
});

const bucket = admin.storage().bucket();

// ─────────────────────────────────────────────
// 2. Mobile app project: proclient360 (push only)
// ─────────────────────────────────────────────
const mobileAccount = {
    projectId: process.env.PROCLIENT_FIREBASE_PROJECT_ID,
    clientEmail: process.env.PROCLIENT_FIREBASE_CLIENT_EMAIL,
    privateKey: process.env.PROCLIENT_FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n')
};

const mobileApp = admin.initializeApp({
    credential: admin.credential.cert(mobileAccount)
}, 'mobile');

console.log('Backend Firebase project:', serviceAccount.project_id);
console.log('Mobile Firebase project:', mobileAccount.projectId);

module.exports = { admin, bucket, mobileApp };