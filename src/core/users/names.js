export const UNKNOWN_USER = "Unknown user";
export const UNKNOWN_GROUP = "Unknown group";

export async function displayName(sock, db, id) {
  if (!id.endsWith("@g.us")) {
    return (await db.users.name(id)) ?? UNKNOWN_USER;
  }

  try {
    return (await sock.groupMetadata(id)).subject || UNKNOWN_GROUP;
  } catch {
    return UNKNOWN_GROUP;
  }
}
