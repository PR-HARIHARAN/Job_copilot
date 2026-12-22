"use client";

import { useEffect, useRef, useState } from "react";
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
  const [uploading, setUploading] = useState(false);
  const [optionalError, setOptionalError] = useState(false);
  const savedExtras = useRef(new Set<string>());

  useEffect(() => {
    let active = true;
    async function loadProfile() {
      const { data, error } = await supabase.auth.getSession();
      if (!active) return;
      if (error) { setError(error.message); return; }
      const user = data.session?.user;
      if (!user) { router.replace("/login"); return; }

      setUserEmail(user.email || "");
      setUserId(user.id);

      const { data: profile, error: profileError } = await supabase
        .from("user_profiles").select("*").eq("user_id", user.id).maybeSingle();
      if (!active) return;
      if (profileError) { setError(profileError.message); return; }
      setRoles((profile?.target_roles || []).join(", "));
      setLocations((profile?.preferred_locations || []).join(", "));
      setYears(profile?.years_experience || 0);
      setComp(profile?.min_compensation || "");
      setResumeText(profile?.resume_text || "");
    }
    void loadProfile().catch(() => { if (active) setError("Could not load setup. Reload to try again."); });
    return () => { active = false; };
  }, [router]);

  async function readFile(file: File) {
    setUploading(true);
    setError("");
    setResumeFile(null);
    try {
      const result = await uploadResumeFile(file);
      setResumeText(result.text);
      setResumeFile(file);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setUploading(false);
    }
  }

  async function finish(skipExtras = false){
    if(!userId)return;
    setBusy(true);setError("");
    try{
      const split=(s:string)=>s.split(",").map(v=>v.trim()).filter(Boolean);
      if (!skipExtras) {
        try {
          const keys={...(groq.trim()?{groq_api_key:groq.trim()}:{}),...(tavily.trim()?{tavily_api_key:tavily.trim()}:{}),...(voyage.trim()?{voyage_api_key:voyage.trim()}: {})};
          if(Object.keys(keys).length) await saveUserKeys(keys);
          if(resumeFile && !savedExtras.current.has("resume")) {
            const filename = resumeFile.name.toLowerCase();
            await createResumeVersion({name:resumeFile.name,extracted_text:resumeText,pdf_file:filename.endsWith(".pdf")?resumeFile:undefined,tex_file:filename.endsWith(".tex")?resumeFile:undefined,set_active:true});
            savedExtras.current.add("resume");
          }
          if(story.trim() && !savedExtras.current.has("story")) {
            await apiFetch("/api/kb",{method:"POST",body:JSON.stringify({title:storyTitle||"Career story",category:"story",content:story})});
            savedExtras.current.add("story");
          }
        } catch (cause) {
          setOptionalError(true);
          setError((cause as Error).message);
          return;
        }
      }
      const {error:profileError}=await supabase.from("user_profiles").upsert({user_id:userId,email:userEmail,target_roles:split(roles),preferred_locations:split(locations),years_experience:years,min_compensation:comp,resume_text:resumeText,onboarding_completed:true,updated_at:new Date().toISOString()});
      if(profileError)throw profileError;
      router.replace("/copilot");
    }catch(cause){setError((cause as Error).message)}finally{setBusy(false)}
  }
  const titles=["What kind of work are you looking for?","Tell us what you’ve done.","Connect your agent."];
  return <div className="onboarding-page"><div className="onboarding-frame"><header><span className="sidebar-wordmark">JobCopilot<span>.</span></span><span>{!userId && !error ? "Loading setup…" : `STEP ${step} OF 3`}</span></header><div className="onboarding-progress"><span style={{width:`${step/3*100}%`}}/></div><main key={step}><div className="welcome-mark">{step===2?<FileText size={17}/>:<Sparkles size={17}/>}</div><h1>{titles[step-1]}</h1><p>{step===1?"Your search starts with the roles and places that matter to you.":step===2?"Your resume and a real career story help the agent make grounded suggestions.":"Add your own API keys now, or connect them later in Your search."}</p>{error&&<div className="chat-error" role="alert">{error}</div>}{step===1&&<div className="onboarding-fields"><label>Target roles<input value={roles} onChange={e=>setRoles(e.target.value)} placeholder="AI Engineer, Backend Engineer"/></label><label>Preferred locations<input value={locations} onChange={e=>setLocations(e.target.value)} placeholder="Remote, Bengaluru"/></label><div className="field-pair"><label>Years of experience<input type="number" min="0" value={years} onChange={e=>setYears(Number(e.target.value))}/></label><label>Minimum compensation<input value={comp} onChange={e=>setComp(e.target.value)} placeholder="Your target"/></label></div></div>}{step===2&&<div className="onboarding-fields"><label className="upload-box"><Upload size={17}/><span>{uploading?"Reading resume…":resumeFile?resumeFile.name:"Upload PDF, LaTeX or text resume"}</span><input type="file" disabled={uploading || busy} accept=".pdf,.tex,.txt" onChange={e=>{const f=e.target.files?.[0];if(f)void readFile(f)}} hidden/></label><label>Or paste your resume<textarea rows={6} value={resumeText} onChange={e=>setResumeText(e.target.value)} placeholder="Your experience, skills and projects"/></label><label>A story worth remembering <small>Optional</small><input value={storyTitle} onChange={e=>setStoryTitle(e.target.value)} placeholder="A project or achievement"/></label><textarea rows={3} value={story} onChange={e=>setStory(e.target.value)} placeholder="What did you do and what changed?"/></div>}{step===3&&<div className="onboarding-fields"><label>Groq API key<input type="password" autoComplete="off" value={groq} onChange={e=>setGroq(e.target.value)} placeholder="For the AI model"/></label><label>Tavily API key<input type="password" autoComplete="off" value={tavily} onChange={e=>setTavily(e.target.value)} placeholder="For job discovery"/></label><label>Voyage API key<input type="password" autoComplete="off" value={voyage} onChange={e=>setVoyage(e.target.value)} placeholder="For knowledge retrieval"/></label><p className="onboarding-note">You can add or update keys at any time in Your search → Connections.</p></div>}</main><footer><button type="button" className="subtle-button" disabled={busy || uploading} onClick={()=>step>1?setStep(step-1):router.push("/login")}><ArrowLeft size={14}/> Back</button>{step===3 && optionalError && <button type="button" className="subtle-button" disabled={busy} onClick={()=>void finish(true)}>Skip optional setup</button>}<button type="button" className="dark-button" disabled={busy || uploading || !userId} onClick={()=>{setError("");if(step<3)setStep(step+1);else void finish()}}>{busy?"Setting up…":step===3?"Enter workspace":"Continue"}{step===3?<Check size={14}/>:<ArrowRight size={14}/>}</button></footer></div></div>
}
