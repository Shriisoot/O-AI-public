# Contributing to O-AI

O-AI is an experimental Electron application. Start with the README and
ARCHITECTURE.md, then keep changes focused on one behavior or subsystem.

## Local checks

Use a current Node.js installation. The test suite is dependency-free:

```sh
node test/run-all.js
```

One backend test performs a public DNS lookup and needs network access. To run
the desktop application, install its dependencies with `npm install`, then use
`npm start`. Models and optional integrations require separate setup.

## Pull requests and issues

Describe the problem, your change, and the checks you ran. Include reproduction
steps and platform information for bugs. Redact screenshots and logs before
sharing them; never include API keys, tokens, account data, browser profiles,
private chats, or personal training datasets.

Use synthetic fixtures with example.com email addresses. Do not commit `.env`
files, Firebase app configuration, generated training data, or local user data.
Report security vulnerabilities privately as described in SECURITY.md.
