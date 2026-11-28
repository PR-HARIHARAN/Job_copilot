import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        slushBlue: "#0b83ef",
        slushBlueDeep: "#0454ac",
        slushBlueSky: "#6bc3f1",
        slushBlueBright: "#4da2ff",
        slushBlueTint: "#dceeff",
        slushGreen: "#55db9c",
        slushGreenTint: "#99e9c4",
        slushYellow: "#ffd731",
        slushYellowTint: "#ffefad",
        slushPurple: "#5c4ade",
        slushViolet: "#e9ccff",
        slushVioletTint: "#f8f0ff",
        slushOrange: "#fb4903",
        slushStone: "#757066",
      },
      borderRadius: {
        slush: "30px",
      },
    },
  },
  plugins: [],
};

export default config;
