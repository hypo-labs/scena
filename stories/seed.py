import json,urllib.request,sys
origin='http://127.0.0.1:57829'
def api(path,obj=None):
 req=urllib.request.Request(origin+'/api/'+path,data=None if obj is None else json.dumps(obj).encode(),headers={'Content-Type':'application/json'})
 try:
  with urllib.request.urlopen(req) as r:return json.loads(r.read() or '{}')
 except urllib.error.HTTPError as e:print(e.read()[:320]);raise
def review():
 rings=''.join(f'<ellipse cx="300" cy="300" rx="255" ry="108" transform="rotate({i*12} 300 300)"/>' for i in range(15))
 html=f"""<!doctype html><html lang="en"><meta charset="UTF-8"><title>Orbit Sessions</title>
<style>
*{{box-sizing:border-box}}body{{margin:0;background:#f6f6ff;color:#191643;font:500 20px system-ui}}main{{margin:0 auto;width:82vw}}header,footer{{display:flex;align-items:center;justify-content:space-between}}header{{height:12vh;border-bottom:1px solid #c6c5db}}strong{{letter-spacing:-1.4px;font-size:32px;font-weight:850}}strong span{{font-size:35px;color:#5032db}}nav{{display:flex;gap:44px;font-size:17px;font-weight:600}}section{{display:flex;align-items:center;height:66vh;justify-content:space-between}}h1{{font:850 6.7vw/.94 system-ui;letter-spacing:-.075em;margin:22px 0 28px}}p{{color:#564f78;margin:0 0 32px;line-height:1.5;font-size:1.42vw}}small{{color:#5134d4;font-size:16px;font-weight:750;letter-spacing:2.5px}}button{{background:#5233d5;color:white;font:650 22px system-ui;border:none;border-radius:42px;padding:18px 33px}}aside{{width:36vw;height:55vh;background:#281690;border-radius:28px;overflow:hidden;display:grid;place-items:center;position:relative}}svg{{height:60vh;transform:rotate(-20deg)}}footer{{border-top:1px solid #c6c5db;padding:24px 0;font-size:17px;color:#504b74}}aside b{{position:absolute;left:26px;bottom:20px;color:white;font-size:16px;letter-spacing:2px}}
</style>
<main><header><strong><span>◉</span> Orbit</strong><nav>Program <span>Speakers</span><span>Venue</span></nav></header>
<section><div><small>DESIGN CONFERENCE &nbsp; / &nbsp; 04</small><h1>Orbit<br>Sessions</h1><p>One day of design, motion and creative code.</p><button id="ticket" data-scena-anchor="ticket">Get a ticket ↗</button></div>
<aside><svg viewBox="0 0 600 600" stroke="#ceff64" stroke-width="4" fill="none">{rings}<circle cx="300" cy="300" r="55" fill="#ceff64"/></svg><b>OS / 04</b></aside></section>
<footer><span>18 September 2030</span><span>Lisbon &nbsp; · &nbsp; Portugal</span></footer></main></html>"""
 return origin+'/reviews/'+api('publish',dict(title='Orbit Sessions',html=html))['review_id']
def canvas():
 board=api('boards',dict(title='Orbit Sessions · Ticket journey'))
 path='boards/'+board['id']
 objs=[]
 def item(id,kind,x,y,w,h,text,color,bg=None,size=24,**kwargs):
  style={'background':bg,'text_color':color,'rounded':True} if bg else {}
  objs.append(dict(id=id,kind=kind,x=x,y=y,w=w,h=h,text=text,color=color,style=style,font_size=size,**kwargs))
 item('title','text',0,0,850,88,'The ticket journey','#f6f6ff',size=49)
 item('cap','text',4,80,850,62,'ORBIT SESSIONS     /     CHECKOUT FLOW','#b7acf8',size=18)
 for n,(a,b,bg) in enumerate([('Discover','Event page','#dbd3ff'),('Choose','Ticket type','#c2e0ff'),('Pay','Checkout','#ffceac'),('Join','Confirmation','#ceff64')]):
  x=n*320
  item('step'+str(n),'text',x,175,240,64,'0'+str(n+1)+'   /   '+a,'#e5e1ff',size=21)
  item('box'+str(n),'rect',x,252,240,126,b,'#221950',bg,size=25,stroke=2)
  if n<3:objs.append(dict(id='arrow'+str(n),kind='arrow',x=x+249,y=315,w=61,h=1,points=[[0,0],[61,0]],color='#c4b6fb',stroke=3))
 item('todo','note',640,440,246,123,'Show the total before payment.','#ffda8a','#ffda8a',size=21)
 objs[-1]['style']['text_color']='#352339'
 item('done','note',960,440,246,123,'Email the ticket and calendar link.','#d9d2ff','#d9d2ff',size=21)
 objs[-1]['style']['text_color']='#352339'
 api(path,dict(version=api(path)['version'],put=objs))
 return origin+'/'+path
for kind in sys.argv[1:]:print({'comments':review,'canvas':canvas}[kind]())
