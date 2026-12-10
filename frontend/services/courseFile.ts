// Course material the AI engine can read. Shown to the user before they pick a file.
export const COURSE_FILE_TYPES = ['.pdf', '.mp3', '.wav', '.m4a', '.ogg', '.flac', '.aac'];
export const COURSE_FILE_MAX_MB = 50;
export const COURSE_FILE_HINT = `PDF or audio (MP3, WAV, M4A, OGG, FLAC, AAC), up to ${COURSE_FILE_MAX_MB} MB`;

// A plain reason a file can't be uploaded, or null when it can.
export function courseFileProblem(file: { name: string; size: number }): string | null {
  const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
  if (!file.name.includes('.') || !COURSE_FILE_TYPES.includes(ext)) return `This file type can't be read. Upload a ${COURSE_FILE_HINT}.`;
  if (file.size <= 0) return 'This file is empty.';
  if (file.size > COURSE_FILE_MAX_MB * 1024 * 1024) return `This file is larger than ${COURSE_FILE_MAX_MB} MB.`;
  return null;
}
