export class CommandError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "CommandError";
  }
}
