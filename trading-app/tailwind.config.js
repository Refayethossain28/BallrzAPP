/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        // Gold from the app icon: what you can tap, and where you are.
        gold: {
          100: '#f6ebcf',
          200: '#efdcae',
          300: '#e8cf93',
          400: '#dcb76a',
          500: '#e0bd70',
          600: '#d1a752',
          700: '#8a6a2f',
          800: '#4a3a1a',
          900: '#2a2112',
        },
        ink: '#17120a',
        buy: {
          DEFAULT: '#1fae7c',
          dark: '#009624',
          light: '#e8f5e9',
        },
        sell: {
          DEFAULT: '#ec4d57',
          dark: '#9b0000',
          light: '#ffebee',
        },
        neutral: {
          signal: '#f59e0b',
        },
        surface: {
          DEFAULT: '#0c0e12',
          card: '#15181f',
          border: '#262a33',
          muted: '#1f232b',
        },
      },
      fontFamily: {
        sans: ['"IBM Plex Sans"', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'Roboto', 'sans-serif'],
      },
      animation: {
        'pulse-slow': 'pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite',
        'fade-in': 'fadeIn 0.5s ease-in-out',
      },
      keyframes: {
        fadeIn: {
          '0%': { opacity: '0', transform: 'translateY(10px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
      },
    },
  },
  plugins: [],
}
