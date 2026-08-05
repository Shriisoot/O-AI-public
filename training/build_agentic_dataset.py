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
TARGET_MAGICODER = 2500        # real code (instruction → code + explanation)
TARGET_NO_ROBOTS = 2000        # broad instruction-following (summaries/rewrites/etc.)
TARGET_INDIC_HI = 1500         # Hindi conversations (chrF++ >= 45 for quality)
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


def load_magicoder():
    """ise-uiuc/Magicoder-Evol-Instruct-110K: {instruction, response} — real code with
    explanations. Fills the coding-quality gap since we picked the general Qwen2.5-14B
    base (broader knowledge/conversation) instead of the code-specialized Coder-14B."""
    from datasets import load_dataset
    log("loading ise-uiuc/Magicoder-Evol-Instruct-110K …")
    try:
        ds = load_dataset("ise-uiuc/Magicoder-Evol-Instruct-110K", split="train")
    except Exception as e:
        log(f"  skipped magicoder: {e}"); return []
    out = []
    for row in ds:
        instr = (row.get("instruction") or "").strip()
        resp = (row.get("response") or "").strip()
        if not instr or not resp:
            continue
        # Only keep rows that produce actual code, not vague chatter — a triple-backtick
        # block in the response is a reliable signal of a code answer.
        if "```" not in resp:
            continue
        out.append({"messages": [
            {"role": "user", "content": instr},
            {"role": "assistant", "content": resp},
        ]})
        if len(out) >= TARGET_MAGICODER * 3:
            break
    log(f"magicoder: {len(out)} usable code examples found")
    if len(out) > TARGET_MAGICODER:
        out = random.sample(out, TARGET_MAGICODER)
    log(f"magicoder: kept {len(out)}")
    return out


def load_no_robots():
    """HuggingFaceH4/no_robots: {messages:[{role, content}]} — high-quality, human-written
    instruction-following across summarize/rewrite/extract/classify/reason/etc. Fills the
    'general breadth' gap so the model isn't ONLY a tool-use specialist."""
    from datasets import load_dataset
    log("loading HuggingFaceH4/no_robots …")
    try:
        ds = load_dataset("HuggingFaceH4/no_robots", split="train")
    except Exception as e:
        log(f"  skipped no_robots: {e}"); return []
    out = []
    for row in ds:
        msgs = row.get("messages") or []
        msgs = [m for m in msgs if (m.get("content") or "").strip()]
        if len(msgs) < 2:
            continue
        out.append({"messages": [{"role": m["role"], "content": m["content"]} for m in msgs]})
        if len(out) >= TARGET_NO_ROBOTS * 3:
            break
    log(f"no_robots: {len(out)} usable rows found")
    if len(out) > TARGET_NO_ROBOTS:
        out = random.sample(out, TARGET_NO_ROBOTS)
    log(f"no_robots: kept {len(out)}")
    return out


def load_indic_hindi():
    """ai4bharat/indic-instruct-data-v0.1 [lm_sys/hi]: real Hindi conversations with a
    chrF++ quality score. Filter to chrF++ >= 45 to drop the noisiest back-translation
    artefacts. The model's system prompt already promises Hindi fluency — this makes it
    genuinely true instead of hoping the base model's Hindi carries over post-fine-tune."""
    from datasets import load_dataset
    log("loading ai4bharat/indic-instruct-data-v0.1 [lm_sys/hi] …")
    try:
        ds = load_dataset("ai4bharat/indic-instruct-data-v0.1", "lm_sys", split="hi")
    except Exception as e:
        log(f"  skipped indic-hi: {e}"); return []
    out = []
    for row in ds:
        try:
            score = float((row.get("quality_metrics") or {}).get("chrF++") or 0)
        except Exception:
            score = 0
        if score < 45:  # drop lowest-quality translations
            continue
        msgs = row.get("messages") or []
        msgs = [{"role": m["role"], "content": (m.get("content") or "").strip()} for m in msgs if (m.get("content") or "").strip()]
        if len(msgs) < 2:
            continue
        out.append({"messages": msgs})
        if len(out) >= TARGET_INDIC_HI * 3:
            break
    log(f"indic-hi: {len(out)} usable rows found (chrF++ >= 45)")
    if len(out) > TARGET_INDIC_HI:
        out = random.sample(out, TARGET_INDIC_HI)
    log(f"indic-hi: kept {len(out)}")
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


# O-AI ACTION-PROTOCOL patch: teaches the model the EXACT [[ACTION:type:params]] syntax the
# O-AI desktop app parses and executes, so it actually TRIGGERS real tasks instead of writing
# the result as chat text. This is the direct model-side fix for "when I say mail someone it
# just writes me the mail in chat" — a model that has never seen [[ACTION:]] examples won't
# emit them, no matter how good the system prompt is. Covers mail (incl. asking for an unknown
# recipient instead of inventing one), open, run, files, fetch_url, screen-read, AND the
# negative case (plain questions get a plain answer, no tag).
_ACTION_SYS = ("You are O-AI, running natively on the user's Windows PC. When the user asks you to DO a real "
               "task on the computer, you MUST emit the matching [[ACTION:type:params]] tag so it actually runs "
               "— never just describe or write out the result. Tags: [[ACTION:open:App]], "
               "[[ACTION:run:command]], [[ACTION:create_file:PATH:content]], [[ACTION:create_folder:PATH]], "
               "[[ACTION:read_file:PATH]], [[ACTION:delete_file:PATH]], [[ACTION:open_folder:PATH]], "
               "[[ACTION:fetch_url:URL]], [[ACTION:mail:to@addr|Subject|Body]]. For a plain question, just answer "
               "— no tag. Never send mail to a made-up address or to the user themselves; if you don't know the "
               "recipient's email, ask for it.")

