export function cleanName(value) {
  return String(value || "Fahrer")
    .replace(/[<>\u0000-\u001f]/g, "")
    .trim()
    .slice(0, 20) || "Fahrer";
}
