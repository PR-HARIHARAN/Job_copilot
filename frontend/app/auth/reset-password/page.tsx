"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Check } from "lucide-react";
import { supabase } from "@/lib/supabase";

export default function ResetPasswordPage(){
  const router=useRouter();
  const [password,setPassword]=useState(""),[confirm,setConfirm]=useState("");
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[done,setDone]=useState(false);
  async function submit(e:React.FormEvent){e.preventDefault();setError("");if(password.length<8){setError("Use at least 8 characters.");return}if(password!==confirm){setError("Passwords do not match.");return}setBusy(true);const {error}=await supabase.auth.updateUser({password});setBusy(false);if(error){setError(error.message);return}setDone(true);setTimeout(()=>router.replace("/copilot"),1100)}
  return <div className="auth-page auth-reset"><div className="auth-card"><Link href="/" className="sidebar-wordmark">JobCopilot<span>.</span></Link><div style={{height:30}}/><span className="auth-card-eyebrow">ACCOUNT SECURITY</span><h2>{done?"Password updated.":"Choose a new password."}</h2><p>{done?"Taking you back to your workspace.":"Use a strong password you haven’t used before."}</p>{error&&<div className="chat-error" role="alert">{error}</div>}{done?<div className="panel-notice"><Check size={14}/> Password saved</div>:<form className="auth-form" onSubmit={submit}><label>New password<input type="password" required minLength={8} autoComplete="new-password" value={password} onChange={e=>setPassword(e.target.value)}/></label><label>Confirm password<input type="password" required minLength={8} autoComplete="new-password" value={confirm} onChange={e=>setConfirm(e.target.value)}/></label><button className="auth-submit" disabled={busy} type="submit">{busy?"Saving…":"Update password"}<ArrowRight size={14}/></button></form>}<Link href="/login" className="auth-back">Back to sign in</Link></div></div>
}
