import Fuse from "fuse.js";

const MAX_SUGGESTIONS = 3;

export function createSuggester(commands) {
  const entries = [...commands].map(([key, command]) => ({ key, command }));
  const fuse = new Fuse(entries, {
    keys: ["key"],
    threshold: 0.4,
    ignoreLocation: true,
    includeScore: true,
  });

  return (input) => {
    if (input.length < 2) return [];
    const names = fuse.search(input).map(({ item }) => item.command.name);
    return [...new Set(names)].slice(0, MAX_SUGGESTIONS);
  };
}
