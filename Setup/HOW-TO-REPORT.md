# How to file a good bug

We can only fix what we can reproduce. A great report has:

## Template — copy this

```
### What happened
(One sentence.)

### What you expected
(One sentence.)

### Repro steps
1.
2.
3.

### Environment
- O-AI version: (see Settings → About)
- OS: (e.g., Windows 11 24H2)
- GPU: (e.g., RTX 3060 6 GB) / CPU / RAM
- Model loaded: (e.g., Qwen2.5-7B Q4_K_M)
- Shadow Run: on / off
- Agent Mode: was it active?

### Evidence
- Screenshot(s) or screen recording
- Relevant lines from %APPDATA%/O-AI/oai-debug.log
```

## Where to file

- For QA: put reports in the shared tracker (link provided out-of-band).
- For anything security-related (a leaked credential, an obvious code-exec path, etc.): **email the maintainer directly, don't file publicly.**

## Do include

- Steps someone else can follow blind
- The full log lines (grep the log for the exact timestamp of the failure)
- Whether it reproduces every time or sometimes (add "flaky: yes/no")

## Please DON'T include

- Your API keys or personal data — redact them
- The full log (~MB) — only the relevant window
- Feature *requests* — those belong in a different tracker
- Duplicates of items in `KNOWN-ISSUES.md`

## What we'll do

- Every bug is triaged within 2 business days
- Critical (crashes / data loss) → hotfix within a week
- Everything else → next weekly build
