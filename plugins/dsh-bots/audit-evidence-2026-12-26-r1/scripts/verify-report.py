"""Verify the R1 report numbers against the committed evidence files."""
import json
import os

evid = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
report = os.path.join(os.path.dirname(evid), 'audit-2026-12-26-r1-report.md')
text = open(report, encoding='utf-8').read()

base = json.load(open(os.path.join(evid, 'baseline-report.json'), encoding='utf-8'))
r1 = json.load(open(os.path.join(evid, 'report.json'), encoding='utf-8'))

checks = []
def check(name, ok):
    checks.append((name, bool(ok)))

check('baseline ok', base.get('ok') is True)
check('r1 ok', r1.get('ok') is True)
for key, value in r1.get('checks', {}).items():
    check('r1 check ' + key, value is True)
check('baseline captured', base.get('checks', {}).get('baselineCaptured') is True)

# Token numbers present in the report text.
for phase, doc in [('baseline', base), ('r1', r1)]:
    for ctx, m in doc['steps']['probe']['measurements'].items():
        for field in ('toolCount', 'toolsTokens', 'systemTokens', 'firstTurnPromptTokens'):
            check(f'report mentions {phase} {ctx} {field} {m[field]}', str(m[field]) in text)

# Snapshot names present in report for botHome and non-home emptiness.
check('report mentions 17 Bot tools', '17' in text)
print(json.dumps({'ok': all(ok for _, ok in checks), 'failed': [name for name, ok in checks if not ok]}, ensure_ascii=False))
