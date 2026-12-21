import base64
import hmac
import json
import os
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from service import Service, Invalid, Conflict
from tms import TMSError

ROOT=Path(__file__).resolve().parent
STATIC=ROOT/'static'
ID=r'[A-Za-z0-9_-]{20,60}'
ENV_TRUE={'1','true','yes'}

def make_handler(service, eval_enabled=False, ops_password='', demo=False):
    class HTTP(BaseHTTPRequestHandler):
        server_version='Dellivery'
        sys_version=''
        def log_message(self,*args): pass

        def send(self,status,body,ctype='application/json; charset=utf-8',extra=None):
            self.send_response(status)
            self.send_header('Content-Type',ctype)
            self.send_header('Cache-Control','no-store')
            self.send_header('Referrer-Policy','no-referrer')
            self.send_header('X-Content-Type-Options','nosniff')
            self.send_header('X-Frame-Options','DENY')
            self.send_header('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
            for k,v in (extra or {}).items(): self.send_header(k,v)
            self.send_header('Content-Length',str(len(body)))
            self.end_headers()
            if body: self.wfile.write(body)

        def json(self,data,status=200,extra=None):
            self.send(status,json.dumps(data,ensure_ascii=False).encode(),extra=extra)

        def asset(self,name,kind):
            self.send(200,(STATIC/name).read_bytes(),kind+'; charset=utf-8')

        def input(self):
            if self.headers.get_content_type()!='application/json': raise Invalid('Send application/json.')
            try: n=int(self.headers.get('Content-Length','0'))
            except ValueError: raise Invalid('Invalid request length.')
            if not 1<=n<=16384: raise Invalid('Invalid request length.')
            data=json.loads(self.rfile.read(n))
            if not isinstance(data,dict): raise Invalid('Expected a JSON object.')
            return data

        def require_ops(self):
            if not ops_password:
                return self.client_address[0] in {'127.0.0.1','::1'} and not self.headers.get('X-Forwarded-For')
            expected='Basic '+base64.b64encode(('ops:'+ops_password).encode()).decode()
            supplied=self.headers.get('Authorization','')
            return hmac.compare_digest(expected.encode(),supplied.encode())

        def dispatch(self,post):
            url=urlsplit(self.path)
            path=url.path
            q=parse_qs(url.query)
            if not post and path=='/health': return self.json({'status':'ok'})
            if path.startswith('/api/eval/'):
                if not eval_enabled: raise KeyError(path)
                if path=='/api/eval/conversations' and post:
                    d=self.input()
                    case,messages=service.start_eval(d.get('awb'),d.get('tms_api_key'))
                    return self.json({'conversation_id':case['id'],'messages':messages})
                m=re.fullmatch(f'/api/eval/conversations/({ID})/messages',path)
                if m and post:
                    return self.json({'messages':service.submit(m[1],self.input().get('text'),evaluation=True)})
                raise KeyError(path)
            if path.startswith('/static/') and not post:
                name=path.rsplit('/',1)[1]
                if name in {'style.css','ops.js','chat.js'}:
                    return self.asset(name,'text/css' if name.endswith('.css') else 'text/javascript')
                raise KeyError(path)
            m=re.fullmatch(f'/chat/({ID})',path)
            if m and not post:
                service.detail(m[1],q.get('token',[''])[0])
                return self.asset('chat.html','text/html')
            m=re.fullmatch(f'/api/chat/({ID})(/messages)?',path)
            if m:
                token=q.get('token',[''])[0]
                if not post and not m[2]:
                    return self.json(service.detail(m[1],token))
                if post and m[2]:
                    service.submit(m[1],self.input().get('text'),token=token)
                    return self.json({'messages':service.detail(m[1],token)['messages']})
                raise KeyError(path)
            if path=='/' or path.startswith('/api/ops/'):
                if not self.require_ops():
                    return self.json({'error':'Ops sign-in required.'},401,{'WWW-Authenticate':'Basic realm="Dellivery Operations", charset="UTF-8"'})
                if path=='/' and not post: return self.asset('index.html','text/html')
                if path=='/api/ops/cases' and not post: return self.json(service.list())
                if path=='/api/ops/poll' and post:
                    self.input()
                    return self.json(service.poll())
                m=re.fullmatch(f'/api/ops/cases/({ID})(/takeover|/messages)?',path)
                if m and not post and not m[2]: return self.json(service.detail(m[1]))
                if m and post and m[2]=='/takeover':
                    self.input()
                    service.takeover(m[1])
                    return self.json(service.detail(m[1]))
                if m and post and m[2]=='/messages':
                    return self.json({'messages':service.human_message(m[1],self.input().get('text'))})
            raise KeyError(path)

        def handle_call(self,post):
            try:
                self.dispatch(post)
            except (Invalid,UnicodeError,json.JSONDecodeError):
                self.json({'error':'Invalid input or JSON.'},400)
            except KeyError:
                self.json({'error':'Not found.'},404)
            except Conflict as e:
                self.json({'error':str(e)},409)
            except TMSError as e:
                status=getattr(e,'status',None)
                self.json({'error':'TMS request could not be completed.'},status if status in {401,403,404} else 503)
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception:
                self.json({'error':'Request could not be completed.'},500)

        def do_GET(self): self.handle_call(False)
        def do_POST(self): self.handle_call(True)
    return HTTP

def run():
    host=os.getenv('HOST','127.0.0.1')
    password=os.getenv('OPS_PASSWORD','')
    if host not in {'127.0.0.1','::1','localhost'} and len(password)<16:
        raise SystemExit('Set OPS_PASSWORD to at least 16 characters when listening on a public interface.')
    service=Service(os.getenv('DB_PATH','./dellivery.sqlite3'),os.getenv('TMS_API_KEY',''))
    interval=max(60,int(os.getenv('POLL_SECONDS','180')))
    enabled=os.getenv('ENABLE_EVAL','').lower() in ENV_TRUE
    def reminders():
        while True:
            try: service.tick()
            except Exception: print('Background worker will retry.',flush=True)
            time.sleep(10)
    def poller():
        while True:
            try: service.poll()
            except Exception: print('TMS poll unavailable; will retry.',flush=True)
            time.sleep(interval)
    threading.Thread(target=reminders,daemon=True).start()
    if service.active:
        threading.Thread(target=poller,daemon=True).start()
    server=ThreadingHTTPServer((host,int(os.getenv('PORT','8080'))),make_handler(service,enabled,password))
    print('Dellivery is ready.',flush=True)
    server.serve_forever()

if __name__=='__main__':
    run()
