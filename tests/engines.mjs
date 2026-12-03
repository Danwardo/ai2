// Run from the project root with node --test tests/engines.mjs. No API key required.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

test('original, previous, same-model comparison and unavailable model fallback', async t => {
  const calls = [];
  let failure = 0;
  const mock = createServer(async (req,res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push({url:req.url, body:JSON.parse(body)});
    res.setHeader('Content-Type','application/json');
    if (failure && req.url.includes('3-pro-image')) {
      res.statusCode = failure;
      return res.end(JSON.stringify({error:{code:failure,message:'test failure'}}));
    }
    // Image models return an interim thought image first; the app must use the final one.
    const parts = req.url.includes('hydrogen') ? [{text:'PASS'}]
      : [{thought:true,inlineData:{mimeType:'image/png',data:'ZHJhZnQ='}},{inlineData:{mimeType:'image/png',data:'YQ=='}}];
    res.end(JSON.stringify({candidates:[{content:{parts}}]}));
  }).listen(0,'127.0.0.1');
  await once(mock,'listening');
  t.after(()=>mock.close());
  const port = 31000 + Math.floor(Math.random()*10000);
  const app = spawn(process.execPath,['server.ts'],{env:{...process.env,NODE_ENV:'production',PORT:String(port),
    GEMINI_API_KEY:'test',GOOGLE_GEMINI_BASE_URL:'http://127.0.0.1:'+mock.address().port}});
  t.after(()=>app.kill());
  const url = 'http://127.0.0.1:'+port+'/api/scene/generate';
  for(let n=0;n<60;n++){
    try { await fetch(url); break; } catch { await delay(100); }
  }
  const source='data:image/png;base64,YQ==';
  const furniture={source,aspectRatio:'3:4'};
  const reference={source,viewpoint:'beside the wall',inspiration:true,instructions:'golden sunset'};
  async function run(engine,extra={}) {
    calls.length=0;
    return fetch(url,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({engine,description:'garden',speed:'studio',reference,furniture,...extra})});
  }
  const first = await run();
  assert.equal(first.status,200);
  assert.equal((await first.json()).dataUrl,'data:image/png;base64,YQ==');
  assert.equal(calls.length,1);
  assert.match(calls[0].url,/gemini-3-pro-image:/);
  const original=calls[0].body;
  assert.match(JSON.stringify(original.systemInstruction),/precise photo compositor/);
  assert.deepEqual(original.generationConfig.imageConfig,{aspectRatio:'3:4',imageSize:'2K'});
  for(const term of ['golden sunset','spirit of image 2','engraving','Do not change any other part of the photograph']) assert.ok(JSON.stringify(original).includes(term));
  assert.doesNotMatch(JSON.stringify(original),/mown turf|golden glow|photorealistic|4K|lush/i);
  await run('hybrid');
  assert.match(calls[0].url,/nano-banana/);
  assert.deepEqual(calls[0].body,original);
  await run('current');
  assert.equal(calls.length,2);
  assert.match(JSON.stringify(calls[0]),/mown turf/);
  await run('original',{reference:null});
  assert.equal(calls[0].body.contents[0].parts.length,2);
  await run('original',{furniture:null});
  assert.match(JSON.stringify(calls[0]),/Leave clear ground/);
  failure=404;
  assert.equal((await (await run()).json()).model,'gemini-nano-banana-2.1');
  assert.equal(calls.length,3);
  failure=403;
  assert.equal((await run()).status,403);
  assert.equal(calls.length,1);
});
