export function codePointSlice(text, max) {
  return [...String(text ?? "")].slice(0, max).join("");
}
