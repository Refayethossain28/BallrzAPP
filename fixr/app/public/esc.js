// Escape untrusted text before it goes into innerHTML. Guests type names,
// addresses and notes that render in the operator console and driver app.
// Loaded by all three frontends.
const ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
function esc(v) { return String(v ?? "").replace(/[&<>"']/g, (c) => ESC_MAP[c]); }
