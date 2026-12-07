import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import {threadsLinkType,threadsCanonicalFromHtml,retryAfterSeconds,threadsRetryRemaining,resetThreadsCooldownsForTest,threadsReferenceOnly,incompleteThreadsResult} from './threads-access.js';
import {extractPublicLink} from './extract-content.js';
import {extractSocialPublicData,extractThreadsEmbedMedia,indexedThreadsEvidence} from './social-data.js';
import handler from './analyze.js';

const share='https://www.threads.com/share/example/';
const post='https://www.threads.com/@usuario/post/ABC_123';
function emptySchema(schema){
  if(schema.type==='object')return Object.fromEntries(Object.entries(schema.properties).map(([key,value])=>[key,emptySchema(value)]));
  if(schema.type==='array')return [];
  if(schema.enum)return schema.enum[0];
  if(schema.type==='boolean')return false;
  if(schema.type==='number'||schema.type==='integer')return 0;
  if(Array.isArray(schema.type))return schema.type.includes('null')?null:'';
  return '';
}
async function withMocks(run) {
  const oldFetch=global.fetch, oldLookup=dns.lookup, apiKey=process.env.CAPTAPI_API_KEY, openai=process.env.OPENAI_API_KEY;
  process.env.CAPTAPI_API_KEY='test-key';process.env.OPENAI_API_KEY='test-key';
  dns.lookup=async()=>[{address:'8.8.8.8',family:4}];resetThreadsCooldownsForTest();
  try {await run();} finally {global.fetch=oldFetch;dns.lookup=oldLookup;resetThreadsCooldownsForTest();
    if(apiKey===undefined)delete process.env.CAPTAPI_API_KEY;else process.env.CAPTAPI_API_KEY=apiKey;
    if(openai===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=openai;}
}
test('Threads URL types and command-only detection',()=>{
  assert.equal(threadsLinkType(share),'share');assert.equal(threadsLinkType(post),'post');
  assert.equal(threadsLinkType('https://www.threads.com/@usuario/post/ABC_123/texto-descriptivo/'),'post');
  assert.equal(threadsLinkType('https://www.threads.com/@usuario/video/ABC_123/video-descriptivo/'),'post');
  assert.equal(threadsLinkType('https://www.threads.com/@usuario'),'profile');
  assert.equal(threadsLinkType('https://threads.com.evil.test/@u/post/ID'),'');
  assert(threadsReferenceOnly('Verifica este video '+share,share));
  assert(!threadsReferenceOnly('La capital de Francia es París '+share,share));
});
test('Unresolved shared links do not recommend a pointless timed retry',()=>{
  const result=incompleteThreadsResult({
    url_original:share,url_final:share,tipo_enlace:'compartido_no_resuelto',
    retry_after_seconds:120,limitaciones:['No canonical URL']
  });
  assert.equal(result.estado_tecnico,'ENLACE_COMPARTIDO_NO_RESUELTO');
  assert.equal(result.retry_after_seconds,0);
  assert.equal(result.reintentar,false);
  assert(result.acciones_disponibles.includes('PEGAR_URL_CANONICA'));
  assert(result.acciones_disponibles.includes('SUBIR_CAPTURA'));
});
test('Canonical metadata, og:url and refresh resolve only valid Threads targets',()=>{
  for(const html of [`<link rel="canonical" href="${post}?x=1">`,`<meta content="${post}" property="og:url">`,`<meta http-equiv="refresh" content="0;url=${post}">`]) assert.equal(threadsCanonicalFromHtml(html,share),post);
  assert.equal(threadsCanonicalFromHtml(`<a href="${post}">Related post</a>`,share),'');
  assert.equal(threadsCanonicalFromHtml('<link rel="canonical" href="https://threads.com.evil.test/@u/post/ID">',share),'');
  assert.equal(threadsCanonicalFromHtml(`<link rel="canonical" href="${post}"><meta property="og:url" content="https://www.threads.com/@other/post/XYZ">`,share),'');
});
test('Retry-After supports seconds, HTTP date and fallback',()=>{
  const now=Date.parse('2026-08-31T12:00:00Z');
  assert.equal(retryAfterSeconds('120',now),120);
  assert.equal(retryAfterSeconds('Mon, 31 Aug 2026 12:02:00 GMT',now),120);
  assert.equal(retryAfterSeconds(null,now),60);
});
test('HTTP redirect preserves post URL; canonical HTML is not treated as content',()=>withMocks(async()=>{
  let n=0;global.fetch=async()=>n++===0?new Response('',{status:302,headers:{location:post}}):new Response('<title>Post</title><body>'+('contenido '.repeat(30))+'</body>',{headers:{'content-type':'text/html'}});
  const redirect=await extractPublicLink(share);assert.equal(redirect.url_final,post);assert.equal(redirect.perfil,null);
  global.fetch=async()=>new Response(`<head><link rel="canonical" href="${post}"></head>`,{headers:{'content-type':'text/html'}});
  const html=await extractPublicLink(share);assert.equal(html.url_final,post);assert.equal(html.resolucion_enlace,'canonical_html');assert.equal(html.acceso_directo,false);
}));
test('Unresolved share never calls an incompatible provider endpoint',()=>withMocks(async()=>{
  global.fetch=async()=>{throw new Error('No network request expected');};
  const result=await extractSocialPublicData(share);assert.equal(result.consultas_intentadas,0);assert.equal(result.tipo_enlace,'compartido_no_resuelto');
}));
test('Public Threads embed recovers the MP4 without social-provider credits',async()=>{
  const mp4='https://scontent.example.cdninstagram.com/o1/v/t2/video.mp4?x=1&y=2';
  const media=await extractThreadsEmbedMedia(post,{fetchImpl:async url=>{
    assert.equal(new URL(url).pathname,'/@usuario/post/ABC_123/embed');
    return new Response(`<video src="${mp4.replaceAll('&','&amp;')}"></video>`,{headers:{'content-type':'text/html'}});
  }});
  assert.equal(media.tipo,'video');
  assert.equal(media.video_url,mp4);
});
test('Handler recovers Threads /embed video and transcribes its audio',()=>withMocks(async()=>{
  const mp4='https://scontent.example.cdninstagram.com/o1/v/t2/video.mp4?x=1&y=2';
  let transcriptionCalled=false;
  let modelRequest='';
  global.fetch=async(url,options={})=>{
    const target=new URL(url);
    if(target.hostname==='www.threads.com'){
      if(target.pathname.endsWith('/embed')){
        return new Response(`<video src="${mp4.replaceAll('&','&amp;')}"></video>`,{headers:{'content-type':'text/html'}});
      }
      return new Response('<title>Publicación de Threads</title><body>Texto visible</body>',{headers:{'content-type':'text/html'}});
    }
    if(target.hostname==='api.captapi.com'){
      return Response.json({text:'Texto público del post'});
    }
    if(target.hostname==='scontent.example.cdninstagram.com'){
      return new Response(Buffer.from('fake-mp4-bytes'),{headers:{'content-type':'video/mp4'}});
    }
    if(target.hostname==='api.openai.com'){
      if(target.pathname==='/v1/audio/transcriptions'){
        transcriptionCalled=true;
        return Response.json({text:'La frase pronunciada en el video es una afirmación factual comprobable.'});
      }
      if(target.pathname==='/v1/responses'){
        modelRequest=String(options.body||'');
        const request=JSON.parse(options.body);
        const result=emptySchema(request.text.format.schema);
        result.estado='analizado';result.veredicto='NO VERIFICABLE';result.veredicto_final='NO VERIFICABLE';
        result.afirmacion_principal='La frase pronunciada en el video es una afirmación factual comprobable.';
        result.respuesta_directa='Se recuperó y transcribió la pista de audio.';
        result.resumen='El video fue recuperado desde Threads /embed y su audio fue transcrito.';
        result.conclusion='La transcripción quedó disponible para el contraste factual.';
        return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(result)}]}]});
      }
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  const res={setHeader(){},status(n){this.code=n;return this;},json(value){this.value=value;return this;}};
  await handler({method:'POST',body:{text:'Verifica este video '+post}},res);
  assert.equal(res.code,200);
  assert.equal(transcriptionCalled,true);
  assert.match(modelRequest,/TRANSCRIPCIÓN AUTOMÁTICA/);
  assert.match(modelRequest,/afirmación factual comprobable/);
  assert.equal(res.value.extraccion_enlace.media_recuperado_via,'Threads /embed público');
  assert.equal(res.value.extraccion_enlace.transcripcion_recuperada,true);
}));

