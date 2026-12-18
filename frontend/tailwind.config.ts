import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        originCerulean: "#c7f322",
        originDeep: "#c7f322",
        originSky: "#a78bfa",
        originSlate: "#a9a6b5",
        originMist: "#393544",
        originCanvas: "#101017",
        originInk: "#f5f3fa",
        originSubtle: "#b9b5c1",
        originSuccess: "#9fe6bc",
        originWarn: "#ffd18d",
        originDanger: "#ff9ea1",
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
