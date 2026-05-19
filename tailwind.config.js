/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        ink: "#081226",
        panel: "#0f172a",
        mist: "#dbe4ff",
        signal: "#0b3b8c",
        surge: "#14b8a6",
        ember: "#f59e0b",
      },
      boxShadow: {
        panel: "0 24px 80px rgba(8, 18, 38, 0.22)",
      },
      backgroundImage: {
        grid: "linear-gradient(rgba(11,59,140,0.08) 1px, transparent 1px), linear-gradient(90deg, rgba(11,59,140,0.08) 1px, transparent 1px)",
      },
    },
  },
  plugins: [],
};