test('Handler extracts lightweight audio when a Threads video exceeds 20 MB',()=>withMocks(async()=>{
  const mp4='https://scontent.example.cdninstagram.com/o1/v/t2/large-video.mp4?x=1&y=2';
  const fixture=execFileSync(ffmpegPath,[
    '-hide_banner','-loglevel','error',
    '-f','lavfi','-i','color=c=black:s=16x16:d=0.35',
    '-f','lavfi','-i','sine=frequency=440:duration=0.35',
    '-shortest','-c:v','libx264','-c:a','aac',
    '-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'
  ]);
  let mediaCalls=0;
  let transcriptionCalled=false;
  global.fetch=async(url,options={})=>{
    const target=new URL(url);
    if(target.hostname==='www.threads.com'){
      if(target.pathname.endsWith('/embed')){
        return new Response(`<video><source src="${mp4.replaceAll('&','&amp;')}"></video>`,{headers:{'content-type':'text/html'}});
      }
      return new Response('<title>Publicación de Threads</title><body>Texto visible</body>',{headers:{'content-type':'text/html'}});
    }
    if(target.hostname==='api.captapi.com') return Response.json({text:'Texto público del post'});
    if(target.hostname==='scontent.example.cdninstagram.com'){
      mediaCalls++;
      return new Response(fixture,{headers:{'content-type':'video/mp4','content-length':'30000000'}});
    }
    if(target.hostname==='api.openai.com'){
      if(target.pathname==='/v1/audio/transcriptions'){
        transcriptionCalled=true;
        return Response.json({text:'El audio completo del video largo quedó transcrito.'});
      }
      if(target.pathname==='/v1/responses'){
        const request=JSON.parse(options.body);
        const result=emptySchema(request.text.format.schema);
        result.estado='analizado';result.veredicto='NO VERIFICABLE';result.veredicto_final='NO VERIFICABLE';
        result.afirmacion_principal='El audio completo del video largo quedó transcrito.';
        result.respuesta_directa='La pista de audio se recuperó completa.';
        result.resumen='El video grande fue convertido a audio antes de transcribirse.';
        result.conclusion='La transcripción quedó disponible para el contraste factual.';
        return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(result)}]}]});
      }
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  const res={setHeader(){},status(n){this.code=n;return this;},json(value){this.value=value;return this;}};
  await handler({method:'POST',body:{text:'Verifica este video '+post}},res);
  assert.equal(res.code,200);
  assert.equal(mediaCalls,2);
  assert.equal(transcriptionCalled,true);
  assert.equal(res.value.extraccion_enlace.media_recuperado_via,'Threads /embed público (audio optimizado)');
  assert.equal(res.value.extraccion_enlace.transcripcion_recuperada,true);
  assert.match(res.value.extraccion_enlace.limitaciones.join(' '),/copia ligera de su pista de audio/i);
}));

