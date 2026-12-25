/** `crypto.randomUUID` only exists on secure origins; over plain http on the home network practice still has to work. */
export function uid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
