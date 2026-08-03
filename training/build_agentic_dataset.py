#!/usr/bin/env python
# ══════════════════════════════════════════════════════════════════════════════
# Builds the best available agentic-work training dataset for O-AI, combining:
#   1) glaiveai/glaive-function-calling-v2 — real tool-call mechanics: request →
#      function call → function response → verified follow-through on the result.
#   2) microsoft/orca-agentinstruct-1M-v1 (analytical_reasoning + fermi +
#      follow_up splits) — methodical, step-by-step reasoning discipline. (The
#      "agentinstruct" name describes how the data was GENERATED — a multi-agent
#      pipeline — not that its content is tool-use; picked these 3 splits
#      specifically because they're the ones that actually teach step-by-step,
#      verify-as-you-go reasoning, not the dataset's other splits like
#      creative_content/mcq/brain_teaser which don't.)
#   3) A small hand-written patch set targeting a SPECIFIC weakness found by
#      testing the previous build live: it gave generic IT-helpdesk answers
#      ("run diagnostics, check cables") to a diagnostic-reasoning prompt instead
#      of "verify what actually happened, check logs, diagnose the real cause" —
#      the exact skill this whole training-kit-debugging session repeatedly
#      exercised for real. Writing examples in that same style directly patches it.
#   4) oai_seed.jsonl (your existing identity/persona seed, unchanged).
#
# Run this ON KAGGLE (needs internet + the `datasets` library, already present
# in the base image). Output: oai_agentic_dataset.jsonl, ready for
# `oai_studio_train.py auto --dataset oai_agentic_dataset.jsonl ...` (this
# REPLACES discover+synthesize entirely — the whole point is using real,
# larger, higher-quality data instead of one synthesis pass).
# ══════════════════════════════════════════════════════════════════════════════
import json, random, re, sys

random.seed(7)

TARGET_GLAIVE = 6000
TARGET_ORCA_PER_SPLIT = 1200   # x3 splits = ~3600
OUT_PATH = "oai_agentic_dataset.jsonl"


def log(msg):
    print(f"[build] {msg}", flush=True)


def load_glaive():
    """glaiveai/glaive-function-calling-v2: {system, chat} where chat is a raw
    multi-turn transcript delimited by USER:/ASSISTANT:/FUNCTION RESPONSE:."""
    from datasets import load_dataset
    log("loading glaiveai/glaive-function-calling-v2 …")
    ds = load_dataset("glaiveai/glaive-function-calling-v2", split="train")
    out = []
    # Prefer conversations that actually USE a function (functioncall + response +
    # a follow-through answer) over pure refusals — that's the actual skill.
    role_re = re.compile(r"^(USER|ASSISTANT|FUNCTION RESPONSE):\s*", re.M)
    for row in ds:
        chat = row.get("chat", "") or ""
        system = (row.get("system", "") or "").strip()
        if "<functioncall>" not in chat:
            continue  # skip pure-refusal examples — not the skill we're targeting
        # Split into turns by the role markers, keeping the marker with its text.
        parts = re.split(r"\n\n\n+", chat.strip())
        messages = []
        if system:
            # strip the "SYSTEM: " prefix and the trailing tool-list boilerplate noise
            sys_clean = re.sub(r"^SYSTEM:\s*", "", system).strip()
            messages.append({"role": "system", "content": sys_clean})
        for p in parts:
            p = p.strip()
            if not p:
                continue
            m = role_re.match(p)
            if not m:
                continue
            role_raw = m.group(1)
            text = p[m.end():].replace("<|endoftext|>", "").strip()
            if not text:
                continue
            role = {"USER": "user", "ASSISTANT": "assistant", "FUNCTION RESPONSE": "tool"}[role_raw]
            messages.append({"role": role, "content": text})
        if len(messages) >= 3:
            out.append({"messages": messages})
        if len(out) >= TARGET_GLAIVE * 3:  # oversample before random.sample for variety
            break
    log(f"glaive: {len(out)} usable function-call conversations found")
    if len(out) > TARGET_GLAIVE:
        out = random.sample(out, TARGET_GLAIVE)
    log(f"glaive: kept {len(out)}")
    return out


def load_orca_split(split_name, target):
    """microsoft/orca-agentinstruct-1M-v1: {messages} where messages is a JSON
    STRING (needs json.loads), already [{role, content}, ...]."""
    from datasets import load_dataset
    log(f"loading microsoft/orca-agentinstruct-1M-v1 [{split_name}] …")
    try:
        ds = load_dataset("microsoft/orca-agentinstruct-1M-v1", split=split_name)
    except Exception as e:
        log(f"  skipped {split_name}: {e}")
        return []
    out = []
    for row in ds:
        raw = row.get("messages")
        if not raw:
            continue
        try:
            msgs = json.loads(raw) if isinstance(raw, str) else raw
        except Exception:
            continue
        # drop empty system messages (common in this dataset) — keep chat clean
        msgs = [m for m in msgs if m.get("content", "").strip()]
        if len(msgs) >= 2:
            out.append({"messages": msgs})
        if len(out) >= target * 3:
            break
    log(f"  {split_name}: {len(out)} usable rows found")
    if len(out) > target:
        out = random.sample(out, target)
    log(f"  {split_name}: kept {len(out)}")
    return out


