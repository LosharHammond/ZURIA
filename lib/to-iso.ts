/** Firestore Timestamp, Date (from any realm) or string → ISO string. */
export function toIso(v: unknown): string {
  if (v && typeof v === "object") {
    if ("toDate" in v && typeof (v as { toDate: unknown }).toDate === "function") return (v as { toDate: () => Date }).toDate().toISOString();
    if (Object.prototype.toString.call(v) === "[object Date]") return (v as Date).toISOString();
  }
  return String(v ?? "");
}
