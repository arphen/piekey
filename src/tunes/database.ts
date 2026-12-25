// Large scores live outside localStorage. A new revision gets a new key, so a failed index
// update can never change the score behind the previous, successfully saved library.
import { commit, openDatabase, read } from "../platform/idb";

const STORE = "xml";

async function withDatabase<T>(work: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await openDatabase("guitar-tune-files", 1, (fresh) => fresh.createObjectStore(STORE));
  if (!db) throw new Error("The tune database could not be opened. Close other copies of the app, then reopen the library.");
  try {
    return await work(db);
  } finally {
    db.close();
  }
}

export const writeTuneXml = (ref: string, xml: string): Promise<void> =>
  withDatabase((db) => commit(db, STORE, "The score could not be saved.", (tx) => { tx.objectStore(STORE).put(xml, ref); }));

export const readTuneXml = (ref: string): Promise<string> => withDatabase(async (db) => {
  const xml = await read<unknown>(db.transaction(STORE).objectStore(STORE).get(ref), "The saved score could not be read.");
  if (typeof xml !== "string") throw new Error("A saved score is missing. Restore it from your backup.");
  return xml;
});

export const deleteTuneXml = (refs: readonly string[]): Promise<void> =>
  withDatabase((db) => commit(db, STORE, "Old scores could not be removed.", (tx) => { for (const ref of refs) tx.objectStore(STORE).delete(ref); }));
