import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        originCerulean: "#0c649c",
        originDeep: "#045991",
        originSky: "#84b4cc",
        originSlate: "#658ba5",
        originMist: "#bcd1de",
        originCanvas: "#f6f9fc",
        originInk: "#0b1926",
        originSubtle: "#4d6478",
        originSuccess: "#0f766e",
        originWarn: "#b45309",
        originDanger: "#b91c1c",
      },
      fontFamily: {
        serif: ["var(--font-serif)", "Georgia", "serif"],
        sans: ["var(--font-sans)", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "monospace"],
      },
      borderRadius: {
        card: "16px",
        studio: "24px",
        pill: "9999px",
      },
    },
  },
  plugins: [],
};

export default config;
