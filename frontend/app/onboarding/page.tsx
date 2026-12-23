"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Briefcase,
  Check,
  CheckCircle2,
  Cpu,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Github,
  HardDrive,
  KeyRound,
  Mail,
  Plus,
  Radio,
  Rocket,
  Search,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { WaveBars, type WaveBarsAnimation } from "@/components/ui/wave-bars";
import { GitHubProfilePreview, GitHubRepoOption } from "@/components/GitHubPreview";
import { supabase } from "@/lib/supabase";
import {
  apiFetch,
  connectGitHubAndListRepos,
  fetchGroqModels,
  getGitHubStatus,
  getMasterResume,
  getUserKeys,
  prefillMasterResume,
  saveMasterResume,
  saveUserKeys,
  streamGitHubImport,
  testUserKey,
  type GitHubRepo,
  type GroqModelOption,
  type KeyTestProvider,
  type UserKeysStatus,
  type UserKeysUpdatePayload,
} from "@/lib/api";

const TOTAL_STEPS = 9;

const DEFAULT_GROQ_MODELS: GroqModelOption[] = [
  {
    id: "openai/gpt-oss-20b",
    label: "OpenAI GPT-OSS 20B",
    tag: "Higher Free Limit · Recommended",
    summary: "Lighter & faster — uses fewer tokens per turn so you avoid free-tier limit errors.",
    higher_limit: true,
    context_window: 131072,
  },
  {
    id: "qwen/qwen3.8-27b",
    label: "Qwen 3.8 27B",
    tag: "Higher Throughput",
    summary: "Fast compact reasoning model with strong structured output for job workflows.",
    higher_limit: true,
    context_window: 131072,
  },
  {
    id: "openai/gpt-oss-120b",
    label: "OpenAI GPT-OSS 120B",
    tag: "Best Quality",
    summary: "Deepest reasoning for tricky resumes & tailored answers (~8K tokens/min free limit).",
    higher_limit: false,
    context_window: 131072,
  },
];

function waveForStep(step: number, busy: boolean): WaveBarsAnimation {
  if (busy) return "think";
  if (step === 1) return "plan";
  if (step === 2) return "think";
  if (step === 3 || step === 4) return "search";
  if (step === 5) return "read";
  if (step === 6) return "process";
  if (step === 7) return "ping";
  return "upload";
}

interface SimpleStepGuide {
  title: string;
  subtitle: string;
  badge: "Required" | "Recommended";
  plainWhy: string;
  conceptTitle?: string;
  conceptText?: string;
  freeTier: string;
  howTo: string[];
  linkLabel: string;
  linkUrl: string;
}

const KEY_STEP_GUIDES: Record<number, SimpleStepGuide> = {
  2: {
    title: "Your Agent's AI Brain (Groq)",
    subtitle: "Your agent requires an LLM to read jobs, match skills, and write answers",
    badge: "Required",
    plainWhy:
      "Every AI agent needs a language model (LLM) to think, compare job requirements with your profile, and draft answers. Groq hosts fast open-source models for free.",
    freeTier: "100% Free Developer Plan on Groq (no credit card needed).",
    howTo: [
      "Sign in on Groq Console using GitHub or Google.",
      "Click Create API Key and paste the key (starts with gsk_) below.",
    ],
    linkLabel: "Get Free Groq Key",
    linkUrl: "https://console.groq.com/keys",
  },
  3: {
    title: "Search LinkedIn & X.com (Apify)",
    subtitle: "Find hiring posts and links shared by founders on social media",
    badge: "Recommended",
    plainWhy:
      "Many startups post urgent openings directly on LinkedIn and X.com before using job sites. Your agent needs Apify to search LinkedIn and X.com posts and read application links inside comments.",
    freeTier: "$5/month in free Apify credits (plenty for daily post searches).",
    howTo: [
      "Create a free Apify account and open Settings -> API & Integrations.",
      "Copy your Personal API Token (starts with apify_api_) and paste it below.",
    ],
    linkLabel: "Get Free Apify Token",
    linkUrl: "https://console.apify.com/settings/integrations",
  },
  4: {
    title: "Web Search for Jobs (Tavily)",
    subtitle: "Your agent needs web search to discover open jobs every day",
    badge: "Required",
    plainWhy:
      "Your agent needs web search to scan company career boards (Greenhouse, Lever, Ashby) for fresh openings and read the full job description cleanly.",
    freeTier: "1,000 free web searches every month.",
    howTo: [
      "Sign up at Tavily Home and confirm your email.",
      "Copy your default API Key (starts with tvly-) and paste it below.",
    ],
    linkLabel: "Get Free Tavily Key",
    linkUrl: "https://app.tavily.com/home",
  },
  5: {
    title: "Help Your Agent Understand Context (Voyage AI)",
    subtitle: "Your agent needs embeddings to connect your experience to the job",
    badge: "Required",
    plainWhy:
      "Keywords alone miss great matches. Your agent needs to understand the real context of your work when it reads a new job description.",
    conceptTitle: "What is an Embedding? (Simple explanation)",
    conceptText:
      "An embedding turns sentences into a smart number map based on meaning. So if a job asks for 'backend APIs' and your project says 'FastAPI services', your agent still knows they match.",
    freeTier: "200 Million free tokens on signup.",
    howTo: [
      "Open Voyage AI Dashboard and click API Keys.",
      "Create a new key (starts with pa-) and paste it below.",
    ],
    linkLabel: "Get Free Voyage AI Key",
    linkUrl: "https://dashboard.voyageai.com/api-keys",
  },
  6: {
    title: "Permanent Memory for Your Agent (Upstash Vector)",
    subtitle: "Give your agent a permanent Vector Database to remember what you built",
    badge: "Required",
    plainWhy:
      "Your agent needs permanent memory so every project, GitHub repo, and career story you add stays stored safely for every future job.",
    conceptTitle: "What is a Vector Database?",
    conceptText:
      "Think of a Vector DB as your agent's long-term memory locker organized by meaning. Whenever you open a new job, your agent searches this locker to pull out your most relevant projects and stories.",
    freeTier: "Free serverless tier with your own private isolated database.",
    howTo: [
      "Open Upstash Console and click Create Index.",
      "Choose Custom (Dense) with 512 Dimensions, Cosine distance, and No built-in embedding model.",
      "Copy both the REST URL and REST Token below.",
    ],
    linkLabel: "Create Free Upstash DB",
    linkUrl: "https://console.upstash.com/vector",
  },
  7: {
    title: "Daily Job Alerts via Email (Resend)",
    subtitle: "Receive your top matched jobs and Copilot links every morning at 9:00 AM IST",
    badge: "Recommended",
    plainWhy:
      "You need daily morning alerts at 9:00 AM IST so you can apply early without opening the app every hour. Connect your free Resend account to receive a clean daily email digest.",
    freeTier: "3,000 free emails/month via Resend.",
    howTo: [
      "Sign up at Resend, open API Keys -> Create API Key (re_...).",
      "Verify your domain under Domains (or use onboarding@resend.dev to test sending to your own signup email).",
    ],
    linkLabel: "Open Resend Dashboard",
    linkUrl: "https://resend.com/api-keys",
  },
  8: {
    title: "Free Cloud Storage for Resumes (S3)",
    subtitle: "Store your tailored A4 PDF resumes safely in your own free cloud bucket",
    badge: "Recommended",
    plainWhy:
      "Every tailored resume PDF is saved privately so you can preview and download it anytime. Connect a free S3-compatible bucket (like Backblaze B2 — 10 GB free forever, no credit card needed).",
    conceptTitle: "Best Free S3 Options (No Credit Card)",
    conceptText:
      "Backblaze B2 gives 10 GB free forever without a credit card for private buckets. Tigris (5 GB free) and Cloudflare R2 (10 GB free, card required) also work cleanly.",
    freeTier: "Backblaze B2: 10 GB free storage forever + free downloads up to 3x stored size.",
    howTo: [
      "Sign up free at Backblaze B2 -> Buckets -> Create a Bucket (Private, lowercase name like job-copilot-resumes).",
      "Copy the Endpoint URL on your bucket card (e.g. https://s3.us-east-005.backblazeb2.com).",
      "Go to App Keys -> Add a New Application Key (do NOT use the Master Application Key — B2 blocks it from S3). Give Read & Write access and copy keyID (005...) and applicationKey (K005...).",
    ],
    linkLabel: "Open Backblaze B2 Free",
    linkUrl: "https://www.backblaze.com/sign-up/cloud-storage",
  },
};