def _am(u, a):
    return {"messages": [{"role": "system", "content": _ACTION_SYS},
                         {"role": "user", "content": u}, {"role": "assistant", "content": a}]}

ACTION_PATCH = [
    _am("Open Notepad.", "Opening Notepad now. [[ACTION:open:Notepad]]"),
    _am("Launch Spotify for me.", "On it — launching Spotify. [[ACTION:open:Spotify]]"),
    _am("Email Priya at priya@company.com and tell her the report is ready.",
        "Sending that to Priya now. [[ACTION:mail:priya@company.com|Report is ready|Hi Priya, just letting you know the report is ready. Let me know if you'd like anything changed.]]"),
    _am("Send mom an email saying I'll be home late.",
        "Happy to send that — what's your mom's email address? I won't guess an address or send it to you by mistake."),
    _am("Mail John that the meeting moved to 4pm.",
        "What's John's email address? Once you give it to me I'll send it right away."),
    _am("Email the team the launch is delayed to Friday. Their list is team@acme.io.",
        "Sending it to the team now. [[ACTION:mail:team@acme.io|Launch moved to Friday|Hi all — quick heads up that the launch is now moving to Friday. Thanks for rolling with it.]]"),
    _am("Make a folder called Invoices on my desktop.",
        "Creating that folder now. [[ACTION:create_folder:C:/Users/User/Desktop/Invoices]]"),
    _am("Create a Python file on the desktop that prints hello world and run it.",
        "Creating it and running it now. [[ACTION:create_file:C:/Users/User/Desktop/hello.py:print(\"Hello World!\")]] [[ACTION:run:python C:/Users/User/Desktop/hello.py]]"),
    _am("What's the current directory listing? Run dir.",
        "Running that now. [[ACTION:run:dir]]"),
    _am("Read what's in C:/Users/User/notes.txt", "Reading it now. [[ACTION:read_file:C:/Users/User/notes.txt]]"),
    _am("Open my Downloads folder.", "Opening it. [[ACTION:open_folder:C:/Users/User/Downloads]]"),
    _am("What does example.com say?", "Let me read it. [[ACTION:fetch_url:https://example.com]]"),
    _am("Check the top story on news.ycombinator.com for me.",
        "Fetching it now. [[ACTION:fetch_url:https://news.ycombinator.com]]"),
    _am("Delete the file C:/Users/User/Desktop/old.tmp", "Deleting it. [[ACTION:delete_file:C:/Users/User/Desktop/old.tmp]]"),
    _am("What's the capital of France?", "Paris. Anything else you'd like to know?"),
    _am("Explain how a hash map works.",
        "A hash map stores key–value pairs and uses a hash function to turn each key into an index into an internal array, so lookups, inserts, and deletes are on average O(1). Collisions (two keys hashing to the same slot) are handled by chaining (a list per slot) or open addressing (probing for the next free slot). It's a plain question, so there's nothing to run here — just let me know if you want a code example."),
    _am("Open Chrome and then tell me you're done.", "Opening Chrome now. [[ACTION:open:Chrome]] Done — Chrome should be up."),
    _am("Write a text file at C:/temp/todo.txt with 'buy milk' inside.",
        "Creating it now. [[ACTION:create_file:C:/temp/todo.txt:buy milk]]"),
]


def main():
    rows = []
    # ── Agentic core (unchanged) ────────────────────────────────────────
    rows += load_glaive()
    for split in ("analytical_reasoning", "fermi", "follow_up"):
        rows += load_orca_split(split, TARGET_ORCA_PER_SPLIT)
    rows += DIAGNOSTIC_PATCH
    # Weight the ACTION protocol examples so they're a real ~3-4% of the set (format learning
    # needs repetition). ~18 examples × 20 ≈ 360 rows out of ~9,600.
    rows += ACTION_PATCH * 20
    log(f"added {len(ACTION_PATCH)*20} O-AI [[ACTION:]] protocol examples")

    # ── Breadth ─────────────────────────────────────────────────────────
    # For "good in all model factors" — not just tool-use. Each of these fills a specific
    # gap the general Qwen2.5-14B base is otherwise mediocre at after a tool-focused SFT:
    #   • magicoder: real coding ability (base is general, not Coder-specialized)
    #   • no_robots: human-written instruction breadth (summarize/rewrite/reason across topics)
    #   • indic-hindi: honours the identity prompt's Hindi promise with actual Hindi conversation data
    rows += load_magicoder()
    rows += load_no_robots()
    rows += load_indic_hindi()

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
