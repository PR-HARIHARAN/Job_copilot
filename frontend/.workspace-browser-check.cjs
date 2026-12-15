const {chromium} = require('C:/Users/HARIHARAN/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright-core');
const assert = require('node:assert/strict');
const http=require('node:http');
require('@next/env').loadEnvConfig(process.cwd());
const origin='http://127.0.0.1:3117';
const user={id:'175da901-8915-4462-aa06-ae81748f50c5',aud:'authenticated',role:'authenticated',email:'fixture@example.test',user_metadata:{},app_metadata:{}};
const exp=Math.floor(Date.now()/1000)+86400;
const session={user,access_token:'e30.'+Buffer.from(JSON.stringify({sub:user.id,exp})).toString('base64url')+'.fixture',refresh_token:'fixture',expires_at:exp,expires_in:86400,token_type:'bearer'};
async function main(){
 const app=require('next')({dev:false,hostname:'127.0.0.1',port:3117});await app.prepare();
 const server=http.createServer(app.getRequestHandler());await new Promise(r=>server.listen(3117,'127.0.0.1',r));
 let browser;
 try{
 browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 for(const width of [1440,390]){
 const ctx=await browser.newContext({viewport:{width,height:900}});
 const key='sb-'+new URL(process.env.NEXT_PUBLIC_SUPABASE_URL||'https://placeholder.supabase.co').hostname.split('.')[0]+'-auth-token';
 await ctx.addInitScript(({key,session})=>localStorage.setItem(key,JSON.stringify(session)),{key,session});
 const page=await ctx.newPage();page.setDefaultTimeout(7000);
 const job={id:'demo',title:'Search Engineer',company:'Fixture Studio',url:'https://example.test/job',source_ats:'other',summary:'Build search infrastructure.',jd_markdown:'Build retrieval systems with Python.',missing_keywords:['Retrieval'],match_score:86,compensation:'Paid',status:'new'};
 const answers=[],messages=[],errors=[];let count=0;
 page.on('pageerror',e=>errors.push(e.message));
 await ctx.route('**/*',async route=>{
 const req=route.request(),u=new URL(req.url()),p=u.pathname,json=body=>route.fulfill({json:body});
 if(p==='/api/jobs/demo'&&req.method()==='PATCH'){job.status='applied';return json({job});}
 if(p==='/api/jobs/demo')return json({job,answers,messages,mapped_resume:null});
 if(p==='/api/jobs/demo/answers'){const a=req.postDataJSON();answers.push({...a,draft_answer:a.final_answer});return json({answer:answers.at(-1)});}
 if(p.startsWith('/api/answers/')){const a=answers.find(a=>p.endsWith(a.id));a.final_answer=req.postDataJSON().final_answer;return json({answer:a});}
 if(p==='/api/chat'){count++;const d=req.postDataJSON();messages.push({role:'user',id:'u'+count,content:'[Custom Question] '+d.custom_question+'\n'+d.message},{role:'assistant',id:'a'+count,content:'I built a search index.'});return route.fulfill({contentType:'text/event-stream',body:'data: {"type":"token","token":"I built a search index."}\n\ndata: {"type":"done"}\n\n'});}
 if(p==='/rest/v1/user_profiles')return json({onboarding_completed:true});
 if(p==='/auth/v1/user')return json(user);
 if(u.origin===origin)return route.continue();
 return route.abort();
 });
 await page.goto(origin+'/jobs/demo');await page.getByRole('heading',{name:job.title}).waitFor();
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.getByRole('radio',{name:'Answers (0)'}).click();
 await page.getByRole('textbox',{name:'Custom application question'}).fill('Describe your project');
 await page.getByRole('button',{name:'Draft',exact:true}).click();
 await page.getByRole('button',{name:'Use as application answer'}).click();
 await page.getByRole('button',{name:'Save answer',exact:true}).click();
 await page.getByRole('heading',{name:'Describe your project'}).waitFor();
 await page.getByRole('button',{name:'Refine in chat'}).click();
 await page.getByRole('button',{name:'Use as application answer'}).last().click();
 await page.getByRole('textbox',{name:'Your answer'}).fill('I indexed the catalog.');
 await page.getByRole('button',{name:'Update answer'}).click();
 await page.getByText('I indexed the catalog.',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Mark applied'}).click();
 await page.getByRole('link',{name:'Tracker · applied'}).waitFor();
 await page.reload();await page.getByRole('radio',{name:'Answers (1)'}).click();
 await page.getByText('I indexed the catalog.',{exact:true}).waitFor();
 assert.equal(count,2);assert.equal(answers.length,1);assert.deepEqual(errors,[]);
 console.log('Passed '+width+'px: generate, review, refine, save, mark applied, reload.');
 await ctx.close();
 }
 }finally{if(browser)await browser.close(); server.closeAllConnections();await new Promise(r=>server.close(r));await app.close();}
}
main().then(()=>process.exit(0)).catch(e=>{console.error(e.message);process.exit(1);});
