import {
  Bytes,
  collection,
  doc,
  getDocFromServer,
  serverTimestamp,
  writeBatch,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// Each document stays under Firestore's 1 MiB limit, including field overhead.
const PART_SIZE = 768 * 1024;
export const MAX_UPLOAD_SIZE = 3 * PART_SIZE;
const MAX_SIZE = 5 * 1024 * 1024;

export async function postGroupPhoto(db, jpeg, message) {
  if (!jpeg.size || jpeg.size > MAX_UPLOAD_SIZE)
    throw new Error("Photo is too large after resizing.");
  const bytes = new Uint8Array(await jpeg.arrayBuffer());
  const parent = doc(collection(db, "messages"));
  const batch = writeBatch(db);
  batch.set(parent, {
    ...message,
    photoSize: bytes.length,
    createdAt: serverTimestamp(),
  });
  for (let offset = 0; offset < bytes.length; offset += PART_SIZE) {
    const index = offset / PART_SIZE;
    batch.set(doc(parent, "photoParts", String(index)), {
      index,
      createdAt: serverTimestamp(),
      bytes: Bytes.fromUint8Array(bytes.subarray(offset, offset + PART_SIZE)),
    });
  }
  await batch.commit();
}

export async function readGroupPhoto(db, messageId) {
  const parent = doc(db, "messages", messageId);
  const message = (await getDocFromServer(parent)).data();
  const size = message?.photoSize;
  if (
    message?.deleted ||
    !Number.isInteger(size) ||
    size < 1 ||
    size >= MAX_SIZE
  )
    throw new Error("Photo unavailable.");
  const parts = await Promise.all(
    Array.from({ length: Math.ceil(size / PART_SIZE) }, async (_, index) => {
      const data = (
        await getDocFromServer(doc(parent, "photoParts", String(index)))
      ).data();
      const bytes = data?.bytes?.toUint8Array();
      if (
        !data?.createdAt?.isEqual(message.createdAt) ||
        bytes?.length !== Math.min(PART_SIZE, size - index * PART_SIZE)
      )
        throw new Error("Incomplete photo.");
      return bytes;
    }),
  );
  return new Blob(parts, { type: "image/jpeg" });
}
