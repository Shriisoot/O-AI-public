// firebase-config.js — O-AI website waitlist backend
//
// A Firebase web "apiKey" is NOT a secret — it identifies which Firebase project
// a request belongs to, it does not authorize anything by itself. Access control
// is enforced server-side by Firestore Security Rules. See FIREBASE_SETUP.md.
export const FIREBASE_CONFIG = {
  apiKey: "REPLACE_ME_FIREBASE_API_KEY",
  authDomain: "o-aiweb.firebaseapp.com",
  projectId: "o-aiweb",
  storageBucket: "o-aiweb.firebasestorage.app",
  messagingSenderId: "532751302328",
  appId: "1:532751302328:web:e1bd8fafba86a930627e4d",
};