test('Indexed Threads context separates speaker identity from truth of accusations',()=>{
  const evidence=indexedThreadsEvidence('https://www.threads.com/@jorgetejero/post/DdkTfdwElXL');
  assert.equal(evidence.hablante_atribuida_por_copias_publicas,'Carolina Viggiano');
  assert(evidence.fuentes_para_identificar_y_contextualizar.some(url=>url.includes('centralelectoral.ine.mx')));
  assert.match(evidence.advertencias.join(' '),/no convierten en verdaderas acusaciones/i);
});
test('Resolved post goes to post-details, not profile',()=>withMocks(async()=>{
  global.fetch=async(url)=>{const target=new URL(url);
    if(target.hostname==='www.threads.com') return new Response('<html>Post without video</html>',{headers:{'content-type':'text/html'}});
    assert.equal(target.pathname,'/v1/threads/post-details');assert.equal(target.searchParams.get('url'),post);return Response.json({text:'Recovered claim'});};
  const result=await extractSocialPublicData(post);assert.equal(result.consultas_exitosas,1);
}));
test('Direct 429 stops requests across Threads domains and surfaces wait',()=>withMocks(async()=>{
  let n=0;global.fetch=async()=>{n++;return new Response('',{status:429,headers:{'retry-after':'120'}});};
  const first=await extractPublicLink(share);assert.equal(first.http_status,429);assert.equal(first.retry_after_seconds,120);
  const second=await extractPublicLink('https://www.threads.net/share/other');assert.equal(n,1);assert(second.retry_after_seconds>0);assert(threadsRetryRemaining()>0);
}));
test('Provider 429 exposes wait and does not retry',()=>withMocks(async()=>{
  let providerCalls=0;global.fetch=async url=>{
    const target=new URL(url);
    if(target.hostname==='www.threads.com') return new Response('<html>Post without video</html>',{headers:{'content-type':'text/html'}});
    providerCalls++;return new Response('',{status:429,headers:{'retry-after':'90'}});
  };
  const first=await extractSocialPublicData(post);assert.equal(first.retry_after_seconds,90);
  const second=await extractSocialPublicData(post);assert.equal(providerCalls,1);assert(second.retry_after_seconds>0);
}));
test('Handler continues to web search on unresolved or rate-limited Threads share',()=>withMocks(async()=>{
  for(const limited of [false,true]) {
    resetThreadsCooldownsForTest();let directCalls=0,modelCalls=0;
    global.fetch=async(url,options={})=>{
      const target=new URL(url);
      if(target.hostname==='www.threads.com') {
        directCalls++;
        return limited
          ? new Response('',{status:429,headers:{'retry-after':'120'}})
          : new Response('<title>Threads</title>',{headers:{'content-type':'text/html'}});
      }
      assert.equal(target.hostname,'api.openai.com');modelCalls++;
      const request=JSON.parse(options.body);const result=emptySchema(request.text.format.schema);
      result.estado='sin_acceso';result.veredicto='NO VERIFICABLE';result.veredicto_final='NO VERIFICABLE';
      result.afirmacion_principal='';result.respuesta_directa='No se identificó el contenido';result.resumen='Sin contenido recuperado';result.conclusion='Sin conclusión factual';
      return Response.json({output:[
        {type:'web_search_call',action:{sources:[]}},
        {type:'message',content:[{type:'output_text',text:JSON.stringify(result)}]}
      ]});
    };
    const res={setHeader(){},status(n){this.code=n;return this;},json(v){this.value=v;return this;}};
    await handler({method:'POST',body:{text:'Verifica este video '+share}},res);
    assert.equal(directCalls,1);assert.equal(modelCalls,1);assert.equal(res.code,200);
    assert.equal(res.value.analizado,false);assert.equal(res.value.veredicto_final,null);
    assert.equal(res.value.estado_tecnico,'ENLACE_COMPARTIDO_NO_RESUELTO');
    assert.equal(res.value.retry_after_seconds,0);
    assert.equal(res.value.reintentar,false);
    assert(res.value.acciones_disponibles.includes('PEGAR_URL_CANONICA'));
  }
}));
test('Recovered Threads description overrides an erroneous model access failure',()=>withMocks(async()=>{
  let step=0;
  global.fetch=async(url,options={})=>{
    const target=new URL(url);
    if(target.hostname==='www.threads.com' && step++===0) return new Response('',{status:302,headers:{location:post}});
    if(target.hostname==='www.threads.com') return new Response(`<head><meta property="og:title" content="Publicación de usuario"><meta property="og:description" content="Esta es una afirmación pública suficientemente extensa para ser identificada y verificada por el sistema."></head><body>Threads requiere JavaScript</body>`,{headers:{'content-type':'text/html'}});
    if(target.hostname==='api.captapi.com') return Response.json({text:'Esta es una afirmación pública suficientemente extensa para verificar.'});
    assert.equal(target.hostname,'api.openai.com');
    const request=JSON.parse(options.body);const result=emptySchema(request.text.format.schema);
    result.estado='sin_acceso';result.veredicto='NO VERIFICABLE';result.veredicto_final='NO VERIFICABLE';
    result.afirmacion_principal='Esta es una afirmación pública';result.respuesta_directa='No pude acceder';result.resumen='No pude acceder';result.conclusion='No pude acceder';
    result.evaluacion_afirmaciones=[{afirmacion:'Esta es una afirmación pública',estado:'NO DEMOSTRADA',relacion_con_afirmacion:'DIRECTA',sustento_directo:[],fuente_matriz:'Publicación original',lo_que_no_demuestra:'Su veracidad'}];
    return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(result)}]}]});
  };
  const res={setHeader(){},status(n){this.code=n;return this;},json(value){this.value=value;return this;}};
  await handler({method:'POST',body:{text:share}},res);
  assert.equal(res.code,200);assert.equal(res.value.estado,'analizado');assert.notEqual(res.value.analizado,false);
  assert.equal(res.value.extraccion_enlace.conector_multiplataforma.consultas_exitosas,1);
}));
for (const name of ['index.html','index-final.html']) test(`${name} persists cooldown, suppresses repeat fetch and does not count failure as success`,async()=>{
  const html=fs.readFileSync(new URL('./'+name,import.meta.url),'utf8');
  for(const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if(!/application\/ld\+json/i.test(match[1])) new vm.Script(match[2]);
  }
  const source=html.slice(html.indexOf('  async function analyze('),html.indexOf('  const howModal ='));
  let calls=0,blocked=0;const events=[],saved={};
  const context=vm.createContext({
    newsInput:{value:share},threadsCooldownUntil:0,selectedFiles:[],selectedMode:'rapido',
    analyzeButton:{disabled:false},result:{classList:{remove(){}}},
    startProgress(){},endProgress(){},render(){},renderError(message){throw new Error(message);},
    renderBlocked(data){blocked++;assert(data.retry_after_seconds>0);},trackUsage(name){events.push(name);},
    sessionStorage:{setItem(k,v){saved[k]=v;}},
    scheduleAnalysisRetry(){},clearAnalysisState(){},
    requestAnalysis:async()=>{calls++;const response=Response.json({estado:'sin_acceso',analizado:false,retry_after_seconds:120});return {response,raw:await response.text()};}
  });
  vm.runInContext(source,context);
  await context.analyze();assert.equal(calls,1);assert.equal(context.analyzeButton.disabled,false);
  assert(Number(saved.lvi_threads_retry_at)>Date.now());
  assert(events.includes('verificacion_sin_acceso'));assert(!events.includes('verificacion_completada'));
  await context.analyze();assert.equal(calls,1);assert.equal(blocked,1);
});

test('Unresolved Threads shares offer guided recovery without inventing a verdict',async()=>{
  const html=fs.readFileSync(new URL('./index.html',import.meta.url),'utf8');
  assert.match(html,/THREADS NO ENTREGÓ LA PUBLICACIÓN/);
  assert.match(html,/PEGAR TEXTO DEL POST/);
  assert.match(html,/ADJUNTAR CAPTURA/);
  assert.match(html,/data\?\.estado_tecnico !== "ENLACE_COMPARTIDO_NO_RESUELTO"/);
  assert.doesNotMatch(html,/style="display:none!important"/);
});
