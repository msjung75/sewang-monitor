const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');

function python(script){
 const r=spawnSync('python3',['-c',script],{encoding:'utf8'});
 assert.equal(r.status,0,r.stdout+'\n'+r.stderr);
}

test('Apify authentication failures stop immediately and preserve the previous raw snapshot',()=>python(`
import contextlib, importlib.util, io, json, os, tempfile, urllib.error
from pathlib import Path
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('fetch_apify','scripts/fetch_apify_naver.py')
m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
with tempfile.TemporaryDirectory() as root:
 m.BRANDS_PATH=str(Path(root)/'brands.json'); m.OUT_PATH=str(Path(root)/'raw.json'); m.APIFY_TOKEN='SECRET'
 Path(m.BRANDS_PATH).write_text(json.dumps({'brands':[{'name':'A'},{'name':'B'}]}));Path(m.OUT_PATH).write_text('old raw')
 output=io.StringIO()
 with patch.object(m,'http',side_effect=urllib.error.HTTPError('https://example.test?token=SECRET',401,'SECRET',{},io.BytesIO(b'SECRET'))) as request,contextlib.redirect_stderr(output):
  assert m.main()==1
  assert request.call_count==1
 assert Path(m.OUT_PATH).read_text()=='old raw'
 assert '401' in output.getvalue() and 'APIFY_TOKEN' in output.getvalue() and 'SECRET' not in output.getvalue()
`));

test('Apify partial and malformed responses cannot replace an existing complete snapshot',()=>python(`
import contextlib, importlib.util, io, json, tempfile, urllib.error
from pathlib import Path
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('fetch_apify','scripts/fetch_apify_naver.py')
m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
with tempfile.TemporaryDirectory() as root:
 m.BRANDS_PATH=str(Path(root)/'brands.json');m.OUT_PATH=str(Path(root)/'raw.json');m.APIFY_TOKEN='fixture'
 Path(m.BRANDS_PATH).write_text(json.dumps({'brands':[{'name':'A'},{'name':'B'}]}))
 for responses in [[[],urllib.error.HTTPError('https://example.test',503,'bad',{},None)],[{'error':'unauthorized'}],[['bad item']]]:
  Path(m.OUT_PATH).write_text('old raw')
  with patch.object(m,'http',side_effect=responses),patch.object(m.time,'sleep'),contextlib.redirect_stderr(io.StringIO()):
   assert m.main()==1
  assert Path(m.OUT_PATH).read_text()=='old raw'
`));

test('missing Apify credentials fail clearly; complete genuine empty results are accepted',()=>python(`
import contextlib, importlib.util, io, json, tempfile
from pathlib import Path
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('fetch_apify','scripts/fetch_apify_naver.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
with tempfile.TemporaryDirectory() as root:
 m.BRANDS_PATH=str(Path(root)/'brands.json');m.OUT_PATH=str(Path(root)/'raw.json');m.APIFY_TOKEN=''
 Path(m.BRANDS_PATH).write_text(json.dumps({'brands':[{'name':'A'}]}));Path(m.OUT_PATH).write_text('old raw')
 with contextlib.redirect_stderr(io.StringIO()),patch.object(m,'http') as request:
  assert m.main()==1 and request.call_count==0
 assert Path(m.OUT_PATH).read_text()=='old raw'
 m.APIFY_TOKEN='fixture'
 with patch.object(m,'http',return_value=[]),patch.object(m.time,'sleep'):
  assert m.main()==0
 raw=json.loads(Path(m.OUT_PATH).read_text());assert raw['complete'] is True and raw['brands']['A']['count']==0
 assert raw['at'].endswith('+09:00')
`));

test('Apify credentials travel in authorization headers, never URL parameters',()=>python(`
import importlib.util, io, json
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('fetch_apify','scripts/fetch_apify_naver.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);m.APIFY_TOKEN='SECRET'
class Response(io.BytesIO):
 def __enter__(self): return self
 def __exit__(self,*args): self.close()
def response(request,timeout):
 assert 'SECRET' not in request.full_url and 'token=' not in request.full_url
 assert request.get_header('Authorization')=='Bearer SECRET'
 return Response(b'[]')
with patch.object(m.urllib.request,'urlopen',side_effect=response): assert m.run_actor('A')==[]
`));

test('government or invalid raw input failures preserve both lead snapshots before any rotation',()=>python(`
import importlib.util, json, sys, tempfile
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,'scripts')
spec=importlib.util.spec_from_file_location('processor','scripts/franchise_lead_processor.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
with tempfile.TemporaryDirectory() as root:
 for name in ['BRANDS_PATH','RAW_PATH','OUT_PATH','PREV_PATH']: setattr(m,name,str(Path(root)/name))
 Path(m.BRANDS_PATH).write_text(json.dumps({'brands':[{'name':'A'}]}))
 Path(m.RAW_PATH).write_text(json.dumps({'brands':{'A':{'count':0,'items':[]}}}))
 old=json.dumps({'leads':[{'id':'keep','status':'lead'}]});Path(m.OUT_PATH).write_text(old);Path(m.PREV_PATH).write_text('older reference')
 with patch.object(m,'fetch_permits',side_effect=RuntimeError('government fail')):
  try: m.main();raise AssertionError('failure ignored')
  except RuntimeError as error: assert str(error)=='government fail'
 assert Path(m.OUT_PATH).read_text()==old and Path(m.PREV_PATH).read_text()=='older reference'
 Path(m.RAW_PATH).write_text(json.dumps({'brands':{}}))
 with patch.object(m,'fetch_permits') as fetch:
  try: m.main();raise AssertionError('incomplete snapshot accepted')
  except RuntimeError as error: assert 'Incomplete Apify' in str(error)
  assert fetch.call_count==0
 assert Path(m.OUT_PATH).read_text()==old and Path(m.PREV_PATH).read_text()=='older reference'
`));

test('successful processing retains first_seen and rotates the last successful output',()=>python(`
import importlib.util, json, sys, tempfile
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,'scripts')
spec=importlib.util.spec_from_file_location('processor','scripts/franchise_lead_processor.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
with tempfile.TemporaryDirectory() as root:
 for name in ['BRANDS_PATH','RAW_PATH','OUT_PATH','PREV_PATH']: setattr(m,name,str(Path(root)/name))
 Path(m.BRANDS_PATH).write_text(json.dumps({'brands':[{'name':'A'}]}))
 Path(m.RAW_PATH).write_text(json.dumps({'brands':{'A':{'count':1,'items':[{'PlaceId':'keep','Name':'A shop'}]}}}))
 old=json.dumps({'leads':[{'id':'keep','status':'lead','first_seen':'2026-11-01T00:00:00'}]});Path(m.OUT_PATH).write_text(old);Path(m.PREV_PATH).write_text('older reference')
 with patch.object(m,'fetch_permits',return_value=[]): assert m.main()==0
 lead=json.loads(Path(m.OUT_PATH).read_text())['leads'][0]
 assert lead['first_seen']=='2026-11-01T00:00:00' and lead['status']=='existing'
 assert Path(m.PREV_PATH).read_text()==old
`));
