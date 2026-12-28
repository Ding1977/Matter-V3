import json, subprocess, time, pathlib, sys
PAGE = "5966154a-e740-4dae-abd9-d5f54064597d"
OUT = pathlib.Path("/Users/dylan/orca/workspaces/matter-v3/sunfish/plugins/dsh-bots/audit-evidence-2026-12-26-real-mount-web/matter-pages.txt")

def ev(expr):
    r = subprocess.run(["orca", "browser", "eval", "--page", PAGE, "--expression", expr, "--json"], capture_output=True, text=True, timeout=30)
    try:
        d = json.loads(r.stdout)
    except Exception:
        return None
    if not d.get("ok"):
        return {"error": d.get("error")}
    res = d["result"].get("result")
    if isinstance(res, str):
        try:
            return json.loads(res)
        except Exception:
            return res
    return res

def click_more_and(label):
    ev("(function(){const b=[...document.querySelectorAll('[aria-label=\"更多面板与入口\"]')][0]; if(b){b.click(); return 'ok'} return 'missing'})()")
    time.sleep(0.35)
    js = "(function(){const t=%s; const els=[...document.querySelectorAll('button[role=menuitem]')].filter(e=>e.innerText.trim()===t); if(els.length){els[0].click(); return 'clicked'} return 'missing'})()" % json.dumps(label, ensure_ascii=False)
    r = ev(js)
    time.sleep(1.4)
    state = ev("JSON.stringify({slotErrors:document.querySelectorAll('[data-slot-error]').length,main:(document.querySelector('[data-slot=\"main\"]')?.innerText||'').replace(/\\s+/g,' ').slice(0,260),url:location.href})")
    if isinstance(state, str):
        try: state = json.loads(state)
        except Exception: state = {"raw": state}
    return r, state

labels = ["项目","文档","成员","团队","模型网关","代码评审","邮件","日历"]
lines = []
for label in labels:
    r, state = click_more_and(label)
    line = f"{label}: click={r} slotErrors={state.get('slotErrors')} main={state.get('main','')[:220]}"
    print(line)
    lines.append(line)
# back to 工单 via rail
ev("(function(){const b=[...document.querySelectorAll('.dsh-bots-rail-item')].find(e=>e.getAttribute('aria-label')==='工单'); if(b){b.click(); return 'ok'} return 'missing'})()")
time.sleep(1.2)
state = ev("JSON.stringify({slotErrors:document.querySelectorAll('[data-slot-error]').length,main:(document.querySelector('[data-slot=\"main\"]')?.innerText||'').replace(/\\s+/g,' ').slice(0,160)})")
if isinstance(state, str):
    try: state = json.loads(state)
    except Exception: pass
line = f"工单(rail): slotErrors={state.get('slotErrors')} main={state.get('main','')[:180]}"
print(line); lines.append(line)
OUT.write_text("\n".join(lines) + "\n")
