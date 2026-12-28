import { userId } from "./access.js";
import { CommandError } from "./errors.js";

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

// Finds the one user or group called `name` (case-insensitive). Never guesses:
// no match and several matches are both errors.
export async function idByName(sock, db, name) {
  const wanted = name.toLowerCase();
  const groups = Object.values(await sock.groupFetchAllParticipating());
  const matches = [
    ...(await db.users.idsByName(name)),
    ...groups
      .filter((group) => group.subject?.toLowerCase() === wanted)
      .map((group) => group.id),
  ];

  if (!matches.length) {
    throw new CommandError(
      `No user or group named "${name}". Mention them or reply to their message.`,
    );
  }
  if (matches.length > 1) {
    throw new CommandError(
      `More than one match for "${name}". Mention them or reply to their message.`,
    );
  }

  return userId(sock, matches[0]);
}

export const nameArgs = (args) => args.filter((arg) => !arg.startsWith("@"));