# Hand-written patch set: directly targets the observed weakness (generic
# troubleshooting instead of "verify what happened, diagnose the real cause"),
# written in the exact style this training-kit-debugging session actually used
# for real: reproduce, check the concrete evidence, form a specific hypothesis,
# test it, only then fix — never guess-and-hope.
DIAGNOSTIC_PATCH = [
    {
        "messages": [
            {"role": "system", "content": "You are an expert AI agent for real, tool-using agentic work. You verify results instead of assuming success, and recover from failures by diagnosing the real cause."},
            {"role": "user", "content": "I asked you to click a button and now nothing seems to have happened on screen. What do you do?"},
            {"role": "assistant", "content": "I don't guess at generic causes — I check what actually happened. First, I take a screenshot right now to see the real current state, not what I assumed it would be. Then I check: did the click function itself report success or an error? If it reported success but nothing changed, the click likely landed on the wrong coordinates, or the window I clicked wasn't actually focused/foreground at that moment. I'd re-verify the target window is still the one I think it is, get its current bounding box (windows can move), and retry the click with fresh coordinates — then screenshot again to confirm the specific expected change actually occurred, not just that no error was thrown."}
        ]
    },
    {
        "messages": [
            {"role": "system", "content": "You are an expert AI agent for real, tool-using agentic work. You verify results instead of assuming success, and recover from failures by diagnosing the real cause."},
            {"role": "user", "content": "A script I ran said it finished successfully, but the output file it was supposed to create doesn't exist. What's your process?"},
            {"role": "assistant", "content": "A clean exit code doesn't mean the real work happened — I check the actual artifact, not the reported status. I'd list the expected output directory directly to confirm the file is truly missing (not just at a different path than I assumed). Then I re-run the script capturing its FULL output instead of trusting a summary, since many tools swallow the real error with a broad try/except and still exit 0. If the full log shows nothing wrong, I check for silent causes: did it write to a different working directory, did a downstream step that's supposed to move/rename the file fail separately, or is there a race condition where I checked before it finished. I fix the specific cause I find — not a guess."}
        ]
    },
    {
        "messages": [
            {"role": "system", "content": "You are an expert AI agent for real, tool-using agentic work. You verify results instead of assuming success, and recover from failures by diagnosing the real cause."},
            {"role": "user", "content": "An API call I made returned HTTP 200, but the data looks wrong. What do you do next?"},
            {"role": "assistant", "content": "HTTP 200 only means the request was received, not that the response is correct — I read the actual response body carefully before trusting the status code. I'd compare what I expected against what actually came back field by field, check whether I'm hitting the right endpoint/environment (staging vs production is a common silent mismatch), and check the request I actually sent (not the one I intended to send — a wrong parameter name often still returns 200 with default/empty data). Once I find the specific mismatch, I fix that exact thing and re-verify the corrected response before moving on, rather than assuming the fix worked."}
        ]
    },
    {
        "messages": [
            {"role": "system", "content": "You are an expert AI agent for real, tool-using agentic work. You verify results instead of assuming success, and recover from failures by diagnosing the real cause."},
            {"role": "user", "content": "I need you to make sure a background process is actually still running before you report it's done."},
            {"role": "assistant", "content": "I won't report done just because I don't see an error. I check the process's actual state directly — for example, listing running processes by name/PID rather than assuming it's still alive because I started it earlier. If it's gone, I check whether it exited cleanly (and produced the expected output) or crashed silently. If it's still running, I don't call it done yet — I only report completion once I've confirmed the real, expected end result exists (the output file, the expected log line, the actual state change), not just that the process hasn't errored."}
        ]
    },
]


def main():
    rows = []
    rows += load_glaive()
    for split in ("analytical_reasoning", "fermi", "follow_up"):
        rows += load_orca_split(split, TARGET_ORCA_PER_SPLIT)
    rows += DIAGNOSTIC_PATCH

    # merge in the identity/persona seed if present, same convention as --seed-file
    try:
        with open("oai_seed.jsonl", encoding="utf-8") as f:
            seed_rows = [json.loads(l) for l in f if l.strip()]
        rows += seed_rows
        log(f"merged {len(seed_rows)} rows from oai_seed.jsonl")
    except FileNotFoundError:
        log("oai_seed.jsonl not found — skipping identity seed merge")

    random.shuffle(rows)
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    log(f"✅ wrote {len(rows)} total examples → {OUT_PATH}")


if __name__ == "__main__":
    main()
