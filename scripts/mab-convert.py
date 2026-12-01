"""Convert MemoryAgentBench Conflict Resolution parquet into JSON for Node.

Each row becomes one case: a numbered fact list (the haystack), questions, and
the acceptable answers plus the qa ids that name the split (sh/mh, 6k/32k).
"""

import json

import pandas as pd

FRAME = pd.read_parquet(".calib/mab/conflict.parquet")
OUT = ".calib/mab/conflict.json"

cases = []
for index, row in FRAME.iterrows():
    facts = []
    for line in str(row["context"]).splitlines():
        line = line.strip()
        if line == "":
            continue
        number, _, text = line.partition(". ")
        facts.append({"index": int(number) if number.isdigit() else len(facts), "text": text})
    questions = []
    for position, question in enumerate(row["questions"]):
        answers = row["answers"][position] if position < len(row["answers"]) else []
        if hasattr(answers, "tolist"):
            answers = answers.tolist()
        if not isinstance(answers, list):
            answers = [answers]
        qa = row["metadata"].get("qa_pair_ids")
        qa_id = str(qa[position]) if qa is not None and position < len(qa) else f"row{index}-q{position}"
        questions.append({"id": qa_id, "question": str(question), "answers": [str(item) for item in answers]})
    cases.append({"id": f"case-{index}", "facts": facts, "questions": questions})

with open(OUT, "w", encoding="utf-8") as handle:
    json.dump(cases, handle, ensure_ascii=False)

print("cases:", len(cases), "questions:", sum(len(case["questions"]) for case in cases))
for case in cases:
    print(f"{case['id']}: facts={len(case['facts'])} questions={len(case['questions'])} ids={case['questions'][0]['id'][:28]}")
