# Website waitlist — Firebase setup

The "Join Waitlist" button on the homepage collects emails into a Firestore
database. This is a **separate Firebase project from the O-AI app's phone-sync
feature** — keep them distinct so a marketing-site issue can never touch the
desktop app's data.

## 1. Create the Firebase project

1. Go to [console.firebase.google.com](https://console.firebase.google.com) → **Add project**.
2. Name it anything (e.g. `oai-website`). Google Analytics is optional — skip it, you don't need it for this.

## 2. Enable Firestore

1. In the left sidebar: **Build → Firestore Database → Create database**.
2. Choose **Start in production mode** (not test mode — we'll paste real rules in step 4).
3. Pick a region close to your users (any region works; pick once, can't change later).

## 3. Get your web config

1. Project Overview (gear icon) → **Project settings**.
2. Scroll to **Your apps** → click the **`</>`** (Web) icon → register an app (nickname doesn't matter, no Hosting needed).
3. Firebase shows a `firebaseConfig` object. Copy each value into **`website/firebase-config.js`**, replacing every `REPLACE_ME`:

   ```js
   export const FIREBASE_CONFIG = {
     apiKey: "REPLACE_ME_FIREBASE_API_KEY",
     authDomain: "o-aiweb.firebaseapp.com",
     projectId: "o-aiweb",
    storageBucket: "o-aiweb.firebasestorage.app",
    messagingSenderId: "532751302328",
    appId: "1:532751302328:web:e1bd8fafba86a930627e4d",
   };
   ```

   The `apiKey` here is **not a secret** — it identifies the project, it doesn't authorize anything. It's normal for it to be visible in the page source; every Firebase web app ships one. The real security boundary is the rules in the next step.

## 4. Paste the security rules

**Build → Firestore Database → Rules**, replace everything with:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /waitlist/{email} {
      // Anyone can CREATE a doc for their own email (that's the signup) — but
      // only if it looks like a real, small, well-formed submission. Nobody —
      // not even this site's own JS — can read, list, update, or delete, so
      // the collected emails can never be scraped or enumerated by a third
      // party via the client SDK.
      allow create: if request.resource.data.keys().hasOnly(['email', 'source', 'createdAt', 'userAgent'])
                    && request.resource.data.email is string
                    && request.resource.data.email == email
                    && request.resource.data.email.matches('^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$')
                    && request.resource.data.email.size() < 300
                    && request.resource.data.source == 'website';
      allow read, update, delete: if false;
    }
  }
}
```

Click **Publish**.

## 5. Test it

Open the deployed site, click **Join Waitlist**, submit a test email. In the Firebase console: **Firestore Database → Data**, you should see a `waitlist` collection with one document, its ID being the email address itself.

## Viewing / exporting collected emails

Reads are locked down for the public client (by design — see the rules above), but **you** can always see them as the project owner:

- **Firebase Console** → Firestore Database → Data → `waitlist` — browse/export manually.
- **Export to BigQuery** or CSV: Firestore → ⋮ menu → Export (needs the Blaze billing plan, but Firestore itself is free at this scale — Blaze just means "pay only if you exceed the free quota," which a waitlist won't).
- **Admin SDK**: a small Node/Python script using a service-account key can list all docs — this bypasses the public security rules because it authenticates as the project owner, not as an anonymous client.

## Why there's no live "N people on the list" counter

The old placeholder version showed a fake, per-browser count from `localStorage` — never a real number. Showing a real global count safely (without letting the security rules also expose the email list to scraping) needs either a Cloud Function that maintains a separate counter document, or a Firestore aggregation query that requires broader read access than "create-only." Both are reasonable future additions but add real infra; for now the confirmation is just "You're on the list" with a checkmark — honest, no fabricated social proof, and locks the data down as tightly as possible.

## Costs

Firestore's free tier (Spark plan, no billing required) includes 50,000 reads/20,000 writes/day — a waitlist form will not come close to that unless you go viral, at which point congratulations, upgrade to Blaze.
