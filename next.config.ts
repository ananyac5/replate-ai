import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Expose the Amplify Gen 3 backend URL and publishable key to browser code.
  // Both are safe for the browser: the publishable key only grants the anon /
  // signed-in role, and row-level security protects the data. Never expose any
  // service_role credential here. These are unset until the backend is deployed
  // (or a local .env.local provides them); the app degrades gracefully when absent.
  env: {
    AMPLIFY_BACKEND_URL: process.env.AMPLIFY_BACKEND_URL,
    AMPLIFY_BACKEND_PUBLISHABLE_KEY: process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY,
  },
};

export default nextConfig;
