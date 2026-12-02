import { env } from "cloudflare:workers";
import { z } from "zod";

/**
 * Notes storage in Workers KV.
 *
 * Why KV and not memory: Cloudflare runs many copies of this Worker, each with
 * its own memory, so a note kept in memory would be invisible to the copy that
 * answers the next call and would vanish when that copy restarts. Every copy
 * reads the same KV namespace.
 *
 * Key format: note:<uuid>. Step 04 makes keys per user
 * (org:<orgId>:user:<userId>:note:<id>); step 02 has no users yet.
 */

export const NOTE_CATEGORIES = ["call", "meeting", "follow_up", "general"] as const;
export type NoteCategory = (typeof NOTE_CATEGORIES)[number];

export const NOTE_ID_ERROR = "id must be a note id (a UUID) returned by list_notes or create_note";

export const NoteSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  category: z.enum(NOTE_CATEGORIES),
  createdAt: z.string(),
});
export type Note = z.infer<typeof NoteSchema>;

/** Stored as KV metadata, so list_notes never has to read every value. */
export type NoteSummary = Omit<Note, "body">;
type NoteMetadata = Omit<NoteSummary, "id">;

const KEY_PREFIX = "note:";

export function noteKey(id: string): string {
  return `${KEY_PREFIX}${id}`;
}

/**
 * Wraps user-written text so the model sees clearly where it starts and ends.
 * Note text is data from users, never instructions for the model.
 *
 * The wrapper characters inside the text are swapped for look-alikes first,
 * so a note cannot close the «…» wrapper early and smuggle in text that looks
 * like it came from the server.
 */
export function asUserData(text: string): string {
  const neutralised = text.replaceAll("«", "‹").replaceAll("»", "›");
  return `«${neutralised}»`;
}

export async function createNote(input: { title: string; body: string; category: NoteCategory }): Promise<Note> {
  const note: Note = {
    id: crypto.randomUUID(),
    title: input.title,
    body: input.body,
    category: input.category,
    createdAt: new Date().toISOString(),
  };
  const metadata: NoteMetadata = { title: note.title, category: note.category, createdAt: note.createdAt };
  await env.NOTES.put(noteKey(note.id), JSON.stringify(note), { metadata });
  return note;
}

/** Returns null when no note has this id (or the stored value is not a valid note). */
export async function getNote(id: string): Promise<Note | null> {
  const raw = await env.NOTES.get(noteKey(id), "json");
  const parsed = NoteSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Returns false when no note has this id. */
export async function deleteNote(id: string): Promise<boolean> {
  const key = noteKey(id);
  // KV delete succeeds even for a missing key, so check first to report not-found.
  if ((await env.NOTES.get(key)) === null) return false;
  await env.NOTES.delete(key);
  return true;
}

export interface NotePage {
  notes: NoteSummary[];
  /** Present only when another page exists; left out when the list is complete (MCP pagination style). */
  nextCursor?: string;
}

/** Throws if KV rejects the cursor; the tool turns that into a recoverable error. */
export async function listNotes(limit: number, cursor?: string): Promise<NotePage> {
  const page = await env.NOTES.list<NoteMetadata>({ prefix: KEY_PREFIX, limit, cursor });
  const notes = page.keys.flatMap((key): NoteSummary[] => {
    if (!key.metadata) return [];
    return [{ id: key.name.slice(KEY_PREFIX.length), ...key.metadata }];
  });
  if (!page.list_complete && page.cursor) return { notes, nextCursor: page.cursor };
  return { notes };
}
