"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Check, FileText, Sparkles, Upload } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { apiFetch, createResumeVersion, saveUserKeys, uploadResumeFile } from "@/lib/api";

export default function OnboardingPage(){
  const router=useRouter();
  const [step,setStep]=useState(1),[userId,setUserId]=useState(""),[userEmail,setUserEmail]=useState("");
  const [roles,setRoles]=useState(""),[locations,setLocations]=useState(""),[years,setYears]=useState(0),[comp,setComp]=useState("");
  const [resumeText,setResumeText]=useState(""),[resumeFile,setResumeFile]=useState<File|null>(null),[storyTitle,setStoryTitle]=useState(""),[story,setStory]=useState("");
  const [groq,setGroq]=useState(""),[tavily,setTavily]=useState(""),[voyage,setVoyage]=useState("");
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  useEffect(()=>{supabase.auth.getUser().then(({data})=>{if(!data.user){router.replace("/login");return}setUserId(data.user.id);setUserEmail(data.user.email||"");supabase.from("user_profiles").select("*").eq("user_id",data.user.id).maybeSingle().then(({data:p})=>{if(!p)return;if(p.onboarding_completed){router.replace("/copilot");return}setRoles((p.target_roles||[]).join(", "));setLocations((p.preferred_locations||[]).join(", "));setYears(p.years_experience||0);setComp(p.min_compensation||"");setResumeText(p.resume_text||"")})})},[router]);
  async function readFile(file:File){setResumeFile(file);try{const result=await uploadResumeFile(file);setResumeText(result.text)}catch(cause){setError((cause as Error).message)}}
  async function finish(){
    if(!userId)return;
    setBusy(true);setError("");
    try{
      const split=(s:string)=>s.split(",").map(v=>v.trim()).filter(Boolean);
      if(resumeFile)await createResumeVersion({name:resumeFile.name,extracted_text:resumeText,pdf_file:resumeFile.name.endsWith(".pdf")?resumeFile:undefined,tex_file:resumeFile.name.endsWith(".tex")?resumeFile:undefined,set_active:true});
      if(story.trim())await apiFetch("/api/kb",{method:"POST",body:JSON.stringify({title:storyTitle||"Career story",category:"story",content:story})});
      const keys={...(groq.trim()?{groq_api_key:groq.trim()}:{}),...(tavily.trim()?{tavily_api_key:tavily.trim()}:{}),...(voyage.trim()?{voyage_api_key:voyage.trim()}: {})};
      if(Object.keys(keys).length)await saveUserKeys(keys);
      const {error:profileError}=await supabase.from("user_profiles").upsert({user_id:userId,email:userEmail,target_roles:split(roles),preferred_locations:split(locations),years_experience:years,min_compensation:comp,resume_text:resumeText,onboarding_completed:true,updated_at:new Date().toISOString()});
      if(profileError)throw profileError;
      router.replace("/copilot");
    }catch(cause){setError((cause as Error).message)}finally{setBusy(false)}
  }
  const titles=["What kind of work are you looking for?","Tell us what you’ve done.","Connect your agent."];
  return <div className="onboarding-page"><div className="onboarding-frame"><header><span className="sidebar-wordmark">copilot<span>.</span></span><span>STEP {step} OF 3</span></header><div className="onboarding-progress"><span style={{width:`${step/3*100}%`}}/></div><main key={step}><div className="welcome-mark">{step===2?<FileText size={17}/>:<Sparkles size={17}/>}</div><h1>{titles[step-1]}</h1><p>{step===1?"Your search starts with the roles and places that matter to you.":step===2?"Your resume and a real career story help the agent make grounded suggestions.":"Add your own API keys now, or connect them later in Your search."}</p>{error&&<div className="chat-error" role="alert">{error}</div>}{step===1&&<div className="onboarding-fields"><label>Target roles<input value={roles} onChange={e=>setRoles(e.target.value)} placeholder="AI Engineer, Backend Engineer"/></label><label>Preferred locations<input value={locations} onChange={e=>setLocations(e.target.value)} placeholder="Remote, Bengaluru"/></label><div className="field-pair"><label>Years of experience<input type="number" min="0" value={years} onChange={e=>setYears(Number(e.target.value))}/></label><label>Minimum compensation<input value={comp} onChange={e=>setComp(e.target.value)} placeholder="Your target"/></label></div></div>}{step===2&&<div className="onboarding-fields"><label className="upload-box"><Upload size={17}/><span>{resumeFile?resumeFile.name:"Upload PDF, LaTeX or text resume"}</span><input type="file" accept=".pdf,.tex,.txt" onChange={e=>{const f=e.target.files?.[0];if(f)void readFile(f)}} hidden/></label><label>Or paste your resume<textarea rows={6} value={resumeText} onChange={e=>setResumeText(e.target.value)} placeholder="Your experience, skills and projects"/></label><label>A story worth remembering <small>Optional</small><input value={storyTitle} onChange={e=>setStoryTitle(e.target.value)} placeholder="A project or achievement"/></label><textarea rows={3} value={story} onChange={e=>setStory(e.target.value)} placeholder="What did you do and what changed?"/></div>}{step===3&&<div className="onboarding-fields"><label>Groq API key<input type="password" autoComplete="off" value={groq} onChange={e=>setGroq(e.target.value)} placeholder="For the AI model"/></label><label>Tavily API key<input type="password" autoComplete="off" value={tavily} onChange={e=>setTavily(e.target.value)} placeholder="For job discovery"/></label><label>Voyage API key<input type="password" autoComplete="off" value={voyage} onChange={e=>setVoyage(e.target.value)} placeholder="For knowledge retrieval"/></label><p className="onboarding-note">You can add or update keys at any time in Your search → Connections.</p></div>}</main><footer><button type="button" className="subtle-button" onClick={()=>step>1?setStep(step-1):router.push("/login")}><ArrowLeft size={14}/> Back</button><button type="button" className="dark-button" disabled={busy} onClick={()=>step<3?setStep(step+1):void finish()}>{busy?"Setting up…":step===3?"Enter workspace":"Continue"}{step===3?<Check size={14}/>:<ArrowRight size={14}/>}</button></footer></div></div>
}
