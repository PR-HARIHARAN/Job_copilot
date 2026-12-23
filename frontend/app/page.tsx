"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { LandingView } from "@/components/LandingView";
import { supabase } from "@/lib/supabase";

export default function Home(){
  const router=useRouter();
  const [authenticated,setAuthenticated]=useState<boolean|null>(null);
  useEffect(()=>{const params=new URLSearchParams(window.location.search);if(params.has("code")||params.has("error")){window.location.replace(`/auth/callback${window.location.search}`);return}supabase.auth.getSession().then(({data})=>{const signed=Boolean(data.session);setAuthenticated(signed);if(signed)router.replace("/copilot")})},[router]);
  if(authenticated===null||authenticated)return <div className="workspace-loading">Opening Copilot…</div>;
  return <LandingView/>;
}
