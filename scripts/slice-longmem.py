"""Slice LongMemEval's `_s` split into a small, reproducible evaluation set.

The `_s` split holds 500 questions with roughly 50 sessions each — small enough
to keep in the repo's ignored `.calib` directory and to replay locally. Every
slice keeps all evidence sessions and pads with real distractor sessions from
the same user's timeline.

Environment knobs:
  PER_TYPE   questions per question type (default 2 → 12 questions)
  SESSIONS   sessions kept per question (default 50 = all available, max 66)
  SEED       sampling seed (default 11)
  OUT        output path (default .calib/longmem-slice.json)
"""

import json
import os
import random
from collections import Counter, defaultdict

SOURCE = os.environ.get("SOURCE", ".calib/longmemeval_s.json")
OUT = os.environ.get("OUT", ".calib/longmem-slice.json")
PER_TYPE = int(os.environ.get("PER_TYPE", "2"))
SESSIONS = int(os.environ.get("SESSIONS", "50"))
SEED = int(os.environ.get("SEED", "11"))

with open(SOURCE, encoding="utf-8") as handle:
    data = json.load(handle)

by_type = defaultdict(list)
for item in data:
    by_type[item.get("question_type")].append(item)

random.seed(SEED)
sample = []
for question_type, items in sorted(by_type.items()):
    sample.extend(random.sample(items, min(PER_TYPE, len(items))))

slice_out = []
for item in sample:
    sessions = item.get("haystack_sessions") or []
    ids = item.get("haystack_session_ids") or []
    evidence = set(item.get("answer_session_ids") or [])
    keep = [index for index, session_id in enumerate(ids) if session_id in evidence]
    distractors = [index for index, session_id in enumerate(ids) if session_id not in evidence]
    need = max(0, SESSIONS - len(keep))
    keep.extend(random.sample(distractors, min(need, len(distractors))))
    keep.sort()
    turns = []
    for index in keep:
        session_id = ids[index]
        for turn in sessions[index]:
            turns.append({
                "session": session_id,
                "role": turn.get("role"),
                "content": (turn.get("content") or "")[:3000],
                "has_answer": bool(turn.get("has_answer")),
            })
    slice_out.append({
        "id": item.get("question_id"),
        "type": item.get("question_type"),
        "question": item.get("question"),
        "answer": item.get("answer"),
        "answer_session_ids": list(evidence),
        "turns": turns,
    })

with open(OUT, "w", encoding="utf-8") as handle:
    json.dump(slice_out, handle, ensure_ascii=False)

print("instances:", len(slice_out), Counter(row["type"] for row in slice_out))
for row in slice_out:
    sessions = len({turn["session"] for turn in row["turns"]})
    print(f"{row['type']:<26} sessions={sessions:>3} turns={len(row['turns']):>4} evidence={len(row['answer_session_ids'])}  {row['question'][:58]}")
