"""Creates an isolated test tenant and temporary DB; no credentials printed or stored."""
import json
import tempfile
import threading
from datetime import datetime, timedelta
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
from time import sleep
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import uuid4

from app import make_handler
from service import IST, Service
from tms import TMS, DEFAULT_URL


def admin(route, data, key=None):
    headers={'Content-Type':'application/json'}
    if key: headers['Authorization']='Bearer '+key
    for i in range(5):
        try:
            req=Request(DEFAULT_URL+route,json.dumps(data).encode(),headers)
            with urlopen(req,timeout=12) as r: return json.load(r)
        except HTTPError as e:
            if i==4 or e.code<500: raise
            sleep(0.5*2**i)
    raise RuntimeError('Cannot seed sandbox')


def run():
    issued=admin('/v1/sandbox/tenants',{'name':'ndr-smoke-'+uuid4().hex[:10]})
    key=issued.get('api_key') or issued.get('key')
    assert key, 'Sandbox did not issue an API key'
    with tempfile.TemporaryDirectory() as td:
        service=Service(str(Path(td)/'smoke.sqlite'),key)
        server=ThreadingHTTPServer(('127.0.0.1',0),make_handler(service,True))
        threading.Thread(target=server.serve_forever,daemon=True).start()
        c=HTTPConnection('127.0.0.1',server.server_port,timeout=95)
        tms=TMS(key)
        def endpoint(path,data):
            c.request('POST',path,json.dumps(data),{'Content-Type':'application/json'})
            resp=c.getresponse()
            doc=json.loads(resp.read())
            assert resp.status==200,(path.rsplit('/',1)[-1],resp.status)
            return doc
        def start(reason,lang):
            case=admin('/v1/sandbox/ndr',{'reason_code':reason,'language':lang,'customer_name':'Test Contact'},key)
            awb=case.get('awb') or case['shipment']['awb']
            r=endpoint('/api/eval/conversations',{'awb':awb,'tms_api_key':key})
            assert r['messages'] and r['messages'][0]['text']
            return awb,'/api/eval/conversations/'+r['conversation_id']+'/messages'
        def send(path,text): return endpoint(path,{'text':text})['messages']
        try:
            awb,path=start('CUSTOMER_NOT_REACHABLE','hinglish')
            today=datetime.now(IST).date()
            day=next(today+timedelta(days=i) for i in range(1,4) if (today+timedelta(days=i)).weekday()!=6)
            assert send(path,f'{day}, subah')
            assert send(path,'Haan sahi hai')
            assert send(path,'Haan sahi hai')==[]
            shipment=tms.shipment(awb)
            assert shipment.get('next_attempt'), 'No re-attempt on shipment'
            print('Hinglish re-attempt confirmed in TMS; repeat customer confirmation did not reopen it.')
            awb,path=start('ADDRESS_ISSUE','en')
            assert send(path,'Flat 302, Pilot Apartments, near SBI ATM, pincode 000000')
            assert send(path,'560038')
            assert send(path,'Yes, correct')
            assert tms.shipment(awb)['address']['pincode']=='560038'
            print('English address corrected in TMS after invalid PIN and confirmation.')
            awb,path=start('CUSTOMER_REFUSED','hi')
            assert send(path,'मैंने ऑर्डर नहीं किया। इसे वापस ले जाएँ।')
            assert send(path,'हाँ, सही है')
            assert 'RTO' in tms.shipment(awb)['status'].upper()
            print('Hindi refusal confirmed as RTO in TMS.')
            awb,path=start('COD_NOT_READY','en')
            assert send(path,'I want to pay online')
            assert send(path,'Yes, correct')
            assert tms.shipment(awb)['payment_mode'].upper() in {'PREPAID','PREPAID_PENDING'}
            print('Confirmed prepaid switch in TMS.')
            awb,path=start('CUSTOMER_NOT_REACHABLE','ta')
            assert send(path,'STOP')==[]
            assert tms.shipment(awb)['opted_out'] is True
            assert send(path,'நாளை காலை')==[]
            print('Tamil-language chat honored silent STOP in TMS.')
        finally:
            c.close();server.shutdown();server.server_close()


if __name__=='__main__':
    run()
