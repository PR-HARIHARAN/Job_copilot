"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArrowRight, Eye, EyeOff, Github } from "lucide-react";
import { supabase } from "@/lib/supabase";

type Mode="signin"|"signup"|"forgot";
export default function LoginPage() {
  return <Suspense fallback={<div className="workspace-loading" role="status">Opening account access...</div>}>
    <AccountAccess />
  </Suspense>;
}

function AccountAccess(){
  const router=useRouter();
  const requestedMode = useSearchParams().get("mode");
  const mode: Mode = requestedMode === "signup" || requestedMode === "forgot" ? requestedMode : "signin";
  function setMode(next: Mode) {
    setError("");
    setNotice("");
    setShow(false);
    setPassword("");
    setConfirm("");
    window.history.replaceState(null, "", next === "signin" ? "/login" : "/login?mode=" + next);
  }
  const [email,setEmail]=useState(""),[password,setPassword]=useState(""),[name,setName]=useState(""),[confirm,setConfirm]=useState("");
  const [show,setShow]=useState(false),[busy,setBusy]=useState(false);
  const [error,setError]=useState(""),[notice,setNotice]=useState("");
  useEffect(()=>{supabase.auth.getSession().then(async({data})=>{if(!data.session?.user)return;const {data:profile}=await supabase.from("user_profiles").select("onboarding_completed").eq("user_id",data.session.user.id).maybeSingle();router.replace(profile?.onboarding_completed?"/copilot":"/onboarding")})},[router]);
  async function submit(e:React.FormEvent){e.preventDefault();setError("");setNotice("");setBusy(true);try{
    if(mode==="forgot"){const {error}=await supabase.auth.resetPasswordForEmail(email.trim(),{redirectTo:`${window.location.origin}/auth/reset-password`});if(error)throw error;setNotice("Check your inbox for a reset link.");return}
    if(mode==="signup"){if(password.length<8)throw new Error("Use at least 8 characters.");if(password!==confirm)throw new Error("Passwords do not match.");const {data,error}=await supabase.auth.signUp({email:email.trim(),password,options:{data:{full_name:name.trim()},emailRedirectTo:`${window.location.origin}/auth/callback`}});if(error)throw error;if(data.session)router.replace("/onboarding");else setNotice("Check your inbox to confirm your email.");return}
    const {data,error}=await supabase.auth.signInWithPassword({email:email.trim(),password});if(error)throw error;if(data.user){const {data:profile}=await supabase.from("user_profiles").select("onboarding_completed").eq("user_id",data.user.id).maybeSingle();router.replace(profile?.onboarding_completed?"/copilot":"/onboarding")}
  }catch(cause){setError((cause as Error).message)}finally{setBusy(false)}}
  async function github(){setError("");const {error}=await supabase.auth.signInWithOAuth({provider:"github",options:{redirectTo:`${window.location.origin}/auth/callback`,scopes:"read:user repo"}});if(error)setError(error.message)}
  return <div className="auth-page"><div className="auth-layout"><div className="auth-story"><Link href="/" className="sidebar-wordmark">JobCopilot<span>.</span></Link><div><span className="auth-kicker">YOUR NEXT MOVE STARTS HERE</span><h1>Find the work worth doing.</h1><p>One calm place to discover roles, prepare applications, and keep your search moving.</p></div><div className="auth-story-footer">A thoughtful copilot for the work ahead.</div></div><div className="auth-form-wrap"><div className="auth-card"><span className="auth-card-eyebrow">WELCOME TO COPILOT</span><h2>{mode==="signin"?"Good to have you back.":mode==="signup"?"Create your workspace.":"Reset your password."}</h2><p>{mode==="forgot"?"We’ll email you a secure reset link.":"Your job search, organized around you."}</p>{mode!=="forgot"&&<div className="segmented auth-tabs" role="group" aria-label="Account access"><button type="button" className={mode==="signin"?"is-active":""} disabled={busy} aria-pressed={mode==="signin"} onClick={()=>setMode("signin")}>Sign in</button><button type="button" className={mode==="signup"?"is-active":""} disabled={busy} aria-pressed={mode==="signup"} onClick={()=>setMode("signup")}>Create account</button></div>}{error&&<div className="chat-error" role="alert">{error}</div>}{notice&&<div className="panel-notice" role="status">{notice}</div>}<form onSubmit={submit} className="auth-form">{mode==="signup"&&<label>Your name<input autoComplete="name" value={name} onChange={e=>setName(e.target.value)} placeholder="Your name"/></label>}<label>Email address<input type="email" required autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="you@example.com"/></label>{mode!=="forgot"&&<label>Password<div className="password-field"><input type={show?"text":"password"} required autoComplete={mode==="signup"?"new-password":"current-password"} value={password} onChange={e=>setPassword(e.target.value)} placeholder="Your password"/><button type="button" aria-label={show?"Hide password":"Show password"} onClick={()=>setShow(!show)}>{show?<EyeOff size={15}/>:<Eye size={15}/>}</button></div></label>}{mode==="signup"&&<label>Confirm password<input type="password" required autoComplete="new-password" value={confirm} onChange={e=>setConfirm(e.target.value)} placeholder="Repeat password"/></label>}{mode==="signin"&&<button type="button" className="auth-text-button" disabled={busy} onClick={()=>setMode("forgot")}>Forgot password?</button>}<button className="auth-submit" type="submit" disabled={busy}>{busy?"Please wait…":mode==="signin"?"Sign in":mode==="signup"?"Create account":"Send reset link"}<ArrowRight size={15}/></button></form>{mode==="forgot"?<button type="button" className="auth-text-button" disabled={busy} onClick={()=>setMode("signin")}>Back to sign in</button>:<><div className="auth-divider"><span>or continue with</span></div><button className="auth-github" type="button" onClick={()=>void github()}><Github size={16}/> Continue with GitHub</button></>}</div></div></div></div>
}
