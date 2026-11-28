import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      // font-sans = the app's UI stack (globals.css --font-ui), not Tailwind's
      // default, so it can never fall through to a device font for Latin.
      fontFamily: {
        sans: ["var(--font-ui)"],
      },
      colors: {
        // Semantic surface scale (darkest → most elevated)
        surface: {
          DEFAULT: "rgb(var(--surface-base) / <alpha-value>)",
          sunken: "rgb(var(--surface-sunken) / <alpha-value>)",
          input: "rgb(var(--surface-input) / <alpha-value>)",
          raised: "rgb(var(--surface-raised) / <alpha-value>)",
          hover: "rgb(var(--surface-hover) / <alpha-value>)",
        },
        edge: {
          DEFAULT: "rgb(var(--edge) / <alpha-value>)",
          strong: "rgb(var(--edge-strong) / <alpha-value>)",
        },
        ink: {
          DEFAULT: "rgb(var(--ink) / <alpha-value>)",
          dim: "rgb(var(--ink-dim) / <alpha-value>)",
          mute: "rgb(var(--ink-mute) / <alpha-value>)",
        },
        accent: {
          DEFAULT: "rgb(var(--accent) / <alpha-value>)",
          hover: "rgb(var(--accent-hover) / <alpha-value>)",
          deep: "rgb(var(--accent-deep) / <alpha-value>)",
        },
        "on-accent": "rgb(var(--on-accent) / <alpha-value>)",
        live: "rgb(var(--live) / <alpha-value>)",
        ok: "rgb(var(--ok) / <alpha-value>)",
        warn: "rgb(var(--warn) / <alpha-value>)",
        danger: "rgb(var(--danger) / <alpha-value>)",
      },
    },
  },
  plugins: [
    // `coarse:` = touch screens (iPad, phones): bigger hit targets there only,
    // so mouse users keep the compact layout.
    ({ addVariant }: { addVariant: (name: string, def: string) => void }) => {
      addVariant('coarse', '@media (pointer: coarse)');
    },
  ],
};
export default config;
