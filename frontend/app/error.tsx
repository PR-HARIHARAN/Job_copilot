"use client";

import Link from "next/link";
import { useEffect } from "react";
import { ArrowLeft, RotateCcw } from "lucide-react";
import { reportClientError } from "@/lib/telemetry";

export default function ErrorPage({error,reset}:{error:Error&{digest?:string};reset:()=>void}){
  useEffect(()=>{reportClientError("error_boundary",error)},[error]);
  return <div className="route-state-page"><span className="sidebar-wordmark">JobCopilot<span>.</span></span><div><span className="auth-kicker">SOMETHING WENT WRONG</span><h1>Let’s try that again.</h1><p>Your work is safe. Reload this view or return to chat.</p><div className="panel-header-actions"><button className="dark-button" onClick={reset}><RotateCcw size={14}/> Retry</button><Link className="subtle-button" href="/copilot"><ArrowLeft size={14}/> Back to chat</Link></div></div></div>;
}
