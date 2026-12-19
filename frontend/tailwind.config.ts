import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        originCerulean: "#dedddc",
        originDeep: "#dedddc",
        originSky: "#a7a9b2",
        originSlate: "#a9a6b5",
        originMist: "#393544",
        originCanvas: "#141519",
        originInk: "#efeff1",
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
