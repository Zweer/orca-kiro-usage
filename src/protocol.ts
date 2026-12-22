// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export {};

declare module 'orca' {
  interface PluginRequests {
    /** Whether a key is saved, and how Orca protects secrets at rest. Never the key itself. */
    'apiKey.status': { output: { saved: boolean; protection: 'os-keyring' | 'unavailable' } };
    /** Stores the key in the plugin's encrypted secrets, then refreshes the usage. */
    'apiKey.save': { input: { key: string }; output: { saved: boolean } };
    /** Deletes the saved key, then refreshes the usage. */
    'apiKey.remove': { output: { saved: boolean } };
  }
}