export default function OnboardingPage() {
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [userId, setUserId] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string>("");

  // Step 1: Role & City Tiles
  const [roles, setRoles] = useState<string[]>([
    "AI Engineer Intern",
    "Software Development Intern",
  ]);
  const [roleDraft, setRoleDraft] = useState("");
  const [locations, setLocations] = useState<string[]>([
    "Bangalore",
    "Chennai",
    "Hyderabad",
    "Remote",
  ]);
  const [locationDraft, setLocationDraft] = useState("");
  const [yearsExp, setYearsExp] = useState(0);
  const [minComp, setMinComp] = useState("₹25,000/month");

  // Steps 2–7: Personal BYOK API Keys + Groq Model
  const [keyStatus, setKeyStatus] = useState<UserKeysStatus | null>(null);
  const [showSecret, setShowSecret] = useState(false);

  const [groqKey, setGroqKey] = useState("");
  const [groqModel, setGroqModel] = useState("openai/gpt-oss-20b");
  const userPickedModelRef = useRef(false);
  const [groqModels, setGroqModels] = useState<GroqModelOption[]>(DEFAULT_GROQ_MODELS);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsVerifiedLive, setModelsVerifiedLive] = useState(false);
  const [modelFetchError, setModelFetchError] = useState<string | null>(null);
  const [testingStep, setTestingStep] = useState<number | null>(null);
  const [testResults, setTestResults] = useState<
    Record<number, { ok: boolean; message: string }>
  >({});

  const [apifyToken, setApifyToken] = useState("");
  const [tavilyKey, setTavilyKey] = useState("");
  const [voyageKey, setVoyageKey] = useState("");
  const [upstashUrl, setUpstashUrl] = useState("");
  const [upstashToken, setUpstashToken] = useState("");
  const [resendKey, setResendKey] = useState("");
  const [fromEmail, setFromEmail] = useState("");
  const [s3EndpointUrl, setS3EndpointUrl] = useState("");
  const [s3Bucket, setS3Bucket] = useState("");
  const [s3Region, setS3Region] = useState("auto");
  const [s3AccessKeyId, setS3AccessKeyId] = useState("");
  const [s3SecretAccessKey, setS3SecretAccessKey] = useState("");

  // Step 8: Resume PDF + GitHub Projects + Knowledge Stories
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const [hasMasterResume, setHasMasterResume] = useState(false);
  const [uploadingResume, setUploadingResume] = useState(false);
  const [resumeStatusText, setResumeStatusText] = useState<string | null>(null);

  const [ghConnected, setGhConnected] = useState(false);
  const [ghUsername, setGhUsername] = useState("");
  const [ghRepos, setGhRepos] = useState<GitHubRepo[]>([]);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [selectedRepos, setSelectedRepos] = useState<Record<string, boolean>>({});
  const [repoNotes, setRepoNotes] = useState<Record<string, string>>({});
  const [importingRepos, setImportingRepos] = useState(false);
  const [importStatus, setImportStatus] = useState<string | null>(null);

  const [storyTitle, setStoryTitle] = useState("");
  const [storyCategory, setStoryCategory] = useState<"project" | "failure" | "story" | "skill">("story");
  const [storyContent, setStoryContent] = useState("");
  const [savingStory, setSavingStory] = useState(false);
  const [savedStories, setSavedStories] = useState<Array<{ title: string; category: string }>>([]);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      if (!data.user) {
        router.replace("/login");
        return;
      }
      setUserId(data.user.id);
      const email = data.user.email || "";
      setUserEmail(email);

      supabase
        .from("user_profiles")
        .select(
          "target_roles, preferred_locations, years_experience, min_compensation, github_username"
        )
        .eq("user_id", data.user.id)
        .maybeSingle()
        .then(({ data: profile }) => {
          if (!profile) return;
          if (profile.target_roles?.length) setRoles(profile.target_roles);
          if (profile.preferred_locations?.length) setLocations(profile.preferred_locations);
          if (typeof profile.years_experience === "number") setYearsExp(profile.years_experience);
          if (profile.min_compensation) setMinComp(profile.min_compensation);
          if (profile.github_username) setGhUsername(profile.github_username);
        });

      getUserKeys()
        .then((status) => {
          setKeyStatus(status);
          if (status.groq_model && !userPickedModelRef.current) {
            setGroqModel(status.groq_model);
          }
          if (status.upstash_vector_rest_url) setUpstashUrl(status.upstash_vector_rest_url);
          if (status.from_email) setFromEmail(status.from_email);
          if (status.s3_endpoint_url) setS3EndpointUrl(status.s3_endpoint_url);
          if (status.s3_bucket) setS3Bucket(status.s3_bucket);
          if (status.s3_region) setS3Region(status.s3_region);
          if (status.keys.groq_api_key.configured) {
            loadModelsForKey("");
          }
        })
        .catch((err: Error) => setError(err.message));

      getMasterResume()
        .then((res) => {
          if (res.has_master_cv) {
            setHasMasterResume(true);
            setResumeStatusText(`Saved (${res.name})`);
          }
        })
        .catch(() => {});

      getGitHubStatus()
        .then((st) => {
          setGhConnected(st.connected);
          if (st.github_username) setGhUsername(st.github_username);
          if (st.connected) {
            setLoadingRepos(true);
            connectGitHubAndListRepos({})
              .then((repoRes) => {
                setGhRepos(repoRes.repos || []);
              })
              .catch(() => {})
              .finally(() => setLoadingRepos(false));
          }
        })
        .catch(() => {});
    });
  }, [router]);

  // Auto-check Groq models right after the user pastes a new Groq key
  useEffect(() => {
    const trimmed = groqKey.trim();
    if (!trimmed.startsWith("gsk_") || trimmed.length < 20) return;
    const timer = setTimeout(() => {
      loadModelsForKey(trimmed);
    }, 400);
    return () => clearTimeout(timer);
  }, [groqKey]);

  async function loadModelsForKey(rawKey: string) {
    setLoadingModels(true);
    setModelFetchError(null);
    try {
      const res = await fetchGroqModels(rawKey);
      if (res.models?.length) {
        setGroqModels(res.models);
        setModelsVerifiedLive(true);
        setGroqModel((prev) => {
          if (userPickedModelRef.current && prev) return prev;
          if (prev && res.models.some((m) => m.id === prev)) return prev;
          return res.recommended_model || res.models[0].id;
        });
      }
    } catch (err) {
      setModelsVerifiedLive(false);
      setModelFetchError(err instanceof Error ? err.message : "Could not load live Groq models.");
    } finally {
      setLoadingModels(false);
    }
  }

  const verificationRevisions = useRef<Record<number, number>>({});

  function clearStepTestResult(targetStep: number) {
    verificationRevisions.current[targetStep] = (verificationRevisions.current[targetStep] ?? 0) + 1;
    setTestResults((prev) => {
      if (!prev[targetStep]) return prev;
      const next = { ...prev };
      delete next[targetStep];
      return next;
    });
  }

  function connectionFields(targetStep: number): UserKeysUpdatePayload {
    const payload: UserKeysUpdatePayload = {};
    if (targetStep === 2) {
      if (groqKey.trim()) payload.groq_api_key = groqKey.trim();
      if (groqModel.trim()) payload.groq_model = groqModel.trim();
    }
    if (targetStep === 3 && apifyToken.trim()) payload.apify_api_token = apifyToken.trim();
    if (targetStep === 4 && tavilyKey.trim()) payload.tavily_api_key = tavilyKey.trim();
    if (targetStep === 5 && voyageKey.trim()) payload.voyage_api_key = voyageKey.trim();
    if (targetStep === 6) {
      if (upstashUrl.trim()) payload.upstash_vector_rest_url = upstashUrl.trim();
      if (upstashToken.trim()) payload.upstash_vector_rest_token = upstashToken.trim();
    }
    if (targetStep === 7) {
      if (resendKey.trim() || keyStatus?.keys.resend_api_key.configured) payload.email_provider = "resend";
      if (resendKey.trim()) payload.resend_api_key = resendKey.trim();
      if (fromEmail.trim()) payload.from_email = fromEmail.trim();
    }
    if (targetStep === 8) {
      if (s3EndpointUrl.trim()) payload.s3_endpoint_url = s3EndpointUrl.trim();
      if (s3Bucket.trim()) payload.s3_bucket = s3Bucket.trim();
      if (s3Region.trim() && (s3EndpointUrl.trim() || keyStatus?.s3_endpoint_url)) payload.s3_region = s3Region.trim();
      if (s3AccessKeyId.trim()) payload.s3_access_key_id = s3AccessKeyId.trim();
      if (s3SecretAccessKey.trim()) payload.s3_secret_access_key = s3SecretAccessKey.trim();
    }
    return payload;
  }

  async function handleTestStepApi(targetStep: number) {
    const providerMap: Record<number, KeyTestProvider> = {
      2: "groq",
      3: "apify",
      4: "tavily",
      5: "voyage",
      6: "upstash",
      7: "resend",
      8: "s3",
    };
    const provider = providerMap[targetStep];
    if (!provider) return;

    const revision = verificationRevisions.current[targetStep] ?? 0;
    setTestingStep(targetStep);
    setError(null);
    try {
      const res = await testUserKey({
        ...connectionFields(targetStep),
        provider,
      });

      if ((verificationRevisions.current[targetStep] ?? 0) !== revision) return;
      setTestResults((prev) => ({
        ...prev,
        [targetStep]: { ok: res.ok, message: res.message },
      }));

      if (targetStep === 2 && res.models?.length) {
        setGroqModels(res.models);
        setModelsVerifiedLive(true);
        setModelFetchError(null);
        setGroqModel((prev) => {
          if (userPickedModelRef.current && prev) return prev;
          if (prev && res.models!.some((m) => m.id === prev)) return prev;
          return res.recommended_model || res.models![0].id;
        });
      }
    } catch (err) {
      if ((verificationRevisions.current[targetStep] ?? 0) !== revision) return;
      setTestResults((prev) => ({
        ...prev,
        [targetStep]: {
          ok: false,
          message: err instanceof Error ? err.message : "API check failed.",
        },
      }));
    } finally {
      setTestingStep(null);
    }
  }

  function addRoleTiles(raw?: string) {
    const src = raw ?? roleDraft;
    const items = src
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && !roles.includes(s));
    if (items.length) setRoles((prev) => [...prev, ...items]);
    setRoleDraft("");
  }

  function addLocationTiles(raw?: string) {
    const src = raw ?? locationDraft;
    const items = src
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && !locations.includes(s));
    if (items.length) setLocations((prev) => [...prev, ...items]);
    setLocationDraft("");
  }

  async function saveProfile(completed: boolean, overrideRoles?: string[], overrideLocations?: string[]) {
    if (!userId) return;
    const { error: upsertErr } = await supabase.from("user_profiles").upsert({
      user_id: userId,
      email: userEmail,
      target_roles: overrideRoles ?? roles,
      preferred_locations: overrideLocations ?? locations,
      years_experience: Number(yearsExp) || 0,
      min_compensation: minComp.trim(),
      onboarding_completed: completed,
    });
    if (upsertErr) throw new Error(upsertErr.message);
  }

  async function handleNext(skipCurrent = false) {
    if (testingStep === step || (!skipCurrent && verificationRequired)) return;
    setError(null);
    setShowSecret(false);

    if (step === 1) {
      const extraRoles = roleDraft
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s && !roles.includes(s));
      const finalRoles = [...roles, ...extraRoles];
      if (extraRoles.length) {
        setRoles(finalRoles);
        setRoleDraft("");
      }

      const extraLocs = locationDraft
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s && !locations.includes(s));
      const finalLocations = [...locations, ...extraLocs];
      if (extraLocs.length) {
        setLocations(finalLocations);
        setLocationDraft("");
      }

      if (finalRoles.length === 0) {
        setError("Add at least one job role (type a role and press comma or Enter).");
        return;
      }

      setLoading(true);
      try {
        await saveProfile(false, finalRoles, finalLocations);
        setStep(2);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not save your preferences.");
      } finally {
        setLoading(false);
      }
      return;
    }

    if (step >= 2 && step <= 8) {
      if (!skipCurrent) {
        const payload = connectionFields(step);

        if (Object.keys(payload).length > 0) {
          setLoading(true);
          try {
            const updated = await saveUserKeys(payload);
            setKeyStatus(updated);
          } catch (err) {
            setError(
              err instanceof Error
                ? err.message
                : "Could not save this setting. Try again or skip for now."
            );
            setLoading(false);
            return;
          }
          setLoading(false);
        }
      }
      if (step === 2) setGroqKey("");
      if (step === 3) setApifyToken("");
      if (step === 4) setTavilyKey("");
      if (step === 5) setVoyageKey("");
      if (step === 6) setUpstashToken("");
      if (step === 7) setResendKey("");
      if (step === 8) {
        setS3AccessKeyId("");
        setS3SecretAccessKey("");
      }
      if (skipCurrent) clearStepTestResult(step);
      setStep((s) => Math.min(TOTAL_STEPS, s + 1));
      return;
    }

    await finishOnboarding(skipCurrent ? "/" : "/resume");
  }

  async function handleUploadResumePdf(file: File) {
    setError(null);
    setUploadingResume(true);
    setResumeStatusText("Reading your PDF resume...");
    try {
      const parsed = await prefillMasterResume(file);
      const saved = await saveMasterResume({
        name: "Master Resume",
        theme: "engineeringresumes",
        data: parsed.data,
      });
      setHasMasterResume(true);
      setResumeStatusText(
        `Saved ${saved.resume.name} (${saved.page_count} page RenderCV PDF built!)`
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not read PDF (make sure Groq API key is added in Step 2). You can set it up in Resume Studio later."
      );
      setResumeStatusText(null);
    } finally {
      setUploadingResume(false);
    }
  }

  async function handleConnectGithubUsername() {
    if (!ghUsername.trim()) return;
    setError(null);
    setLoadingRepos(true);
    try {
      const res = await connectGitHubAndListRepos({ github_username: ghUsername.trim() });
      setGhConnected(true);
      setGhUsername(res.github_username);
      setGhRepos(res.repos || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load repositories.");
    } finally {
      setLoadingRepos(false);
    }
  }

  async function handleImportSelectedRepos() {
    const picked = ghRepos.filter((r) => selectedRepos[r.full_name]);
    if (picked.length === 0) {
      setError("Select at least one GitHub repository first.");
      return;
    }
    setError(null);
    setImportingRepos(true);
    setImportStatus(`Starting import of ${picked.length} repo(s)...`);
    try {
      await streamGitHubImport(
        {
          github_username: ghUsername || undefined,
          repos: picked.map((r) => ({
            full_name: r.full_name,
            name: r.name,
            html_url: r.html_url,
            description: r.description,
            language: r.language,
            topics: r.topics,
            user_notes: repoNotes[r.full_name] || "",
          })),
        },
        (evt) => {
          setImportStatus(evt.message);
        }
      );
      setImportStatus(`Saved ${picked.length} project(s) into your Knowledge Base!`);
      setSelectedRepos({});
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not import GitHub repos right now (check Voyage AI + Upstash Vector keys)."
      );
      setImportStatus(null);
    } finally {
      setImportingRepos(false);
    }
  }

  async function handleAddStory() {
    if (!storyContent.trim()) {
      setError("Write a short description of your story before saving.");
      return;
    }
    setError(null);
    setSavingStory(true);
    const titleToSave = storyTitle.trim() || "Career Story";
    try {
      await apiFetch("/api/kb", {
        method: "POST",
        body: JSON.stringify({
          title: titleToSave,
          category: storyCategory,
          content: storyContent.trim(),
        }),
      });
      setSavedStories((prev) => [{ title: titleToSave, category: storyCategory }, ...prev]);
      setStoryTitle("");
      setStoryContent("");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not save story (make sure Voyage AI + Upstash keys are added)."
      );
    } finally {
      setSavingStory(false);
    }
  }

  async function finishOnboarding(destination: "/" | "/resume") {
    if (!userId) return;
    setLoading(true);
    setError(null);
    try {
      await saveProfile(true);
      if (storyContent.trim()) {
        await apiFetch("/api/kb", {
          method: "POST",
          body: JSON.stringify({
            title: storyTitle.trim() || "Career Story",
            category: storyCategory,
            content: storyContent.trim(),
          }),
        }).catch(() => {});
      }
      router.replace(destination);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not finish setup.");
    } finally {
      setLoading(false);
    }
  }

  function isCurrentStepConfigured(): boolean {
    if (!keyStatus) return false;
    if (step === 2) return keyStatus.keys.groq_api_key.configured || Boolean(groqKey.trim());
    if (step === 3) return keyStatus.keys.apify_api_token.configured || Boolean(apifyToken.trim());
    if (step === 4) return keyStatus.keys.tavily_api_key.configured || Boolean(tavilyKey.trim());
    if (step === 5) return keyStatus.keys.voyage_api_key.configured || Boolean(voyageKey.trim());
    if (step === 6) {
      return (
        (Boolean(keyStatus.upstash_vector_rest_url) &&
          keyStatus.keys.upstash_vector_rest_token.configured) ||
        (Boolean(upstashUrl.trim()) && Boolean(upstashToken.trim()))
      );
    }
    if (step === 7) return keyStatus.keys.resend_api_key.configured || Boolean(resendKey.trim());
    if (step === 8) {
      return (
        (Boolean(keyStatus.s3_bucket) &&
          Boolean(keyStatus.keys.s3_access_key_id?.configured) &&
          Boolean(keyStatus.keys.s3_secret_access_key?.configured)) ||
        (Boolean(s3Bucket.trim()) &&
          Boolean(s3AccessKeyId.trim()) &&
          Boolean(s3SecretAccessKey.trim()))
      );
    }
    return false;
  }

  function renderStepIcon() {
    switch (step) {
      case 1:
        return <Briefcase className="h-5 w-5 text-[var(--action-ink)]" />;
      case 2:
        return <Cpu className="h-5 w-5 text-[var(--action-ink)]" />;
      case 3:
        return <Radio className="h-5 w-5 text-[var(--action-ink)]" />;
      case 4:
        return <Search className="h-5 w-5 text-[var(--action-ink)]" />;
      case 5:
        return <Sparkles className="h-5 w-5 text-[var(--action-ink)]" />;
      case 6:
        return <Database className="h-5 w-5 text-[var(--action-ink)]" />;
      case 7:
        return <Mail className="h-5 w-5 text-[var(--action-ink)]" />;
      case 8:
        return <HardDrive className="h-5 w-5 text-[var(--action-ink)]" />;
      default:
        return <Rocket className="h-5 w-5 text-[var(--action-ink)]" />;
    }
  }

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [step]);

  const progressPct = Math.round((step / TOTAL_STEPS) * 100);
  const verificationRequired = testResults[step]?.ok === false
    || (step === 6 && testResults[step]?.ok !== true);
  const guide = KEY_STEP_GUIDES[step];
  const groqKeyPresent = Boolean(
    groqKey.trim() || keyStatus?.keys.groq_api_key.configured
  );
  const selectedRepoCount = Object.values(selectedRepos).filter(Boolean).length;

  return (
    <div className="onboarding-page">
      <div className="onboarding-frame">
        <div className="onboarding-header">
          <div className="sidebar-wordmark mb-5">JobCopilot<span>.</span></div>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--action)]">
                {renderStepIcon()}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <p className="origin-mono-label text-[10px] text-originDeep">
                    Step {step} of {TOTAL_STEPS}
                  </p>
                  <WaveBars
                    animation={waveForStep(
                      step,
                      loading || loadingModels || testingStep === step || uploadingResume || importingRepos
                    )}
                    bars={6}
                    barWidth={2.5}
                    gap={2}
                    minHeight={4}
                    maxHeight={13}
                    size={22}
                    color="var(--agent)"
                    label="Setup status"
                  />
                </div>
                <p className="text-xs text-originSlate">
                  {userEmail || "Quick account setup"}
                </p>
              </div>
            </div>

            {step > 1 && (
              <button
                type="button"
                onClick={() => finishOnboarding("/")}
                disabled={loading}
                className="min-h-[38px] rounded-full px-3 text-xs font-medium text-originSlate hover:bg-[var(--surface-high)] hover:text-originInk"
              >
                Finish later
              </button>
            )}
          </div>

          <div className="onboarding-progress" role="progressbar" aria-label="Onboarding setup progress" aria-valuenow={progressPct}>
            <span style={{ width: `${progressPct}%` }} />
          </div>
        </div>

        <main className="onboarding-content" aria-label="Setup step">
          {/* STEP 1: Roles & Cities with instant comma tiles */}
          {step === 1 && (
            <div className="onboarding-step">
              <div>
                <h1 className="font-sans text-2xl font-normal tracking-tight text-originInk sm:text-3xl">
                  What jobs should your agent look for?
                </h1>
                <p className="mt-1.5 text-sm leading-relaxed text-originSubtle">
                  Type a role or city and press comma <strong>,</strong> or{" "}
                  <strong>Enter</strong> to add it as a tile.
                </p>
              </div>

              {/* Roles Tile Input */}
              <div className="space-y-2 rounded-2xl border border-originMist bg-[var(--surface-high)] p-4">
                <label
                  htmlFor="onboarding-role-input"
                  className="origin-mono-label block text-[10px] text-originDeep"
                >
                  Target Roles &amp; Skills
                </label>
                {roles.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {roles.map((r) => (
                      <span
                        key={r}
                        className="inline-flex items-center gap-1.5 rounded-full bg-[var(--action)] px-3.5 py-1.5 text-xs font-medium text-[var(--action-ink)] shadow-sm"
                      >
                        {r}
                        <button
                          type="button"
                          onClick={() => setRoles((prev) => prev.filter((item) => item !== r))}
                          aria-label={`Remove ${r}`}
                          className="rounded-full p-0.5 text-[var(--action-ink)] hover:bg-[var(--surface-high)] hover:text-[var(--action-ink)]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex gap-2">
                  <input
                    id="onboarding-role-input"
                    name="roleDraft"
                    type="text"
                    value={roleDraft}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val.includes(",")) {
                        addRoleTiles(val);
                      } else {
                        setRoleDraft(val);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === ",") {
                        e.preventDefault();
                        addRoleTiles();
                      }
                    }}
                    placeholder="Type a role (e.g. AI Intern) and press ,"
                    className="min-h-[44px] min-w-0 flex-1 rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
                  />
                  <button
                    type="button"
                    onClick={() => addRoleTiles()}
                    className="origin-pill inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-full border border-originSlate/25 bg-[var(--surface-high)] px-4 text-xs font-medium text-originDeep hover:border-originDeep"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add
                  </button>
                </div>
              </div>

              {/* Locations Tile Input */}
              <div className="space-y-2 rounded-2xl border border-originMist bg-[var(--surface-high)] p-4">
                <label
                  htmlFor="onboarding-location-input"
                  className="origin-mono-label block text-[10px] text-originDeep"
                >
                  Preferred Locations
                </label>
                {locations.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {locations.map((loc) => (
                      <span
                        key={loc}
                        className="inline-flex items-center gap-1.5 rounded-full border border-originMist bg-[var(--action-wash)] px-3.5 py-1.5 text-xs font-medium text-originDeep"
                      >
                        {loc}
                        <button
                          type="button"
                          onClick={() =>
                            setLocations((prev) => prev.filter((item) => item !== loc))
                          }
                          aria-label={`Remove ${loc}`}
                          className="rounded-full p-0.5 text-originSlate hover:bg-[var(--surface-high)] hover:text-originInk"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex gap-2">
                  <input
                    id="onboarding-location-input"
                    name="locationDraft"
                    type="text"
                    value={locationDraft}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val.includes(",")) {
                        addLocationTiles(val);
                      } else {
                        setLocationDraft(val);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === ",") {
                        e.preventDefault();
                        addLocationTiles();
                      }
                    }}
                    placeholder="Type a city (e.g. Remote) and press ,"
                    className="min-h-[44px] min-w-0 flex-1 rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
                  />
                  <button
                    type="button"
                    onClick={() => addLocationTiles()}
                    className="origin-pill inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-full border border-originSlate/25 bg-[var(--surface-high)] px-4 text-xs font-medium text-originDeep hover:border-originDeep"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="onboarding-exp"
                    className="origin-mono-label mb-1.5 block text-originSlate"
                  >
                    Years Experience
                  </label>
                  <input
                    id="onboarding-exp"
                    name="yearsExp"
                    type="number"
                    min={0}
                    max={30}
                    value={yearsExp}
                    onChange={(e) => setYearsExp(Number(e.target.value))}
                    className="min-h-[46px] w-full rounded-2xl border border-originSlate/30 bg-[var(--surface-high)] px-4 py-2.5 text-sm text-originInk tabular-nums outline-none focus:border-originDeep"
                  />
                </div>
                <div>
                  <label
                    htmlFor="onboarding-comp"
                    className="origin-mono-label mb-1.5 block text-originSlate"
                  >
                    Min Pay / Stipend
                  </label>
                  <input
                    id="onboarding-comp"
                    name="minComp"
                    type="text"
                    value={minComp}
                    onChange={(e) => setMinComp(e.target.value)}
                    placeholder="₹25,000/month or $120k"
                    className="min-h-[46px] w-full rounded-2xl border border-originSlate/30 bg-[var(--surface-high)] px-4 py-2.5 text-sm text-originInk outline-none focus:border-originDeep"
                  />
                </div>
              </div>
            </div>
          )}

          {/* STEPS 2–8: Simple-English One-by-One Key Walkthrough */}
          {step >= 2 && step <= 8 && guide && (
            <div key={step} className="onboarding-step">
              <div>
                <div className="mb-1.5 flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                      guide.badge === "Required"
                        ? "bg-[var(--action)] text-[var(--action-ink)]"
                        : "bg-[#20382e] text-originSuccess"
                    }`}
                  >
                    {guide.badge}
                  </span>
                  {isCurrentStepConfigured() && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#20382e] px-2.5 py-0.5 text-[11px] font-medium text-originSuccess">
                      <CheckCircle2 className="h-3.5 w-3.5" /> Saved
                    </span>
                  )}
                </div>
                <h1 className="font-sans text-2xl font-normal tracking-tight text-originInk sm:text-3xl">
                  {guide.title}
                </h1>
                <p className="mt-1 text-sm text-originSubtle">{guide.subtitle}</p>
              </div>

              <details className="onboarding-disclosure">
                <summary>Provider setup instructions</summary>
                <div className="onboarding-disclosure-body">
                  <div className="space-y-3">
                    <div>
                      <p className="origin-mono-label text-[10px] text-originDeep">
                        Why Your Agent Needs This
                      </p>
                      <p className="mt-1 text-xs leading-relaxed text-originInk sm:text-sm">
                        {guide.plainWhy}
                      </p>
                    </div>

                    {guide.conceptTitle && guide.conceptText && (
                      <div className="rounded-xl border border-originMist/80 bg-[var(--action-wash)] p-3">
                        <p className="text-xs font-semibold text-originDeep">{guide.conceptTitle}</p>
                        <p className="mt-1 text-xs leading-relaxed text-originInk">
                          {guide.conceptText}
                        </p>
                      </div>
                    )}

                    <div className="border-t border-originMist/80 pt-2.5">
                      <p className="origin-mono-label text-[10px] text-originSuccess">
                        Free Plan &amp; Quick Steps
                      </p>
                      <p className="mt-1 text-xs font-medium text-originSubtle">{guide.freeTier}</p>
                      <ol className="mt-1.5 list-inside list-decimal space-y-1 text-xs text-originSubtle">
                        {guide.howTo.map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                      </ol>
                      <a
                        href={guide.linkUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-2.5 inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-originSlate/25 bg-originCanvas px-4 py-1.5 text-xs font-semibold text-originDeep hover:border-originDeep"
                      >
                        {guide.linkLabel} <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  </div>
                </div>
              </details>

              <div className="space-y-3">
                {/* Step 2: Groq Key + Model Selector */}
                {step === 2 && (
                  <div className="space-y-4">
                    <div>
                      <label
                        htmlFor="onboarding-groq-key"
                        className="origin-mono-label mb-1.5 block text-originSlate"
                      >
                        Groq API Key (gsk_...)
                      </label>
                      <div className="relative">
                        <KeyRound className="pointer-events-none absolute left-4 top-3.5 h-4 w-4 text-originSlate" />
                        <input
                          id="onboarding-groq-key"
                          name="groqKey"
                          type={showSecret ? "text" : "password"}
                          autoComplete="new-password"
                          value={groqKey}
                          onChange={(e) => {
                            setGroqKey(e.target.value);
                            clearStepTestResult(2);
                          }}
                          placeholder={
                            keyStatus?.keys.groq_api_key.configured
                              ? `Saved (${keyStatus.keys.groq_api_key.masked}) — paste to replace`
                              : "gsk_..."
                          }
                          className="min-h-[46px] w-full rounded-2xl border border-originSlate/30 bg-[var(--surface-high)] py-2.5 pl-11 pr-12 text-sm text-originInk outline-none focus:border-originDeep"
                        />
                        <button
                          type="button"
                          onClick={() => setShowSecret((p) => !p)}
                          aria-label={showSecret ? "Hide key" : "Show key"}
                          className="absolute right-2 top-1.5 flex h-9 w-9 items-center justify-center rounded-full text-originSlate hover:bg-originCanvas hover:text-originInk"
                        >
                          {showSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>

                    <details className="onboarding-disclosure">
                      <summary>Default AI model <span className="text-originSubtle">· {groqModel || "Choose a model"}</span></summary>
                      <div className="onboarding-disclosure-body space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="text-xs font-semibold text-originInk">
                              Choose Your Default AI Model
                            </p>
                            <p className="text-[11px] text-originSubtle">
                              Tip: Pick a lighter model marked{" "}
                              <strong className="text-originDeep">Higher Limit</strong> so your agent runs smoothly on Groq&apos;s free plan.
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => loadModelsForKey(groqKey.trim())}
                            disabled={loadingModels || (!groqKey.trim() && !groqKeyPresent)}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-originSlate/25 bg-originCanvas px-3 text-[11px] font-medium text-originDeep hover:border-originDeep disabled:opacity-50"
                          >
                            {loadingModels ? (
                              <>
                                <WaveBars
                                  animation="search"
                                  bars={5}
                                  barWidth={2}
                                  gap={1.5}
                                  minHeight={4}
                                  maxHeight={11}
                                  size={18}
                                  color="var(--agent)"
                                  label="Checking models"
                                />
                                Loading...
                              </>
                            ) : modelsVerifiedLive ? (
                              "Refresh Live Models"
                            ) : (
                              "Load Models from Key"
                            )}
                          </button>
                        </div>

                        {modelFetchError && (
                          <p className="rounded-xl bg-[#3a3023] px-3 py-2 text-[11px] font-medium text-originWarn">
                            {modelFetchError}
                          </p>
                        )}

                        <div className="grid max-h-64 gap-2 overflow-y-auto pr-1">
                          {groqModels.map((m) => {
                            const selected = groqModel === m.id;
                            return (
                              <button
                                key={m.id}
                                type="button"
                                onClick={() => {
                                  userPickedModelRef.current = true;
                                  setGroqModel(m.id);
                                  clearStepTestResult(2);
                                }}
                                className={`flex w-full items-start justify-between gap-3 rounded-2xl border p-3 text-left transition ${
                                  selected
                                    ? "border-[var(--action-line)] bg-[var(--action-wash)] shadow-sm"
                                    : "border-originMist bg-[var(--surface-high)] hover:border-originCerulean"
                                }`}
                              >
                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-xs font-semibold text-originInk">
                                      {m.label}
                                    </span>
                                    <span
                                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                        m.higher_limit
                                          ? "bg-[#20382e] text-originSuccess"
                                          : "bg-originCanvas text-originSubtle border border-originMist"
                                      }`}
                                    >
                                      {m.tag}
                                    </span>
                                  </div>
                                  <p className="text-[11px] text-originSubtle">{m.summary}</p>
                                  <p className="font-mono text-[10px] text-originSlate">{m.id}</p>
                                </div>
                                <span
                                  className={`mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                                    selected
                                      ? "border-originDeep bg-[var(--action)] text-[var(--action-ink)]"
                                      : "border-originSlate/40 bg-[var(--surface-high)]"
                                  }`}
                                >
                                  {selected && <Check className="h-3 w-3" />}
                                </span>
                              </button>
                            );
                          })}
                        </div>

                        <div className="pt-1">
                          <label
                            htmlFor="onboarding-custom-groq-model"
                            className="mb-1 block text-[11px] font-medium text-originSlate"
                          >
                            Selected Model ID (or type any Groq model ID)
                          </label>
                          <input
                            id="onboarding-custom-groq-model"
                            name="groqModel"
                            type="text"
                            value={groqModel}
                            onChange={(e) => {
                              userPickedModelRef.current = true;
                              setGroqModel(e.target.value);
                              clearStepTestResult(2);
                            }}
                            className="min-h-[40px] w-full rounded-xl border border-originSlate/25 bg-originCanvas px-3.5 font-mono text-xs text-originInk outline-none focus:border-originDeep"
                          />
                        </div>
                      </div>
                    </details>
                  </div>
                )}

                {/* Step 3: Apify Token (right after Groq) */}
                {step === 3 && (
                  <div>
                    <label
                      htmlFor="onboarding-apify-key"
                      className="origin-mono-label mb-1.5 block text-originSlate"
                    >
                      Apify Personal API Token
                    </label>
                    <div className="relative">
                      <KeyRound className="pointer-events-none absolute left-4 top-3.5 h-4 w-4 text-originSlate" />
                      <input
                        id="onboarding-apify-key"
                        name="apifyToken"
                        type={showSecret ? "text" : "password"}
                          autoComplete="new-password"
                        value={apifyToken}
                        onChange={(e) => {
                          setApifyToken(e.target.value);
                          clearStepTestResult(3);
                        }}
                        placeholder={
                          keyStatus?.keys.apify_api_token.configured
                            ? `Saved (${keyStatus.keys.apify_api_token.masked}) — paste to replace`
                            : "apify_api_..."
                        }
                        className="min-h-[46px] w-full rounded-2xl border border-originSlate/30 bg-[var(--surface-high)] py-2.5 pl-11 pr-12 text-sm text-originInk outline-none focus:border-originDeep"
                      />
                      <button
                        type="button"
                        onClick={() => setShowSecret((p) => !p)}
                        aria-label={showSecret ? "Hide token" : "Show token"}
                        className="absolute right-2 top-1.5 flex h-9 w-9 items-center justify-center rounded-full text-originSlate hover:bg-originCanvas hover:text-originInk"
                      >
                        {showSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                )}

                {/* Step 4: Tavily Web Search Key */}
                {step === 4 && (
                  <div>
                    <label
                      htmlFor="onboarding-tavily-key"
                      className="origin-mono-label mb-1.5 block text-originSlate"
                    >
                      Tavily API Key (tvly-...)
                    </label>
                    <div className="relative">
                      <KeyRound className="pointer-events-none absolute left-4 top-3.5 h-4 w-4 text-originSlate" />
                      <input
                        id="onboarding-tavily-key"
                        name="tavilyKey"
                        type={showSecret ? "text" : "password"}
                          autoComplete="new-password"
                        value={tavilyKey}
                        onChange={(e) => {
                          setTavilyKey(e.target.value);
                          clearStepTestResult(4);
                        }}
                        placeholder={
                          keyStatus?.keys.tavily_api_key.configured
                            ? `Saved (${keyStatus.keys.tavily_api_key.masked}) — paste to replace`
                            : "tvly-..."
                        }
                        className="min-h-[46px] w-full rounded-2xl border border-originSlate/30 bg-[var(--surface-high)] py-2.5 pl-11 pr-12 text-sm text-originInk outline-none focus:border-originDeep"
                      />
                      <button
                        type="button"
                        onClick={() => setShowSecret((p) => !p)}
                        aria-label={showSecret ? "Hide key" : "Show key"}
                        className="absolute right-2 top-1.5 flex h-9 w-9 items-center justify-center rounded-full text-originSlate hover:bg-originCanvas hover:text-originInk"
                      >
                        {showSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                )}

                {/* Step 5: Voyage AI Embeddings Key */}
                {step === 5 && (
                  <div>
                    <label
                      htmlFor="onboarding-voyage-key"
                      className="origin-mono-label mb-1.5 block text-originSlate"
                    >
                      Voyage AI API Key (pa-...)
                    </label>
                    <div className="relative">
                      <KeyRound className="pointer-events-none absolute left-4 top-3.5 h-4 w-4 text-originSlate" />
                      <input
                        id="onboarding-voyage-key"
                        name="voyageKey"
                        type={showSecret ? "text" : "password"}
                          autoComplete="new-password"
                        value={voyageKey}
                        onChange={(e) => {
                          setVoyageKey(e.target.value);
                          clearStepTestResult(5);
                        }}
                        placeholder={
                          keyStatus?.keys.voyage_api_key.configured
                            ? `Saved (${keyStatus.keys.voyage_api_key.masked}) — paste to replace`
                            : "pa-..."
                        }
                        className="min-h-[46px] w-full rounded-2xl border border-originSlate/30 bg-[var(--surface-high)] py-2.5 pl-11 pr-12 text-sm text-originInk outline-none focus:border-originDeep"
                      />
                      <button
                        type="button"
                        onClick={() => setShowSecret((p) => !p)}
                        aria-label={showSecret ? "Hide key" : "Show key"}
                        className="absolute right-2 top-1.5 flex h-9 w-9 items-center justify-center rounded-full text-originSlate hover:bg-originCanvas hover:text-originInk"
                      >
                        {showSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                )}

                {/* Step 6: Upstash Vector DB */}
                {step === 6 && (
                  <div className="space-y-3">
                    <div>
                      <label
                        htmlFor="onboarding-upstash-url"
                        className="origin-mono-label mb-1.5 block text-originSlate"
                      >
                        Upstash Vector URL (512 Dimensions · Cosine)
                      </label>
                      <input
                        id="onboarding-upstash-url"
                        name="upstashUrl"
                        type="url"
                        value={upstashUrl}
                        onChange={(e) => {
                          setUpstashUrl(e.target.value);
                          clearStepTestResult(6);
                        }}
                        placeholder="https://your-index.upstash.io"
                        className="min-h-[46px] w-full rounded-2xl border border-originSlate/30 bg-[var(--surface-high)] px-4 py-2.5 text-sm text-originInk outline-none focus:border-originDeep"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="onboarding-upstash-token"
                        className="origin-mono-label mb-1.5 block text-originSlate"
                      >
                        Upstash Vector Token
                      </label>
                      <div className="relative">
                        <KeyRound className="pointer-events-none absolute left-4 top-3.5 h-4 w-4 text-originSlate" />
                        <input
                          id="onboarding-upstash-token"
                          name="upstashToken"
                          type={showSecret ? "text" : "password"}
                          autoComplete="new-password"
                          value={upstashToken}
                          onChange={(e) => {
                            setUpstashToken(e.target.value);
                            clearStepTestResult(6);
                          }}
                          placeholder={
                            keyStatus?.keys.upstash_vector_rest_token.configured
                              ? `Saved (${keyStatus.keys.upstash_vector_rest_token.masked}) — paste to replace`
                              : "ABcDEF..."
                          }
                          className="min-h-[46px] w-full rounded-2xl border border-originSlate/30 bg-[var(--surface-high)] py-2.5 pl-11 pr-12 text-sm text-originInk outline-none focus:border-originDeep"
                        />
                        <button
                          type="button"
                          onClick={() => setShowSecret((p) => !p)}
                          aria-label={showSecret ? "Hide token" : "Show token"}
                          className="absolute right-2 top-1.5 flex h-9 w-9 items-center justify-center rounded-full text-originSlate hover:bg-originCanvas hover:text-originInk"
                        >
                          {showSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Step 7: Resend Daily Alerts ONLY + Clear Verified Sender Example */}
                {step === 7 && (
                  <div className="space-y-3">
                    <div>
                      <label
                        htmlFor="onboarding-resend-key"
                        className="origin-mono-label mb-1.5 block text-originSlate"
                      >
                        Resend API Key (re_...)
                      </label>
                      <div className="relative">
                        <KeyRound className="pointer-events-none absolute left-4 top-3.5 h-4 w-4 text-originSlate" />
                        <input
                          id="onboarding-resend-key"
                          name="resendKey"
                          type={showSecret ? "text" : "password"}
                          autoComplete="new-password"
                          value={resendKey}
                          onChange={(e) => {
                            setResendKey(e.target.value);
                            clearStepTestResult(7);
                          }}
                          placeholder={
                            keyStatus?.keys.resend_api_key.configured
                              ? `Saved (${keyStatus.keys.resend_api_key.masked}) — paste to replace`
                              : "re_..."
                          }
                          className="min-h-[46px] w-full rounded-2xl border border-originSlate/30 bg-[var(--surface-high)] py-2.5 pl-11 pr-12 text-sm text-originInk outline-none focus:border-originDeep"
                        />
                        <button
                          type="button"
                          onClick={() => setShowSecret((p) => !p)}
                          aria-label={showSecret ? "Hide key" : "Show key"}
                          className="absolute right-2 top-1.5 flex h-9 w-9 items-center justify-center rounded-full text-originSlate hover:bg-originCanvas hover:text-originInk"
                        >
                          {showSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="onboarding-from-email"
                        className="origin-mono-label mb-1.5 block text-originSlate"
                      >
                        Verified Sender Email
                      </label>
                      <input
                        id="onboarding-from-email"
                        name="fromEmail"
                        type="text"
                        value={fromEmail}
                        onChange={(e) => {
                          setFromEmail(e.target.value);
                          clearStepTestResult(7);
                        }}
                        placeholder="JobCopilot <alerts@yourdomain.com>"
                        className="min-h-[46px] w-full rounded-2xl border border-originSlate/30 bg-[var(--surface-high)] px-4 py-2.5 text-sm text-originInk outline-none focus:border-originDeep"
                      />
                      <div className="mt-2 rounded-xl border border-originMist bg-[var(--surface-high)] p-3 text-xs text-originSubtle space-y-1">
                        <p className="font-semibold text-originDeep">Examples for Verified Sender:</p>
                        <p>
                          • <strong>With your own domain verified in Resend:</strong>{" "}
                          <code className="rounded bg-originCanvas px-1.5 py-0.5 text-[11px] text-originInk">
                            JobCopilot &lt;alerts@hariharan.dev&gt;
                          </code>
                        </p>
                        <p>
                          • <strong>Testing without a custom domain yet:</strong>{" "}
                          <code className="rounded bg-originCanvas px-1.5 py-0.5 text-[11px] text-originInk">
                            JobCopilot &lt;onboarding@resend.dev&gt;
                          </code>{" "}
                          (delivers only to your Resend account email)
                        </p>
                      </div>
                    </div>

                    <p className="flex items-center gap-1.5 text-[11px] text-originSlate">
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-originSuccess" />
                      All keys are encrypted and private to your account.
                    </p>
                  </div>
                )}

                {/* Step 8: Free S3 Cloud Storage (Backblaze B2 / Tigris / R2) */}
                {step === 8 && (
                  <div className="space-y-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor="onboarding-s3-endpoint"
                          className="origin-mono-label mb-1.5 block text-originSlate"
                        >
                          S3 Endpoint URL
                        </label>
                        <input
                          id="onboarding-s3-endpoint"
                          name="s3EndpointUrl"
                          type="url"
                          value={s3EndpointUrl}
                          onChange={(e) => {
                            setS3EndpointUrl(e.target.value);
                            clearStepTestResult(8);
                          }}
                          placeholder="https://s3.us-west-004.backblazeb2.com"
                          className="min-h-[46px] w-full rounded-2xl border border-originSlate/30 bg-[var(--surface-high)] px-4 py-2.5 text-sm text-originInk outline-none focus:border-originDeep"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="onboarding-s3-bucket"
                          className="origin-mono-label mb-1.5 block text-originSlate"
                        >
                          Bucket Name
                        </label>
                        <input
                          id="onboarding-s3-bucket"
                          name="s3Bucket"
                          type="text"
                          value={s3Bucket}
                          onChange={(e) => {
                            setS3Bucket(e.target.value);
                            clearStepTestResult(8);
                          }}
                          placeholder="job-copilot-resumes"
                          className="min-h-[46px] w-full rounded-2xl border border-originSlate/30 bg-[var(--surface-high)] px-4 py-2.5 text-sm text-originInk outline-none focus:border-originDeep"
                        />
                      </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor="onboarding-s3-key-id"
                          className="origin-mono-label mb-1.5 block text-originSlate"
                        >
                          Access Key ID (keyID)
                        </label>
                        <input
                          id="onboarding-s3-key-id"
                          name="s3AccessKeyId"
                          autoComplete="off"
                          type="text"
                          value={s3AccessKeyId}
                          onChange={(e) => {
                            setS3AccessKeyId(e.target.value);
                            clearStepTestResult(8);
                          }}
                          placeholder={
                            keyStatus?.keys.s3_access_key_id?.configured
                              ? `Saved (${keyStatus.keys.s3_access_key_id.masked}) — paste to replace`
                              : "005xxxxxxxxxxxx0000000001"
                          }
                          className="min-h-[46px] w-full rounded-2xl border border-originSlate/30 bg-[var(--surface-high)] px-4 py-2.5 text-sm text-originInk outline-none focus:border-originDeep"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="onboarding-s3-secret"
                          className="origin-mono-label mb-1.5 block text-originSlate"
                        >
                          Secret Access Key (applicationKey)
                        </label>
                        <div className="relative">
                          <KeyRound className="pointer-events-none absolute left-4 top-3.5 h-4 w-4 text-originSlate" />
                          <input
                            id="onboarding-s3-secret"
                            name="s3SecretAccessKey"
                            autoComplete="new-password"
                            type={showSecret ? "text" : "password"}
                            value={s3SecretAccessKey}
                            onChange={(e) => {
                              setS3SecretAccessKey(e.target.value);
                              clearStepTestResult(8);
                            }}
                            placeholder={
                              keyStatus?.keys.s3_secret_access_key?.configured
                                ? `Saved (${keyStatus.keys.s3_secret_access_key.masked}) — paste to replace`
                                : "K005xxxxxxxxxxxx..."
                            }
                            className="min-h-[46px] w-full rounded-2xl border border-originSlate/30 bg-[var(--surface-high)] py-2.5 pl-11 pr-12 text-sm text-originInk outline-none focus:border-originDeep"
                          />
                          <button
                            type="button"
                            onClick={() => setShowSecret((p) => !p)}
                            aria-label={showSecret ? "Hide key" : "Show key"}
                            className="absolute right-2 top-1.5 flex h-9 w-9 items-center justify-center rounded-full text-originSlate hover:bg-originCanvas hover:text-originInk"
                          >
                            {showSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                          </button>
                        </div>
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="onboarding-s3-region"
                        className="origin-mono-label mb-1.5 block text-originSlate"
                      >
                        Region (Optional — Auto-Detected for Backblaze &amp; R2)
                      </label>
                      <input
                        id="onboarding-s3-region"
                        name="s3Region"
                        type="text"
                        value={s3Region}
                        onChange={(e) => {
                          setS3Region(e.target.value);
                          clearStepTestResult(8);
                        }}
                        placeholder="auto"
                        className="min-h-[44px] w-full rounded-2xl border border-originSlate/30 bg-[var(--surface-high)] px-4 py-2 text-sm text-originInk outline-none focus:border-originDeep"
                      />
                    </div>
                  </div>
                )}

                {/* Live API Connection Check Bar for Steps 2–8 */}
                <div className="rounded-2xl border border-originMist bg-[var(--surface-high)] p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-originInk">
                        Verify This API Key
                      </p>
                      <p className="text-[11px] text-originSubtle">
                        {step === 7
                          ? "Sending-only keys may send a test email to your account."
                          : "Check the connection using the entered credentials or your saved credentials."}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleTestStepApi(step)}
                      disabled={loading || testingStep !== null}
                      className="origin-pill inline-flex min-h-[40px] items-center gap-2 rounded-full border border-originDeep/30 bg-originCanvas px-4 text-xs font-semibold text-originDeep hover:border-originDeep disabled:opacity-50"
                    >
                      {testingStep === step ? (
                        <>
                          <WaveBars
                            animation="ping"
                            bars={5}
                            barWidth={2}
                            gap={1.5}
                            minHeight={4}
                            maxHeight={12}
                            size={18}
                            color="var(--agent)"
                            label="Testing API"
                          />
                          Testing API...
                        </>
                      ) : (
                        <>
                          <ShieldCheck className="h-4 w-4 text-originDeep" />
                          Test API Connection
                        </>
                      )}
                    </button>
                  </div>

                  {testResults[step] && (
                    <div
                      role={testResults[step].ok ? "status" : "alert"}
                      className={`flex items-start gap-2 rounded-xl border px-3 py-2.5 text-xs font-medium ${
                        testResults[step].ok
                          ? "border-[#426653] bg-[#20382e] text-originSuccess"
                          : "border-[#68404a] bg-[#42272d] text-originDanger"
                      }`}
                    >
                      {testResults[step].ok ? (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                      ) : (
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      )}
                      <span>{testResults[step].message}</span>
                    </div>
                  )}
                  {verificationRequired && (
                    <p id="onboarding-verification-hint" className="text-xs text-originSubtle">
                      {testResults[step]?.ok === false
                        ? "Update the connection and test again, or choose Skip for now."
                        : "Test this Upstash index before saving it, or choose Skip for now."}
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* STEP 9: Resume Upload + GitHub Projects + Knowledge Stories */}
          {step === 9 && (
            <div className="onboarding-step">
              <div>
                <h1 className="font-sans text-2xl font-normal tracking-tight text-originInk sm:text-3xl">
                  Add your Resume, GitHub Projects &amp; Stories
                </h1>
                <p className="mt-1 text-sm text-originSubtle">
                  Everything here feeds your agent&apos;s permanent memory so it tailors resumes and answers like you wrote them.
                </p>
              </div>

              <details className="onboarding-disclosure">
                <summary>Review connections</summary>
                <div className="onboarding-disclosure-body">
                  {/* Quick API Connection Summary Chips */}
                  <div className="onboarding-connection-summary flex flex-wrap gap-1.5 rounded-2xl border border-originMist bg-[var(--surface-high)] p-3">
                    {[
                      { s: 2, label: "Groq LLM", ok: Boolean(keyStatus?.keys.groq_api_key.configured || groqKey.trim()) },
                      { s: 3, label: "Apify", ok: Boolean(keyStatus?.keys.apify_api_token.configured || apifyToken.trim()) },
                      { s: 4, label: "Tavily", ok: Boolean(keyStatus?.keys.tavily_api_key.configured || tavilyKey.trim()) },
                      { s: 5, label: "Voyage", ok: Boolean(keyStatus?.keys.voyage_api_key.configured || voyageKey.trim()) },
                      {
                        s: 6,
                        label: "Upstash DB",
                        ok: Boolean(
                          (keyStatus?.upstash_vector_rest_url && keyStatus?.keys.upstash_vector_rest_token.configured) ||
                            (upstashUrl.trim() && upstashToken.trim())
                        ),
                      },
                      { s: 7, label: "Resend", ok: Boolean(keyStatus?.keys.resend_api_key.configured || resendKey.trim()) },
                      {
                        s: 8,
                        label: "S3 Storage",
                        ok: Boolean(
                          (keyStatus?.s3_bucket && keyStatus?.keys.s3_access_key_id?.configured) ||
                            (s3Bucket.trim() && s3AccessKeyId.trim() && s3SecretAccessKey.trim())
                        ),
                      },
                    ].map((item) => {
                      const tested = testResults[item.s];
                      return (
                        <button
                          key={item.s}
                          type="button"
                          onClick={() => setStep(item.s)}
                          className={`inline-flex min-h-[30px] items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition ${
                            tested?.ok
                              ? "border-[#426653] bg-[#20382e] text-originSuccess"
                              : item.ok
                              ? "border-originMist bg-originCanvas text-originDeep hover:border-originDeep"
                              : "border-[#695536] bg-[#3a3023] text-originWarn hover:border-originWarn"
                          }`}
                        >
                          {tested?.ok ? (
                            <CheckCircle2 className="h-3 w-3" />
                          ) : item.ok ? (
                            <Check className="h-3 w-3" />
                          ) : (
                            <AlertCircle className="h-3 w-3" />
                          )}
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </details>

              {/* 1. Resume PDF Upload */}
              <div className="rounded-2xl border border-originMist bg-[var(--surface-high)] p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="origin-mono-label text-[10px] text-originDeep">
                      1. Your Master Resume (PDF)
                    </p>
                    <p className="text-xs text-originSubtle">
                      Upload your current resume PDF — we&apos;ll extract your details cleanly into Resume Studio.
                    </p>
                  </div>
                  {hasMasterResume && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#20382e] px-2.5 py-0.5 text-[11px] font-medium text-originSuccess">
                      <CheckCircle2 className="h-3.5 w-3.5" /> Ready
                    </span>
                  )}
                </div>

                <input
                  ref={pdfInputRef}
                  type="file"
                  accept=".pdf"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleUploadResumePdf(file);
                  }}
                />
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => pdfInputRef.current?.click()}
                    disabled={uploadingResume}
                    className="origin-pill inline-flex min-h-[44px] items-center gap-2 rounded-full border border-originDeep/30 bg-originCanvas px-4 text-xs font-semibold text-originDeep hover:border-originDeep disabled:opacity-50"
                  >
                    {uploadingResume ? (
                      <WaveBars
                        animation="upload"
                        bars={5}
                        barWidth={2}
                        gap={1.5}
                        minHeight={4}
                        maxHeight={12}
                        size={18}
                        color="var(--agent)"
                        label="Uploading resume"
                      />
                    ) : (
                      <Upload className="h-4 w-4" />
                    )}
                    {uploadingResume
                      ? "Extracting Resume..."
                      : hasMasterResume
                      ? "Replace Resume PDF"
                      : "Upload Resume PDF"}
                  </button>
                  {resumeStatusText && (
                    <span className="text-xs font-medium text-originSuccess">
                      {resumeStatusText}
                    </span>
                  )}
                </div>
              </div>

              <details className="onboarding-disclosure">
                <summary>GitHub projects {ghConnected && ghUsername && <span className="text-originSubtle">· @{ghUsername}</span>}</summary>
                <div className="onboarding-disclosure-body">
                  {/* 2. GitHub Projects Picker */}
                  <div className="onboarding-projects rounded-2xl border border-originMist bg-[var(--surface-high)] p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="origin-mono-label flex items-center gap-1.5 text-[10px] text-originDeep">
                          <Github className="h-3.5 w-3.5" /> 2. Your GitHub Projects
                        </p>
                        <p className="text-xs text-originSubtle">
                          Pick repositories so your agent can summarize your READMEs and save them into your memory.
                        </p>
                      </div>
                    </div>
                    {ghConnected && ghUsername && (
                      <GitHubProfilePreview username={ghUsername} repoCount={ghRepos.length} />
                    )}

                    {!ghConnected || ghRepos.length === 0 ? (
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <input
                          id="onboarding-gh-user"
                          name="ghUsername"
                          type="text"
                          value={ghUsername}
                          onChange={(e) => setGhUsername(e.target.value)}
                          placeholder="Enter GitHub username (e.g. octocat)"
                          className="min-h-[44px] flex-1 rounded-full border border-originSlate/25 bg-originCanvas px-4 text-sm text-originInk outline-none focus:border-originDeep"
                        />
                        <button
                          type="button"
                          onClick={handleConnectGithubUsername}
                          disabled={loadingRepos || !ghUsername.trim()}
                          className="origin-pill inline-flex min-h-[44px] items-center justify-center gap-2 rounded-full bg-[var(--action)] px-5 text-xs font-semibold text-[var(--action-ink)] hover:bg-[var(--action-hover)] disabled:opacity-50"
                        >
                          {loadingRepos ? (
                            <>
                              <WaveBars
                                animation="search"
                                bars={5}
                                barWidth={2}
                                gap={1.5}
                                minHeight={4}
                                maxHeight={12}
                                size={18}
                                color="var(--action-ink)"
                                label="Loading repos"
                              />
                              Loading...
                            </>
                          ) : (
                            <>
                              <Github className="h-4 w-4" /> Load GitHub Repos
                            </>
                          )}
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        <div className="repo-list onboarding-repo-list" tabIndex={0} role="region" aria-label="GitHub repositories">
                          {ghRepos.map((repo) => {
                            const checked = Boolean(selectedRepos[repo.full_name]);
                            return (
                              <GitHubRepoOption
                                key={repo.full_name}
                                repo={repo}
                                checked={checked}
                                onChange={(selected) =>
                                  setSelectedRepos((prev) => ({ ...prev, [repo.full_name]: selected }))
                                }
                              >
                                {checked && (
                                  <input
                                    type="text"
                                    value={repoNotes[repo.full_name] || ""}
                                    onChange={(e) =>
                                      setRepoNotes((prev) => ({
                                        ...prev,
                                        [repo.full_name]: e.target.value,
                                      }))
                                    }
                                    placeholder="Optional note: impact, users, latency improvement..."
                                    className="mt-2 min-h-[38px] w-full rounded-xl border border-originSlate/25 bg-[var(--surface-high)] px-3 text-xs text-originInk outline-none focus:border-originDeep"
                                  />
                                )}
                              </GitHubRepoOption>
                            );
                          })}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={handleImportSelectedRepos}
                            disabled={importingRepos || selectedRepoCount === 0}
                            className="origin-pill inline-flex min-h-[42px] items-center gap-2 rounded-full bg-[var(--action)] px-4 text-xs font-semibold text-[var(--action-ink)] hover:bg-[var(--action-hover)] disabled:opacity-50"
                          >
                            {importingRepos ? (
                              <>
                                <WaveBars
                                  animation="process"
                                  bars={5}
                                  barWidth={2}
                                  gap={1.5}
                                  minHeight={4}
                                  maxHeight={12}
                                  size={18}
                                  color="var(--action-ink)"
                                  label="Importing projects"
                                />
                                Importing...
                              </>
                            ) : (
                              `Save ${selectedRepoCount} Selected Repo(s)`
                            )}
                          </button>
                          {importStatus && (
                            <span className="text-xs font-medium text-originDeep">{importStatus}</span>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </details>

              <details className="onboarding-disclosure">
                <summary>Knowledge stories</summary>
                <div className="onboarding-disclosure-body">
                  <div className="rounded-2xl border border-originMist bg-[var(--surface-high)] p-4 space-y-3">
                    <div>
                      <p className="origin-mono-label text-[10px] text-originDeep">
                        3. Add Stories to Your Knowledge Base
                      </p>
                      <p className="text-xs text-originSubtle">
                        Share a quick story about a tough bug you fixed, an architecture trade-off, or a project win.
                      </p>
                    </div>

                    {savedStories.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {savedStories.map((st, idx) => (
                          <span
                            key={idx}
                            className="inline-flex items-center gap-1 rounded-full bg-[#20382e] px-3 py-1 text-[11px] font-medium text-originSuccess"
                          >
                            <CheckCircle2 className="h-3 w-3" /> {st.title} ({st.category})
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="grid gap-2 sm:grid-cols-3">
                      <select
                        aria-label="Story category"
                        value={storyCategory}
                        onChange={(e) =>
                          setStoryCategory(
                            e.target.value as "project" | "failure" | "story" | "skill"
                          )
                        }
                        className="min-h-[42px] rounded-xl border border-originSlate/25 bg-originCanvas px-3 text-xs font-medium text-originInk outline-none focus:border-originDeep"
                      >
                        <option value="story">General Story</option>
                        <option value="failure">Failure &amp; Fix Story</option>
                        <option value="project">Project Highlight</option>
                        <option value="skill">Core Skill Proof</option>
                      </select>
                      <input
                        id="onboarding-story-title"
                        name="storyTitle"
                        type="text"
                        value={storyTitle}
                        onChange={(e) => setStoryTitle(e.target.value)}
                        placeholder="Story title (e.g. Fixed RAG latency spike)"
                        className="min-h-[42px] rounded-xl border border-originSlate/25 bg-originCanvas px-3.5 text-sm text-originInk outline-none focus:border-originDeep sm:col-span-2"
                      />
                    </div>

                    <textarea
                      id="onboarding-story-content"
                      name="storyContent"
                      value={storyContent}
                      onChange={(e) => setStoryContent(e.target.value)}
                      placeholder="What broke, what you tried, how you solved it, and what result you achieved..."
                      className="min-h-[84px] w-full rounded-xl border border-originSlate/25 bg-originCanvas p-3 text-sm text-originInk outline-none focus:border-originDeep"
                    />

                    <button
                      type="button"
                      onClick={handleAddStory}
                      disabled={savingStory || !storyContent.trim()}
                      className="origin-pill inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-originDeep/30 bg-originCanvas px-4 text-xs font-semibold text-originDeep hover:border-originDeep disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {savingStory ? "Saving Story..." : "Add Story to Memory"}
                    </button>
                  </div>
                </div>
              </details>
            </div>
          )}

          {error && (
            <p role="alert" className="mt-4 rounded-xl bg-[#42272d] px-3.5 py-2.5 text-xs font-medium text-originDanger">
              {error}
            </p>
          )}

        </main>
        <div className="onboarding-navigation">
          {step < TOTAL_STEPS ? (
            <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2">
                {step > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setShowSecret(false);
                      setStep((s) => Math.max(1, s - 1));
                    }}
                    className="origin-pill flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-full border border-originSlate/30 bg-[var(--surface-high)] px-4 text-xs text-originSubtle hover:border-originInk sm:flex-initial"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" /> Back
                  </button>
                )}

                {step >= 2 && step <= 8 && (
                  <button
                    type="button"
                    onClick={() => handleNext(true)}
                    disabled={loading || testingStep === step}
                    className="min-h-[44px] flex-1 rounded-full px-4 text-xs font-medium text-originSlate hover:bg-[var(--surface-high)] hover:text-originInk sm:flex-initial"
                  >
                    Skip for now
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => handleNext(false)}
                disabled={loading || testingStep === step || verificationRequired}
                aria-describedby={verificationRequired ? "onboarding-verification-hint" : undefined}
                className="origin-pill origin-btn-mono flex min-h-[46px] w-full items-center justify-center gap-2 rounded-full bg-[var(--action)] px-6 text-[var(--action-ink)] hover:bg-[var(--action-hover)] disabled:opacity-50 sm:w-auto"
              >
                {loading ? "Saving..." : "Save & Continue"}{" "}
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
              <button
                type="button"
                onClick={() => setStep(8)}
                disabled={loading}
                className="origin-pill flex min-h-[44px] items-center justify-center gap-1.5 rounded-full border border-originSlate/30 bg-[var(--surface-high)] px-4 text-xs text-originSubtle hover:border-originInk"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> Back
              </button>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <button
                  type="button"
                  onClick={() => finishOnboarding("/resume")}
                  disabled={loading}
                  className="origin-pill flex min-h-[46px] items-center justify-center gap-2 rounded-full border border-originDeep/30 bg-[var(--surface-high)] px-5 text-xs font-semibold text-originDeep hover:bg-originCanvas disabled:opacity-50"
                >
                  <FileText className="h-4 w-4" />
                  Open Resume Studio
                </button>
                <button
                  type="button"
                  onClick={() => finishOnboarding("/")}
                  disabled={loading}
                  className="origin-pill origin-btn-mono flex min-h-[46px] items-center justify-center gap-2 rounded-full bg-[var(--action)] px-6 text-[var(--action-ink)] hover:bg-[var(--action-hover)] disabled:opacity-50"
                >
                  <Rocket className="h-4 w-4" />
                  {loading ? "Finishing..." : "Finish & Open Dashboard"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
