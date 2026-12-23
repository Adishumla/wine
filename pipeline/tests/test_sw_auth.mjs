import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const source=await readFile(new URL('../../app/sw.js',import.meta.url),'utf8');
for(const [label,script] of [['unstamped',source],['deployed',source.replace('__VERSION__','test-version')]]) {
  const handlers={};
  let calls=0, response;
  const cached=Response.json({synthetic:true});
  const scope='https://wine.test/';
  runInNewContext(script,{
    self:{location:{origin:'https://wine.test'},registration:{scope},addEventListener:(name,fn)=>handlers[name]=fn},
    caches:{open:async()=>({match:async()=>{calls++;return cached.clone();},put:async()=>{}})},
    fetch:async()=>{if(response instanceof Error)throw response;return response;},
    URL,Response,Headers,Request
  });
  const request=async(mode,path)=>{
    let result;
    handlers.fetch({request:{mode,method:'GET',url:scope+path},respondWith:p=>result=p});
    return await result;
  };
  for(const denial of [{redirected:true,ok:true,status:200,type:'basic'},{redirected:false,ok:false,status:403,type:'basic'},{redirected:false,status:302,type:'opaqueredirect'}]) {
    response=denial;calls=0;
    assert.equal(await request('navigate',''),denial,label+' navigation returns denial, not cached shell');
    assert.equal(calls,0,label+' denial must not touch cache');
    if(label==='unstamped') {
      assert.equal(await request('same-origin','app.js'),denial,'development shell redirect not replaced by cache');
      assert.equal(calls,0);
    }
  }
  response=new Error('offline');calls=0;
  const offline=await request('navigate','');
  assert.equal(offline.headers.get('x-wine-cache'),'saved');
  assert.equal(calls,1,'ordinary offline still reads the local shell');
}
console.log('Access redirects and denied navigation never become a saved shell; ordinary offline fallback preserved');
