import type { Metadata, Viewport } from "next";
import { Cormorant_Garamond, Plus_Jakarta_Sans, Roboto_Mono } from "next/font/google";
import "glisse/styles.css";
import "./globals.css";
import { AppShell } from "@/components/layout/AppShell";

const cormorant = Cormorant_Garamond({
  subsets: ["latin"],
  weight: ["300", "400", "500", "600"],
  variable: "--font-serif",
});

const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-sans",
});

const robotoMono = Roboto_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-mono",
});

export const metadata: Metadata = {
  title: "Job Copilot — Proactive AI Career Studio",
  description:
    "Discover matching roles, verify companies, and tailor A4 resumes with LangGraph.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      data-theme="light"
      className={`${cormorant.variable} ${jakarta.variable} ${robotoMono.variable}`}
    >
      <body className="min-h-screen bg-originCanvas text-originInk font-sans antialiased">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
