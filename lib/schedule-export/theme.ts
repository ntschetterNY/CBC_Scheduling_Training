/**
 * The CrossBridge palette, in the hex form the Excel and PDF writers need.
 * Mirrors the `--brand-*` tokens in globals.css; the greens and reds are a
 * shade deeper than on screen so they stay legible in print.
 */
export const C = {
  teal: "#1E5162",
  tealDark: "#163E4A",
  tealLight: "#2F6A7B",
  gold: "#D8A23C",
  white: "#FFFFFF",
  /** Light type on the teal header band. */
  onTeal: "#CFDDE2",
  text: "#232B2E",
  muted: "#5D6B70",
  border: "#D3D9D8",
  surface: "#EEF0EF",
  /** Alternating row tint on the grids. */
  zebra: "#F6F8F8",
  success: "#2F6E55",
  danger: "#A8352F",
  /** Tint behind an open slot, so gaps are impossible to miss. */
  openSlot: "#FBEFEE",
} as const;
