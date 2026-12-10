export function isValidNote(note: string): boolean {
  return note.trim().length > 0 && note.length <= 1_000;
}
