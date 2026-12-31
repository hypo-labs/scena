import json, urllib.request
def publish(title,body):
 html='<!doctype html><meta charset="utf-8"><title>'+title+'</title><style>body{margin:0;font:600 2.6vw system-ui;overflow:hidden}main{padding:7vw;position:relative;min-height:100vh}h1{font-size:10vw;letter-spacing:-.07em;line-height:.96;margin:7vw 0}svg{position:absolute;right:0;top:0;width:50vw;height:62vw}small{font-size:1.7vw;letter-spacing:.15em}</style>'+body
 req=urllib.request.Request('http://127.0.0.1:57819/api/publish',data=json.dumps(dict(title=title,html=html)).encode(),headers={'Content-Type':'application/json'})
 print(json.load(urllib.request.urlopen(req))['review_id'])
publish("Design principles", """<main style="background:#15132b;color:#effffc"><small>O / 06 &nbsp; DESIGN</small><h1>Less, but<br>better.</h1><svg viewBox="0 0 500 620"><circle cx="260" cy="300" r="200" fill="#ceff64"/><circle cx="260" cy="300" r="128" fill="#15132b"/><circle cx="260" cy="300" r="48" fill="#ceff64"/></svg></main>""")
for i,(title,label,heading,bg,ink,accent) in enumerate([
('Retail playbook','OPERATIONS','Field<br>guide','#ed9f73','#2a1536','#e15118'),
('Launch notes','RELEASE 04','Ready<br>to ship','#133a3c','#dcffc1','#9ceda4'),
('Research digest','INSIGHTS','People<br>first','#e4deff','#322080','#7350f3'),
('Growth report','QUARTERLY','+38.2%','#ceff64','#11122b','#151334'),
('Visual identity','BRAND SYSTEM','Orbit®','#3820af','#ffffff','#caff64')]):
 forms=[''.join(f'<circle cx="270" cy="310" r="{r}"/>' for r in range(42,300,26)),
 ''.join(f'<rect x="{x}" y="{500-x}" width="55" height="{x+140}" rx="26" fill="{accent}"/>' for x in range(20,470,80)),
 ''.join(f'<ellipse cx="280" cy="300" rx="218" ry="65" transform="rotate({a} 280 300)"/>' for a in range(0,180,12)),
 ''.join(f'<path d="M80 {530-x} L240 {400-x} L320 {442-x} L510 {260-x}"/>' for x in range(0,210,24)),
 ''.join(f'<ellipse cx="245" cy="300" rx="202" ry="92" transform="rotate({a} 245 300)"/>' for a in range(0,180,30))]
 publish(title,f'<main style="background:{bg};color:{ink}"><small>O / 0{5-i} &nbsp; {label}</small><h1>{heading}</h1><svg viewBox="0 0 500 620" fill="none" stroke="{accent}" stroke-width="7">{forms[i]}</svg></main>')
