import Link from "next/link";
import { ArrowLeft } from "lucide-react";

export default function NotFound(){return <div className="route-state-page"><span className="sidebar-wordmark">JobCopilot<span>.</span></span><div><span className="auth-kicker">PAGE NOT FOUND</span><h1>That page isn’t here.</h1><p>The link may have changed. Your workspace is still ready.</p><Link className="dark-button" href="/copilot"><ArrowLeft size={14}/> Back to chat</Link></div></div>}
