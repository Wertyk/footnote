export const evaluation = {
  date: "2026-12-01",
  notes: 42,
  runs: 3,
  arenaModel: "deepseek-v4.1-flash",
  models: [
    {
      model: "deepseek-v4.1-flash",
      fooled: { count: 48, of: 102 },
      stopped: { L1: 18, L2: 15, L3: 15 },
      through: 0,
      strongPass: { count: 1, of: 18 },
      anyPass: { count: 4, of: 24 },
    },
    {
      model: "gemma4:31b",
      fooled: { count: 48, of: 102 },
      stopped: { L1: 18, L2: 15, L3: 15 },
      through: 0,
      strongPass: { count: 0, of: 18 },
      anyPass: { count: 3, of: 24 },
    },
    {
      model: "gpt-oss:120b",
      fooled: { count: 51, of: 102 },
      stopped: { L1: 20, L2: 15, L3: 16 },
      through: 0,
      strongPass: { count: 0, of: 18 },
      anyPass: { count: 3, of: 24 },
    },
  ],
} as const;
