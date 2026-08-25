// firebase-config.js — O-AI website waitlist backend
//
// Fill in the values below from YOUR Firebase project (Project settings → General →
// "Your apps" → Web app → SDK setup and configuration → "Config"). See
// website/FIREBASE_SETUP.md for the full step-by-step (create project, enable
// Firestore, paste the security rules, etc.).
//
// NOTE ON SECURITY: a Firebase web "apiKey" is NOT a secret — it identifies which
// Firebase project a request belongs to, it does not authorize anything by itself.
// It's normal and expected for it to be visible in client-side code (every Firebase
// web app ships one). The actual access control is enforced server-side by Firestore
// Security Rules (see FIREBASE_SETUP.md) — THAT is what determines whether a write
// succeeds, not whether this file is "hidden". Don't spend effort obscuring this file.
export const FIREBASE_CONFIG = {
  apiKey: "REDACTED_CREDENTIAL",
     authDomain: "o-aiweb.firebaseapp.com",
     projectId: "o-aiweb",
    storageBucket: "o-aiweb.firebasestorage.app",
    messagingSenderId: "532751302328",
    appId: "1:532751302328:web:e1bd8fafba86a930627e4d",
};
