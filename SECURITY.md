# Security

O-AI is experimental software with powerful desktop, browser, and optional
network integrations. A clean secret scan is not a full security audit.

## Reporting a vulnerability

Use this repository's Security tab to report a vulnerability privately when
private reporting is available. Otherwise open an issue asking the maintainer
for a private reporting channel without including exploit details, credentials,
private files, or personal information. Do not publish a working credential.

## Credentials and private data

- Supply provider keys through local settings; use your own Firebase project
  for optional website and phone features.
- Keep real keys, `.env` files, Firebase app configuration, account stores,
  browser profiles, conversations, and generated personal datasets out of Git.
- Local admin access requires an explicitly configured `OAI_ADMIN_EMAIL`;
  an optional `OAI_ADMIN_PASS` seeds the account. No default password is shipped.
- If a credential is committed, revoke or rotate it immediately. Deleting it
  from the latest version does not remove it from Git history or existing clones.

Review changes before granting computer-control permissions. Use a disposable
test environment when experimenting with actions that affect files or accounts.
