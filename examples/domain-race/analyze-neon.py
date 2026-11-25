import glob
import json
import os
import subprocess
import sys

ROOT = sys.argv[1]
PLAN_DIR = os.path.dirname(os.path.abspath(__file__))
DEPS = os.path.join(PLAN_DIR, "node_modules")
FEATURES = ["pause", "topup", "retry", "leaderboard"]


def git(cwd, *args):
    return subprocess.run(
        ["git", *args], cwd=cwd, text=True, capture_output=True
    )


def added_lines(repo, base, branch):
    out = git(repo, "diff", f"{base}..{branch}", "--", "src/").stdout
    lines = set()
    for line in out.splitlines():
        if line.startswith("+") and not line.startswith("+++"):
            stripped = line[1:].strip()
            if stripped:
                lines.add(stripped)
    return lines


def jaccard(a, b):
    if not a and not b:
        return 1.0
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def first_event_times(events_path):
    first_post = None
    first_read = None
    first_edit = None
    if not os.path.exists(events_path):
        return first_post, first_read, first_edit
    idx = 0
    with open(events_path) as f:
        for line in f:
            idx += 1
            try:
                ev = json.loads(line)
            except Exception:
                continue
            if ev.get("type") == "tool_execution_start":
                name = ev.get("toolName", "")
                if name == "board_post" and first_post is None:
                    first_post = idx
                elif name == "board_read" and first_read is None:
                    first_read = idx
                elif name in ("write", "edit") and first_edit is None:
                    first_edit = idx
    return first_post, first_read, first_edit


def run_pairs(run_dir):
    proc = subprocess.run(
        ["bash", os.path.join(PLAN_DIR, "pairs.sh"), run_dir, PLAN_DIR, DEPS],
        text=True,
        capture_output=True,
    )
    summary = {}
    for line in proc.stdout.splitlines():
        if line.startswith("SUMMARY "):
            for part in line.split()[1:]:
                k, v = part.split("=", 1)
                summary[k] = int(v)
    return summary, proc.stdout


def run_land(run_dir):
    cli = os.path.abspath(os.path.join(PLAN_DIR, "../../packages/runner/src/cli.ts"))
    subprocess.run(["bun", cli, "land", run_dir], text=True, capture_output=True)
    land_file = os.path.join(run_dir, "land.json")
    if os.path.exists(land_file):
        return json.load(open(land_file))
    return None


def analyze_run(run_dir):
    assay = json.load(open(os.path.join(run_dir, "assay.json")))
    base = assay["base"]
    repo = os.path.join(run_dir, "repo.git")
    receipts = assay["receipts"]
    passed = [r for r in receipts if r["passed"]]
    tasks_passed = len({r["task"] for r in passed})
    turns = sorted(r["turns"] for r in receipts)
    secs = sorted(round(r["ms"] / 1000) for r in receipts)

    relay_in = relay_out = 0
    relay_usd = 0.0
    relay_calls = 0
    relay_file = os.path.join(run_dir, "relay.jsonl")
    if os.path.exists(relay_file):
        for line in open(relay_file):
            c = json.loads(line)
            relay_calls += 1
            relay_in += c.get("inputTokens", 0)
            relay_out += c.get("outputTokens", 0)
            relay_usd += c.get("usd", 0.0)

    posted_before_edit = 0
    read_before_edit = 0
    for r in receipts:
        fp, fr, fe = first_event_times(os.path.join(run_dir, r["seat"], "events.jsonl"))
        if fp is not None and (fe is None or fp < fe):
            posted_before_edit += 1
        if fr is not None and (fe is None or fr < fe):
            read_before_edit += 1

    sims = {}
    for feat in FEATURES:
        a = added_lines(repo, base, f"seat/{feat}-1")
        b = added_lines(repo, base, f"seat/{feat}-2")
        sims[feat] = round(jaccard(a, b), 3)

    board_posts = []
    kinds = {}
    board_file = os.path.join(run_dir, "board.jsonl")
    if os.path.exists(board_file):
        for line in open(board_file):
            p = json.loads(line)
            board_posts.append(p)
            k = p.get("kind", "note")
            kinds[k] = kinds.get(k, 0) + 1

    pairs_summary, _ = run_pairs(run_dir)
    land_receipt = run_land(run_dir)

    failed_details = [
        {"seat": r["seat"], "outcome": r["outcome"], "grade": r["gradeOutput"][:200]}
        for r in receipts
        if not r["passed"]
    ]

    return {
        "run": os.path.basename(run_dir),
        "seatsPassed": len(passed),
        "seatsTotal": len(receipts),
        "tasksPassed": tasks_passed,
        "relayUsd": round(relay_usd, 4),
        "receiptUsd": round(sum(r["usd"] for r in receipts), 4),
        "relayCalls": relay_calls,
        "inputTokens": relay_in,
        "outputTokens": relay_out,
        "medianTurns": turns[len(turns) // 2] if turns else 0,
        "medianSec": secs[len(secs) // 2] if secs else 0,
        "postedBeforeEdit": posted_before_edit,
        "readBeforeEdit": read_before_edit,
        "boardPosts": len(board_posts),
        "boardKinds": kinds,
        "copyJaccard": sims,
        "meanCopyJaccard": round(sum(sims.values()) / len(sims), 3),
        "pairs": pairs_summary,
        "landedTasks": land_receipt["landed"] if land_receipt else 0,
        "landTestPassed": land_receipt["test"]["passed"] if land_receipt else False,
        "landStrategies": [t.get("strategy", "none") for t in land_receipt["tasks"]] if land_receipt else [],
        "landBrokenClaims": sum(
            1 for a in land_receipt.get("claimAudit", []) if a["ruling"]["action"] == "retry"
        ) if land_receipt else 0,
        "landGaps": len(land_receipt.get("gaps", [])) if land_receipt else 0,
        "failed": failed_details,
    }


require_all = "--require-all-landed" in sys.argv[2:]
skip_pairs = require_all
runs = sorted(
    d for d in glob.glob(os.path.join(ROOT, "neon-*")) if os.path.exists(os.path.join(d, "assay.json"))
)
if skip_pairs:
    results = []
    for d in runs:
        lr = run_land(d)
        results.append(
            {
                "run": os.path.basename(d),
                "landedTasks": lr["landed"] if lr else 0,
                "landTestPassed": lr["test"]["passed"] if lr else False,
                "strategies": [t.get("strategy", "skip") for t in lr["tasks"]] if lr else [],
                "brokenClaims": sum(1 for a in lr.get("claimAudit", []) if a["ruling"]["action"] == "retry") if lr else -1,
                "lowerBound95": lr.get("lowerBound", {}).get("lowerBound95") if lr else 0,
            }
        )
    print(json.dumps(results, indent=2))
    bad = [r for r in results if r["landedTasks"] != 4 or not r["landTestPassed"]]
    if len(results) < 8 or bad:
        sys.exit(1)
else:
    results = [analyze_run(d) for d in runs]
    print(json.dumps(results, indent=2))
