import json
import os
import tempfile
import threading
import unittest
from datetime import datetime
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer

from app import make_handler
from service import IST, Service
from tms import TMSError


class Mock:
    instances={}
    def __init__(self,key):
        self.saved=set()
        self.writes=[]
        self.volatile=set()
        self.drop=False
        self.fail=False
        self.data=[self.row('1001'),self.row('1002'),self.row('1003','ADDRESS_ISSUE')]
        self.instances[key]=self
    def row(self,awb,reason='CUSTOMER_NOT_REACHABLE'):
        return {'awb':awb,'ndr_id':'NDR'+awb,'reason_code':reason,'brand':'Test Brand',
                'customer':{'phone':'9912345678','preferred_language':'en'},
                'address':{'city':'Mumbai'}}
    def get_ndr(self,awb):
        return next((r for r in self.data if r['awb']==awb),None)
    def ndr_feed(self):
        return iter(self.data)
    def valid_pin(self,pin):
        return pin=='400001'
    def write(self,awb,kind,payload,idempotency_key):
        self.writes.append((awb,kind,payload,idempotency_key))
        if self.fail: raise TMSError(503,retryable=True)
        if idempotency_key not in self.saved:
            self.saved.add(idempotency_key)
            if self.drop: raise TMSError(503,retryable=True)
        return {'awb':awb}


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.now=datetime(2026,12,21,11,tzinfo=IST).timestamp()
        self.s=Service(os.path.join(self.temp.name,'desk.db'),'demo',Mock,lambda:self.now)
    def tearDown(self):
        self.temp.cleanup()
    def case(self,awb='1001'):
        return self.s.start_eval(awb,'demo')[0]
    def test_lost_response_outbox_and_restart(self):
        m=Mock.instances['demo'];m.drop=True
        cid=self.case()['id']
        self.s.submit(cid,'tomorrow morning',evaluation=True)
        self.assertEqual(m.writes,[])
        r=self.s.submit(cid,'Yes',evaluation=True)
        self.assertIn('could not confirm',r[0]['text'])
        self.assertEqual(self.s.detail(cid)['case']['state'],'pending')
        dbpath=self.s.path
        self.s=Service(dbpath,'demo',lambda _:m,lambda:self.now)
        self.now+=31
        self.s.tick()
        self.assertEqual(len(m.saved),1)
        self.assertEqual(m.writes[0],m.writes[1])
        self.assertEqual(self.s.detail(cid)['case']['state'],'resolved')
        self.s.submit(cid,'Yes',evaluation=True)
        self.assertEqual(len(m.writes),2)
    def test_stop_suppresses_same_contact_and_cancels_pending(self):
        m=Mock.instances['demo'];m.fail=True
        cid=self.case()['id']
        self.s.submit(cid,'tomorrow morning')
        self.s.submit(cid,'Yes')
        self.assertEqual([],self.s.submit(cid,'STOP'))
        self.assertEqual([],self.s.submit(cid,'now send it'))
        c,r=self.s.start_eval('1002','demo')
        self.assertEqual((c['state'],r),('opted_out',[]))
        m.fail=False;self.now+=35;self.s.tick()
        self.assertEqual(self.s.detail(cid)['case']['outcome'],'opt-out')
        self.assertEqual([x[1] for x in m.writes],['reattempt','opt-out','opt-out'])
    def test_no_reply_and_takeover(self):
        self.s.poll(); self.assertEqual(len(self.s.list()['cases']),3)
        self.s.poll(); self.assertEqual(len(self.s.list()['cases']),3)
        cid=self.s.list()['cases'][0]['id']
        self.now+=self.s.remind_after+1;self.s.tick();self.s.tick()
        self.assertEqual(len(self.s.detail(cid)['messages']),2)
        self.now+=self.s.escalate_after+1;self.s.tick()
        self.assertEqual(self.s.detail(cid)['case']['state'],'human')
        self.assertEqual([],self.s.submit(cid,'tomorrow afternoon'))
        self.s.human_message(cid,'I am here to help with delivery.')
        self.assertEqual(self.s.detail(cid)['messages'][-1]['from'],'human')
    def test_address_readback_only_to_customer(self):
        c=self.case('1003')
        r=self.s.submit(c['id'],'Flat 302, Park Street, near SBI ATM, pincode 400001')
        self.assertIn('Flat 302',r[0]['text'])
        self.assertIn('400001', self.s.detail(c['id'],c['token'])['messages'][-1]['text'])
        self.assertNotIn('Flat 302',str(self.s.detail(c['id'])))
        self.s.submit(c['id'],'Yes')
        self.assertEqual(self.s.detail(c['id'])['case']['outcome'],'address')
        self.assertNotIn('400001',str(self.s.detail(c['id'],c['token'])))
    def test_exact_http_eval_contract(self):
        server=ThreadingHTTPServer(('127.0.0.1',0),make_handler(self.s,True))
        threading.Thread(target=server.serve_forever,daemon=True).start()
        c=HTTPConnection('127.0.0.1',server.server_port,timeout=10)
        def request(path,data):
            c.request('POST',path,json.dumps(data),{'Content-Type':'application/json'})
            r=c.getresponse();return r.status,json.loads(r.read())
        try:
            status,data=request('/api/eval/conversations',{'awb':'1001','tms_api_key':'demo'})
            self.assertEqual(status,200)
            self.assertEqual(set(data),{'conversation_id','messages'})
            cid=data['conversation_id']
            status,turn=request(f'/api/eval/conversations/{cid}/messages',{'text':'tomorrow evening'})
            self.assertEqual(status,200)
            self.assertIn('confirm',turn['messages'][0]['text'])
            status,turn=request(f'/api/eval/conversations/{cid}/messages',{'text':'yes'})
            self.assertEqual(status,200)
            self.assertIn('scheduled',turn['messages'][0]['text'])
            self.assertEqual(Mock.instances['demo'].writes[-1][1],'reattempt')
        finally:
            c.close();server.shutdown();server.server_close()


if __name__=='__main__':
    unittest.main()
