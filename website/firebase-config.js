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
  apiKey: "REPLACE_ME",
  authDomain: "REPLACE_ME.firebaseapp.com",
  projectId: "REPLACE_ME",
  storageBucket: "REPLACE_ME.appspot.com",
  messagingSenderId: "REPLACE_ME",
  appId: "REPLACE_ME",
};
