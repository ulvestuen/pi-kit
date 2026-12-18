export function detectTerminalHost(env: NodeJS.ProcessEnv): "herdr" | "rex" | undefined {
  const override = env.PI_TERMINAL_HOST?.trim();
  if (override === "herdr" || override === "rex") return override;
  // Both "none" and an unrecognized override disable automatic selection.
  if (override || env.PI_SWARM_ROLE?.trim() === "worker") return undefined;

  const herdr = Boolean(env.HC_TERMINAL_ID?.trim());
  const rex = Boolean(env.REX_BLOCK?.trim());
  if (herdr === rex) return undefined;
  return herdr ? "herdr" : "rex";
}
