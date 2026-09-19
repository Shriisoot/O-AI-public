import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js';
import { getFirestore, doc, setDoc, serverTimestamp } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';
import { FIREBASE_CONFIG } from './firebase-config.js';

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
let db = null;
try { db = getFirestore(initializeApp(FIREBASE_CONFIG)); } catch (e) { console.warn('Firebase init failed', e); }

const modal = document.getElementById('waitModal');
const form = document.getElementById('waitForm');
const input = document.getElementById('waitEmail');
const err = document.getElementById('waitErr');
const panel = document.getElementById('waitPanel');
const doneView = document.getElementById('waitDone');

function open() {
  modal.classList.add('open');
  document.body.style.overflow = 'hidden';
  setTimeout(() => input && input.focus(), 350);
}
function close() {
  modal.classList.remove('open');
  document.body.style.overflow = '';
}

document.querySelectorAll('[data-waitlist]').forEach(b => b.addEventListener('click', e => { e.preventDefault(); open(); }));
if (location.hash === '#join') open();
modal.addEventListener('click', e => { if (e.target === modal) close(); });
document.getElementById('waitClose').addEventListener('click', close);
addEventListener('keydown', e => { if (e.key === 'Escape' && modal.classList.contains('open')) close(); });

function showErr(msg) { err.textContent = msg; err.classList.add('show'); }
input.addEventListener('input', () => err.classList.remove('show'));

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = input.value.trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length >= 300) { showErr('Enter a valid email address.'); return; }
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true; btn.textContent = 'Joining…';
  try {
    if (!db) throw new Error('offline');
    await setDoc(doc(db, 'waitlist', email), {
      email, source: 'website', createdAt: serverTimestamp(), userAgent: navigator.userAgent,
    });
    panel.classList.add('gone');
    doneView.classList.add('show');
  } catch (e2) {
    // A repeat signup hits create-on-existing → treat as already on the list.
    if (String(e2 && e2.code).includes('permission-denied')) {
      panel.classList.add('gone'); doneView.classList.add('show');
    } else {
      showErr('Something went wrong. Try again in a moment.');
      btn.disabled = false; btn.textContent = 'Join the waitlist';
    }
  }
});
